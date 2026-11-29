/// Paragraph-wise reveal for streamed Markdown.
///
/// A reply arrives in uneven chunks: a delta can land in the middle of a code
/// fence, a table row, or a bold run. Painting every chunk as it arrives makes
/// the page jump by half a fence and rewrite rows that were already read. This
/// pump advances the visible prefix only at a paragraph boundary and refuses to
/// advance into a fence or table that has not closed yet.
///
/// The cadence is deliberately coarse. The reveal interval is the only thing
/// that drives a rebuild, so the Markdown parse runs once per step instead of
/// once per token; the visible text therefore changes in whole paragraphs and
/// every new block can fade in as it appears.
library;

import 'dart:math' as math;

/// Target amount of text to reveal per step.
///
/// A phone screen holds roughly 300 characters of body text, so the desktop
/// console's 500 would push a whole screen in one shot and make the reveal
/// pointless. 240 keeps the step under one screen while leaving enough text per
/// step that the parse cost stays amortised.
const int kParagraphChars = 240;

/// How often the pump re-evaluates the reveal target (ms).
///
/// The interval is the only thing that schedules a Markdown parse, so it also
/// bounds the parse cost: ~9 rebuilds per second regardless of token rate.
const double kRevealIntervalMs = 110;

bool _isFenceLine(String line) => RegExp(r'^\s*```').hasMatch(line);

bool _isTableLine(String line) => RegExp(r'^\s*\|').hasMatch(line);

void _walkLines(String text, void Function(int start, String line) visit) {
  var start = 0;
  while (start <= text.length) {
    final newline = text.indexOf('\n', start);
    final end = newline == -1 ? text.length : newline;
    visit(start, text.substring(start, end));
    if (newline == -1) break;
    start = newline + 1;
  }
}

/// Pull a candidate reveal position back to a state Markdown can render.
///
/// A fence or table that is still growing re-interprets everything after its
/// opening line on the next chunk, so revealing inside one makes the tail of
/// the message visibly rewrite itself. Hold the position at the opening line
/// until the block closes.
int extendToSafeMarkdown(String text, int position, {bool flush = false}) {
  if (flush || position >= text.length) return text.length;

  var fenceFrom = -1;
  var tableFrom = -1;
  var inFence = false;
  var inTable = false;

  _walkLines(text, (start, line) {
    if (_isFenceLine(line)) {
      if (!inFence) {
        inFence = true;
        fenceFrom = start;
      } else {
        inFence = false;
        fenceFrom = -1;
      }
      inTable = false;
      tableFrom = -1;
      return;
    }
    if (!inFence && _isTableLine(line)) {
      if (!inTable) {
        inTable = true;
        tableFrom = start;
      }
    } else if (inTable && (line.trim().isEmpty || !_isTableLine(line))) {
      inTable = false;
      tableFrom = -1;
    }
  });

  if (inFence) return fenceFrom >= 0 ? fenceFrom : position;
  if (inTable) return tableFrom >= 0 ? tableFrom : position;
  return position;
}

/// Next position to reveal.
///
/// Prefers a blank line at or after [minChars] past the current position, then
/// falls back to the next newline; without either, stays put and waits for the
/// next chunk. [flush] drains the buffer when the producer has finished.
int paragraphTarget(
  String text,
  int shown, {
  bool flush = false,
  int minChars = kParagraphChars,
}) {
  if (flush) return text.length;
  if (shown >= text.length) return shown;

  final need = shown + (minChars > 0 ? minChars : 0);
  if (text.length < need) return shown;

  var position = -1;
  final paragraphBreak = text.indexOf('\n\n', need);
  if (paragraphBreak != -1) {
    position = paragraphBreak + 2;
  } else {
    final newline = text.indexOf('\n', need);
    if (newline != -1) position = newline + 1;
  }
  if (position == -1) return shown;

  final safe = extendToSafeMarkdown(text, position);
  return safe > shown ? safe : shown;
}

/// The visible prefix, cut on a whole surrogate pair.
///
/// Dart strings are UTF-16 code units like JavaScript's, so a naive cut can land
/// between the two halves of an emoji and paint a replacement glyph. Only the
/// *last* unit needs looking at: if it is a high surrogate, the pair straddles
/// the cut and the whole character is included.
String revealPrefix(String text, int length) {
  if (length <= 0) return '';
  if (length >= text.length) return text;
  var end = length;
  final last = text.codeUnitAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff && end < text.length) end += 1;
  return text.substring(0, end);
}

/// Last non-empty line of a streamed passage.
///
/// The collapsed thinking row shows this as its summary: what matters is what
/// the model is saying *right now*, not the opening line it has moved past.
String lastStreamingLine(String text) {
  final lines = text.split('\n');
  for (var index = lines.length - 1; index >= 0; index -= 1) {
    final line = lines[index].trim();
    if (line.isNotEmpty) return line;
  }
  return '';
}

/* ---- character-integral reveal ---- */

/// Steady cadence at small backlog (characters/second).
const double kQueueBaseCps = 90;

/// Backlog acceleration: super-linear, so a large chunk is chased down hard but
/// a trickle keeps the plain typewriter rhythm.
const double kQueueAccelExponent = 1.25;

/// Multiplier on the backlog term.
const double kQueuePressureFactor = 0.85;

/// Ceiling of the reveal speed (characters/second).
const double kQueueMaxCps = 600;

/// Allowed display lag (characters); anything above is caught up outright.
const int kLiveLagCharCeiling = 32;

/// Catch-up window once the lag ceiling is crossed (seconds).
const double _catchupSeconds = 0.15;

/// Drain window bounds when the producer has finished (ms).
const int kDrainMinMs = 100;

const int kDrainMaxMs = 280;

/// Drain speed bounds (characters/second).
const double kDrainMinCps = 200;

const double kDrainMaxCps = 800;

/// One tick of the character pump.
///
/// Speed is a function of the backlog alone: `90 + backlog^1.25 × 0.85`, capped,
/// then scaled by the follow engine's backpressure. A fixed fraction-per-frame
/// reveal would slow to a crawl exactly when a big chunk arrives; this keeps a
/// constant rhythm when the backlog is small and catches up hard when it is not,
/// while a chunk of several hundred characters still lands line by line.
({int chars, double debt, double speedCps}) queueRevealStep({
  required int backlog,
  required double dtMs,
  required double debt,
  double scale = 1,
}) {
  if (backlog <= 0 || !(dtMs > 0)) {
    return (chars: 0, debt: 0, speedCps: 0);
  }
  final base = math.min(
    kQueueMaxCps,
    kQueueBaseCps +
        math.pow(backlog, kQueueAccelExponent) * kQueuePressureFactor,
  );
  final overflow = math.max(0, backlog - kLiveLagCharCeiling);
  final target = overflow > 0 ? base + overflow / _catchupSeconds : base;
  final speedCps = math.min(kQueueMaxCps * 1.5, target);
  final accumulated =
      math.max(0.0, debt) + speedCps * scale.clamp(0.05, 1.0) * (dtMs / 1000);
  final chars = math.min(backlog, accumulated.floor());
  return (
    chars: chars,
    debt: chars >= backlog ? 0 : accumulated - chars,
    speedCps: speedCps,
  );
}

/// Speed that empties the residual buffer when the producer has stopped.
///
/// The pump deliberately lags by a few characters; jumping to the full text at
/// settlement would drop that tail in one bite. Draining it over 100–280ms keeps
/// the ending flat.
double drainCpsFor(int backlog) {
  if (backlog <= 0) return 0;
  final windowMs = math.min(
    kDrainMaxMs,
    math.max(kDrainMinMs, backlog * 8),
  );
  return math.min(
    kDrainMaxCps,
    math.max(kDrainMinCps, backlog * 1000 / windowMs),
  );
}
