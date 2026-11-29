/// Jerk-free follow for a streaming transcript.
///
/// Writing `offset = maxScrollExtent` on every chunk is a *displacement*
/// pipeline: one wrapped line moves the content bottom by a whole line height,
/// a tool card finishing moves it by hundreds of pixels, and the reader's eye
/// has to chase each one. Worse, on a phone the write happens after layout, so
/// the jump is always one frame late and lands as a visible snap.
///
/// This file turns that into a *velocity* pipeline: a critically damped spring
/// advances the viewport by part of the remaining gap each frame, so a fold is
/// spread over a handful of frames and a large insert slides in.
///
/// Three pieces, all pure functions so they can be pinned in unit tests:
///
/// * [springStep] — second-order integration of the viewport position.
/// * [growthReserveFor] / [easeReserve] — a small gap kept above the bottom so
///   a fold lands inside it instead of pushing a new line into view. Its size
///   comes from how fast the content is growing, measured on the container.
/// * [revealScaleFor] — the only coupling back into the reveal pumps: when the
///   viewport falls behind, text slows down instead of running away.
///
/// Ownership (whether to follow at all) is decided by the reader alone: our
/// writes go through a ledger so their scroll callbacks are recognised as ours,
/// a reader moving up past a threshold detaches, and coming back to the bottom
/// reattaches. The program never pulls the reader back to a position it did not
/// choose.
library;

import 'dart:math' as math;

import 'package:flutter/scheduler.dart';
import 'package:flutter/widgets.dart';

/* ---- spring ---- */

/// Stiffness, damping, mass: critically damped (k=130, c=24, m=1).
const double kSpringStiffness = 130;

const double kSpringDamping = 24;

const double kSpringMass = 1;

/// Sub-steps per slice: Euler integration stays stable on fast output.
const int kSpringSubsteps = 4;

/// Physics time ceiling for one frame (ms).
///
/// After a 300ms stall, integrating the real interval would move the viewport
/// hundreds of pixels in a single frame. Capping the step leaves that distance
/// to the following frames, where it reads as smooth motion.
const double kMaxFrameMs = 32;

/// Residual under which the viewport counts as settled (px).
const double kSpringRestPx = 0.25;

/// Landing tolerance (px).
///
/// The spring is asymptotic: the last 1–2px take a hundred frames. That motion
/// is invisible, yet it keeps every "are we at the bottom" test one pixel short,
/// so the tail is written in one go. 3px is well under a wrapped line.
const double kSpringLandPx = 3;

/* ---- reserve ---- */

/// Growth below this is idle: no reserve (px/s).
const double kReserveIdlePxPerSec = 12;

/// Growth at which the reserve is full (px/s).
const double kReserveFullPxPerSec = 220;

/// Floor of the reserve (px).
///
/// The phone keeps ~18px of list padding above the floating composer, so the
/// desktop's 56px floor would leave a visible band of empty space drifting over
/// the composer while streaming. One wrapped line is what has to be absorbed.
const double kReserveMinPx = 12;

/// Ceiling of the reserve (px).
const double kReserveMaxPx = 40;

/// Time constant of the reserve opening and closing (ms).
const double kReserveResponseMs = 180;

/// Smoothing applied to the measured growth (ms): a single slow chunk gap must
/// not collapse the reserve and pull the viewport down by a line.
const double kGrowthSmoothMs = 260;

/* ---- backpressure ---- */

/// No slowdown below this share of the capacity.
const double kBackpressureStartRatio = 0.1;

/// Full slowdown at this share.
const double kBackpressureFullRatio = 0.75;

/// Slowdown floor: anything slower reads as a freeze.
const double kBackpressureMinScale = 0.55;

/// One line of body text (px): capacity is the reserve plus this.
const double kLineHeightPx = 26;

/* ---- ownership ---- */

/// Heartbeat window: while warm, the spring keeps ticking (ms).
const double kWakeMs = 600;

/// Silence after a programmatic jump (ms).
const double kJumpGraceMs = 1500;

/// Slowdown after a reader drag that has not crossed the unpin threshold (ms).
const double kYieldMs = 150;

/// Bottom tolerance (px).
const double kBottomEps = 2;

/// The reader must move up this far to count as leaving (px).
const double kUnpinPx = 8;

/// Gap under which a reader counts as back at the bottom (px).
const double kSlackPx = 25;

/// One spring step for this frame.
///
/// Velocity is clamped at zero: the lag is always target − position, so once the
/// content shrinks the spring stops instead of springing back. That rebound is
/// the cheapest-feeling motion a transcript can make.
({double advancePx, double velocityPxPerSec}) springStep({
  required double dtMs,
  required double lagPx,
  double velocityPxPerSec = 0,
}) {
  if (!(lagPx > kSpringRestPx) || !(dtMs > 0)) {
    return (advancePx: 0, velocityPxPerSec: 0);
  }
  if (lagPx <= kSpringLandPx) {
    return (advancePx: lagPx, velocityPxPerSec: 0);
  }
  final elapsedMs = math.min(kMaxFrameMs, dtMs);
  final slices = math.max(1, (elapsedMs / kMaxFrameMs).ceil());
  final subDt = elapsedMs / 1000 / slices / kSpringSubsteps;
  var lag = lagPx;
  var velocity = math.max(0.0, velocityPxPerSec);
  for (var slice = 0; slice < slices; slice += 1) {
    for (var substep = 0; substep < kSpringSubsteps; substep += 1) {
      final acceleration =
          (kSpringStiffness * lag - kSpringDamping * velocity) / kSpringMass;
      velocity = math.max(0.0, velocity + acceleration * subDt);
      final advance = velocity * subDt;
      if (advance >= lag) {
        return (advancePx: lagPx, velocityPxPerSec: 0);
      }
      lag -= advance;
    }
  }
  return (advancePx: lagPx - lag, velocityPxPerSec: velocity);
}

/// How much landing room to keep at this content growth speed.
///
/// A wrapped line adds a whole line to the content bottom at once. Keeping the
/// viewport `reserve` px above the bottom lets that line land inside the
/// reserve, so a steady line moves up rather than a block jumping. Idle content
/// keeps no reserve, so a finished transcript rests exactly at the bottom.
double growthReserveFor(double growthPxPerSec) {
  if (!(growthPxPerSec > kReserveIdlePxPerSec)) return 0;
  final normalised = ((growthPxPerSec - kReserveIdlePxPerSec) /
          (kReserveFullPxPerSec - kReserveIdlePxPerSec))
      .clamp(0.0, 1.0);
  return kReserveMinPx + normalised * (kReserveMaxPx - kReserveMinPx);
}

/// First-order follow of the reserve: opens and closes without a pop.
double easeReserve(double currentPx, double targetPx, double dtMs) {
  if (!(dtMs > 0)) return currentPx;
  final k = 1 - math.exp(-math.min(kMaxFrameMs, dtMs) / kReserveResponseMs);
  final next = currentPx + (targetPx - currentPx) * k;
  return (targetPx - next).abs() <= kSpringRestPx ? targetPx : next;
}

/// Reveal slowdown (1 → 0.55) at this lag, with the capacity it is measured
/// against. Interpolated rather than switched, so the cadence does not stutter
/// every time a fold crosses the threshold.
double revealScaleFor(double lagPx, double capacityPx) {
  if (!capacityPx.isFinite || capacityPx <= 0) {
    return lagPx > 0 ? kBackpressureMinScale : 1;
  }
  final ratio = (lagPx / capacityPx).clamp(0.0, 1.0);
  if (ratio >= kBackpressureFullRatio) return kBackpressureMinScale;
  final progress = ((ratio - kBackpressureStartRatio) /
          (kBackpressureFullRatio - kBackpressureStartRatio))
      .clamp(0.0, 1.0);
  final eased = progress * progress * (3 - 2 * progress);
  return 1 - (1 - kBackpressureMinScale) * eased;
}

/// Viewport follower for one scroll container.
///
/// Create it from a [TickerProvider], hand it the container's controller, and
/// forward every "content may have grown" signal to [follow]. While the reader
/// is at the bottom the spring drives the offset; while they are reading further
/// up it never touches their position.
///
/// [scale] is read by the reveal pumps each frame; that is the whole contract
/// between following and revealing.
class StreamFollower {
  StreamFollower({
    required TickerProvider vsync,
    required ScrollController controller,
    this.onStickChanged,
    this.usesReserve = true,
    this.lineHeightPx = kLineHeightPx,
  }) : _controller = controller {
    _ticker = vsync.createTicker(_onFrame);
    controller.addListener(_onScroll);
  }

  /// Fired when following starts or stops, so the shell can show or hide the
  /// jump-to-latest key.
  final ValueChanged<bool>? onStickChanged;

  /// Whether the container sits above a floating composer that can hide the
  /// reserve. Off for inner boxes (thinking body), where the reserve would only
  /// be empty space.
  final bool usesReserve;

  /// One line height of this container (px), used as backpressure capacity.
  final double lineHeightPx;

  final ScrollController _controller;
  late final Ticker _ticker;
  final Stopwatch _clock = Stopwatch()..start();

  bool _stick = true;
  bool _active = false;
  double _velocity = 0;
  double _reserve = 0;
  double _scale = 1;
  double _growth = 0;
  double? _lastTickMs;
  double _wakeUntil = 0;
  double _yieldUntil = 0;
  double _lastTarget = 0;
  double _lastFloor = 0;
  double _ledger = -1;

  /// Whether the viewport is following the bottom.
  bool get stick => _stick;

  /// Reveal slowdown requested by this container (1 = full speed).
  double get scale => _scale;

  /// Current reserve above the bottom (px).
  double get reserve => _reserve;

  double get _now => _clock.elapsedMilliseconds.toDouble();

  /// Producer is running: keep the spring warm for the whole turn.
  void setActive(bool active) {
    if (_active == active) return;
    _active = active;
    if (active) _wake();
  }

  /// Content may have grown, or the layout changed: wake the spring.
  ///
  /// Deliberately does not write the offset — jumping to the bottom on every
  /// chunk is precisely the behaviour this engine exists to remove.
  void follow() {
    _wake();
  }

  /// Align to the bottom without animation (first screen, fresh session).
  void alignToBottom() {
    _velocity = 0;
    _reserve = 0;
    _settleStick(true);
    _writeBottom();
    _wake();
  }

  /// Back to the bottom and follow again (composer send, jump key).
  void snapToBottom() {
    _velocity = 0;
    _reserve = 0;
    _settleStick(true);
    _writeBottom();
    _wake();
  }

  /// Stop following without moving: used before a programmatic jump (paging in
  /// older messages) so the spring does not drag the jump back to the bottom.
  void release() {
    _detach();
    _yieldUntil = _now + kJumpGraceMs;
  }

  /// Reset for a new container or a new conversation, without touching the
  /// offset.
  void reset() {
    _active = false;
    _velocity = 0;
    _reserve = 0;
    _scale = 1;
    _growth = 0;
    _lastTarget = 0;
    _lastFloor = 0;
    _ledger = -1;
    _wakeUntil = 0;
    _yieldUntil = 0;
    _stop();
    _settleStick(true, notify: true);
  }

  void dispose() {
    _ticker.dispose();
    _controller.removeListener(_onScroll);
  }

  void _wake() {
    _wakeUntil = _now + kWakeMs;
    if (!_ticker.isActive) {
      _lastTickMs = null;
      _ticker.start();
    }
  }

  void _stop() {
    if (_ticker.isActive) _ticker.stop();
    _lastTickMs = null;
  }

  void _settleStick(bool stick, {bool notify = true}) {
    if (_stick == stick) return;
    _stick = stick;
    if (notify) onStickChanged?.call(_stick);
  }

  void _detach() {
    if (!_stick) return;
    _velocity = 0;
    _scale = 1;
    _ledger = -1;
    // The baseline is void: the scroll receipt that follows must not be read as
    // "still at the bottom".
    _lastFloor = -1;
    _settleStick(false);
  }

  void _attach() {
    if (_stick) return;
    _settleStick(true);
    _wake();
  }

  void _writeBottom() {
    if (!_controller.hasClients) return;
    final position = _controller.position;
    final floor = math.max(0.0, position.maxScrollExtent);
    if ((floor - position.pixels).abs() > 0.5) {
      _ledger = floor;
      _controller.jumpTo(floor);
    }
    _lastFloor = floor;
    _lastTarget = floor;
  }

  /// Reader input: decide whether we still own the viewport.
  void _onScroll() {
    if (!_controller.hasClients) return;
    final position = _controller.position;
    final pixels = position.pixels;
    // Receipt of our own write.
    if (_ledger >= 0 && (pixels - _ledger).abs() <= 1) {
      _ledger = -1;
      return;
    }
    _ledger = -1;
    final floor = math.max(0.0, position.maxScrollExtent);
    if (floor <= kBottomEps) {
      // Content shorter than the viewport: nothing to follow, always "at the
      // bottom".
      _attach();
      return;
    }
    if (!_stick) {
      // The reader scrolled back to the bottom: take over again.
      if (pixels >= floor - kSlackPx || floor - pixels <= kSlackPx) {
        _attach();
      }
      return;
    }
    // Compared against the target we are chasing (bottom − reserve), not the
    // bare bottom: the reserve is where the viewport is supposed to rest.
    if (pixels < _lastTarget - kUnpinPx) {
      _detach();
      return;
    }
    // Not far enough to leave: the reader may be dragging, so hold the spring
    // instead of erasing that movement with a write.
    _yieldUntil = _now + kYieldMs;
  }

  void _onFrame(Duration elapsed) {
    if (!_controller.hasClients) {
      _stop();
      return;
    }
    final position = _controller.position;
    final now = _now;
    final dt = _lastTickMs == null
        ? 16.0
        : (now - _lastTickMs!).clamp(1.0, 64.0).toDouble();
    _lastTickMs = now;

    final floor = math.max(0.0, position.maxScrollExtent);
    // Growth is measured here rather than reported by the pumps: what the
    // reserve has to absorb is a px step in the content, whatever produced it
    // (a wrapped line, a tool card settling, a chunk of Markdown).
    final growthNow = _lastFloor > 0 && dt > 0
        ? math.max(0.0, (floor - _lastFloor) * 1000 / dt)
        : 0.0;
    final smooth =
        1 - math.exp(-dt / kGrowthSmoothMs);
    _growth = _growth + (growthNow - _growth) * smooth;

    _reserve = easeReserve(
      _reserve,
      usesReserve ? growthReserveFor(_growth) : 0,
      dt,
    );
    final target = math.max(0.0, floor - _reserve);
    _lastFloor = floor;
    _lastTarget = target;

    if (!_stick || floor <= kBottomEps) {
      // Either the reader owns the viewport, or the content does not fill one
      // yet. No backpressure in either case.
      _scale = 1;
      _settleOrStop(now, settled: true);
      return;
    }

    final pixels = position.pixels;
    if (now >= _yieldUntil) {
      final step = springStep(
        dtMs: dt,
        lagPx: target - pixels,
        velocityPxPerSec: _velocity,
      );
      _velocity = step.velocityPxPerSec;
      if (step.advancePx > kSpringRestPx) {
        final next = math.min(pixels + step.advancePx, floor);
        _ledger = next;
        _controller.jumpTo(next);
      }
    }

    final painted = _controller.position.pixels;
    // Backpressure looks at the distance to the real bottom: the reserve is
    // room opened on purpose and must not read as lag.
    _scale = revealScaleFor(
      math.max(0.0, floor - painted),
      _reserve + lineHeightPx,
    );

    final settled =
        (target - painted).abs() <= kSpringRestPx && _reserve <= kSpringRestPx;
    _settleOrStop(now, settled: settled);
  }

  /// Keep ticking while there is work, while the producer runs, or while the
  /// warm window is open; otherwise stop so an idle page costs nothing.
  void _settleOrStop(double now, {required bool settled}) {
    // Catching up is itself work: do not stop half way because the window
    // happened to expire.
    if (!settled) _wakeUntil = now + kWakeMs;
    if (!settled || _active || now < _wakeUntil) return;
    _stop();
  }
}
