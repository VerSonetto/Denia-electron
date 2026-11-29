/// Reveal pumps that sit between the event stream and the transcript widgets.
///
/// Both pumps exist for the same reason: a reply arrives as an arbitrary sequence
/// of chunks, but text has to appear at a cadence a person can read. What differs
/// is the unit.
///
/// * [ParagraphRevealPump] for **Markdown body**. Revealing mid-Markdown is not
///   only ugly, it is wrong: a half-open fence or table makes the parser rewrite
///   everything after the opening line on the next chunk, so the already-read
///   text visibly changes under the reader. The pump advances to a paragraph
///   boundary and refuses to enter an unfinished block.
///
/// * [CharacterRevealPump] for **reasoning**. It is plain text with no block
///   structure to protect, so it can tick character by character, and the
///   typewriter pace is precisely the signal that the model is still thinking.
///
/// Neither pump owns a ticker: the host widget drives them from one
/// [Ticker], so the reveal, the follow spring and the caret all advance in the
/// same frame and stop together when the page is not visible.
library;

import 'dart:math' as math;

import 'stream_reveal.dart';

/// Paragraph-wise reveal of a growing Markdown source.
class ParagraphRevealPump {
  ParagraphRevealPump({this.minChars = kParagraphChars});

  /// Text to reveal per step.
  final int minChars;

  String _source = '';
  int _shown = 0;
  double _sinceStepMs = 0;

  /// Visible prefix of the source.
  String get visible => revealPrefix(_source, _shown);

  /// Full source the pump is working toward.
  String get source => _source;

  /// True while the pump still owes the reader text.
  bool get pending => _shown < _source.length;

  /// Feed the accumulated source for this frame.
  ///
  /// Returns true when the visible prefix changed, so the host can rebuild only
  /// when there is something new to draw.
  ///
  /// A source that is not an extension of the previous one (rewind, session
  /// switch, settled message replacing the streamed one) restarts from the top.
  /// Settled text is never pumped: history renders whole on the first frame.
  bool update(String source, {required bool streaming, required bool draining}) {
    if (!source.startsWith(_source)) {
      _source = source;
      _shown = 0;
      _sinceStepMs = 0;
      if (!streaming) {
        _shown = source.length;
        return true;
      }
      return true;
    }
    final grew = source.length != _source.length;
    _source = source;
    if (!streaming || draining) {
      if (_shown == source.length) return grew;
      _shown = source.length;
      return true;
    }
    if (_shown >= source.length) return grew;
    return false;
  }

  /// Advance by one frame. Returns true when the visible prefix changed.
  bool tick(double dtMs, {required bool streaming, required bool draining}) {
    if (_shown >= _source.length) return false;
    if (!streaming || draining) {
      _shown = _source.length;
      return true;
    }
    _sinceStepMs += dtMs;
    if (_sinceStepMs < kRevealIntervalMs) return false;
    _sinceStepMs = 0;
    final next = paragraphTarget(_source, _shown, minChars: minChars);
    if (next <= _shown) return false;
    _shown = next;
    return true;
  }

  /// Drop everything (container reused for another message).
  void reset() {
    _source = '';
    _shown = 0;
    _sinceStepMs = 0;
  }
}

/// Character-wise reveal of a growing plain-text source.
class CharacterRevealPump {
  String _source = '';
  int _shown = 0;
  double _debt = 0;
  double _scale = 1;
  double _speedCps = 0;

  /// Visible prefix of the source.
  String get visible => revealPrefix(_source, _shown);

  /// Reveal speed of the last frame (characters/second).
  ///
  /// Reported straight into the follow engine, which turns it into a reserve and
  /// hands back a backpressure scale — this is the only wire between the two.
  double get speedCps => _speedCps;

  /// True while the pump still owes the reader text.
  bool get pending => _shown < _source.length;

  /// Backpressure from the follow engine (0.55 slow … 1 full speed).
  set scale(double value) => _scale = value.clamp(0.05, 1.0);

  /// Feed the accumulated source. Returns true when the visible prefix changed.
  bool update(String source, {required bool streaming, required bool draining}) {
    if (!source.startsWith(_source)) {
      _source = source;
      _shown = 0;
      _debt = 0;
      if (!streaming) {
        _shown = source.length;
        return true;
      }
      return true;
    }
    final grew = source.length != _source.length;
    _source = source;
    if (!streaming || draining) {
      if (_shown == source.length) return grew;
      _shown = source.length;
      _speedCps = 0;
      return true;
    }
    return grew;
  }

  /// Advance by one frame. Returns true when the visible prefix changed.
  bool tick(double dtMs, {required bool streaming, required bool draining}) {
    if (_shown >= _source.length) {
      _speedCps = 0;
      return false;
    }
    if (!streaming || draining) {
      _shown = _source.length;
      _speedCps = 0;
      return true;
    }
    final backlog = _source.length - _shown;
    final step = queueRevealStep(
      backlog: backlog,
      dtMs: dtMs,
      debt: _debt,
      scale: _scale,
    );
    _debt = step.debt;
    _speedCps = step.speedCps;
    if (step.chars <= 0) return false;
    _shown = math.min(_source.length, _shown + step.chars);
    return true;
  }

  void reset() {
    _source = '';
    _shown = 0;
    _debt = 0;
    _scale = 1;
    _speedCps = 0;
  }
}
