/// The two widgets that turn a raw model stream into readable output.
///
/// A reply reaches the phone as an arbitrary sequence of chunks; drawing them as
/// they arrive is what makes a remote transcript feel cheap. Both widgets below
/// put a pump between the stream and the paint, and choose the pump by what is
/// actually being drawn:
///
/// * [StreamingMarkdown] reveals **Markdown body** at paragraph boundaries. A
///   half-open fence or table makes the parser rewrite everything after the
///   opening line, so revealing inside one would visibly edit text the reader has
///   already read. The pump refuses to enter an unfinished block.
///
/// * [StreamingThinking] reveals **reasoning** character by character, because
///   it is plain text with no block structure to protect — and the typewriter
///   pace is exactly the signal that the model is still thinking. Its block also
///   keeps a live summary line and its own scrolled viewport, so a long chain of
///   thought never pushes the answer off screen.
library;

import 'dart:math' as math;

import 'package:flutter/scheduler.dart';
import 'package:material_ui/material_ui.dart';

import '../../theme.dart';
import '../reveal_pumps.dart';
import '../stream_follow.dart';
import '../stream_reveal.dart';
import 'markdown_view.dart';

/// Markdown body that reveals itself paragraph by paragraph while streaming.
///
/// Every newly revealed block fades up from 3px with a slight blur: the desktop
/// console's "streaming paragraph in" gesture, which gives a block an arrival
/// instead of letting it pop into place mid-sentence.
class StreamingMarkdown extends StatefulWidget {
  const StreamingMarkdown({
    super.key,
    required this.text,
    required this.streaming,
    this.compact = false,
  });

  final String text;
  final bool streaming;
  final bool compact;

  @override
  State<StreamingMarkdown> createState() => _StreamingMarkdownState();
}

class _StreamingMarkdownState extends State<StreamingMarkdown>
    with SingleTickerProviderStateMixin {
  final ParagraphRevealPump _pump = ParagraphRevealPump();
  late final Ticker _ticker = createTicker(_onFrame);
  double _lastMs = 0;
  bool _settled = true;

  @override
  void initState() {
    super.initState();
    _pump.update(widget.text, streaming: widget.streaming, draining: false);
    _settled = !_pump.pending;
    _schedule();
  }

  @override
  void didUpdateWidget(StreamingMarkdown oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.text == widget.text &&
        oldWidget.streaming == widget.streaming) {
      return;
    }
    _pump.update(
      widget.text,
      streaming: widget.streaming,
      draining: !widget.streaming,
    );
    _schedule();
  }

  @override
  void dispose() {
    _ticker.dispose();
    super.dispose();
  }

  void _schedule() {
    if (_pump.pending) {
      if (!_ticker.isActive) {
        _lastMs = 0;
        _ticker.start();
      }
      return;
    }
    if (_ticker.isActive) _ticker.stop();
    if (!_settled && mounted) setState(() => _settled = true);
  }

  void _onFrame(Duration elapsed) {
    final now = elapsed.inMicroseconds / 1000;
    final dt = _lastMs == 0 ? 16.0 : (now - _lastMs).clamp(1.0, 64.0);
    _lastMs = now;
    final changed = _pump.tick(
      dt,
      streaming: widget.streaming,
      draining: !widget.streaming,
    );
    if (changed && mounted) setState(() => _settled = false);
    if (!_pump.pending) _ticker.stop();
  }

  @override
  Widget build(BuildContext context) {
    return MarkdownView(
      _pump.visible,
      compact: widget.compact,
      streaming: !_settled || widget.streaming,
    );
  }
}

/// The thinking block: a one-line summary that stays readable, and the full
/// reasoning in its own scrolled box once opened.
///
/// Why a summary line rather than a spinner: a spinner says "busy", the last
/// line says *what about*. The desktop console learned that the collapsed state
/// should keep streaming the newest line under a moving glare, so the block reads
/// as alive without forcing the full transcript of thought on the reader.
class StreamingThinking extends StatefulWidget {
  const StreamingThinking({
    super.key,
    required this.text,
    required this.streaming,
    this.durationMs,
  });

  final String text;

  /// Reasoning is still being produced.
  final bool streaming;

  /// Measured thinking time from the stream; absent for history.
  final int? durationMs;

  @override
  State<StreamingThinking> createState() => _StreamingThinkingState();
}

class _StreamingThinkingState extends State<StreamingThinking>
    with TickerProviderStateMixin {
  final CharacterRevealPump _pump = CharacterRevealPump();
  final ScrollController _scroll = ScrollController();
  late final Ticker _ticker = createTicker(_onFrame);
  late final StreamFollower _follower = StreamFollower(
    vsync: this,
    controller: _scroll,
    // The box has no composer under it, so a landing reserve would just be a
    // band of empty space at the bottom of the box.
    usesReserve: false,
    lineHeightPx: 22,
  );
  double _lastMs = 0;
  bool _expanded = false;
  bool _touched = false;
  String? _visible;

  @override
  void initState() {
    super.initState();
    _accept(widget.text, widget.streaming);
    _expanded = widget.streaming;
  }

  @override
  void didUpdateWidget(StreamingThinking oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.text != widget.text ||
        oldWidget.streaming != widget.streaming) {
      _accept(widget.text, widget.streaming);
      // Streaming expands so the reader sees thought land; the moment it stops,
      // an untouched block folds back down to its summary.
      if (oldWidget.streaming != widget.streaming && !_touched) {
        setState(() => _expanded = widget.streaming);
      }
    }
  }

  void _accept(String text, bool streaming) {
    _pump.update(text, streaming: streaming, draining: !streaming);
    _visible = _pump.visible;
    if (_pump.pending) {
      if (!_ticker.isActive) {
        _lastMs = 0;
        _ticker.start();
      }
    } else if (_ticker.isActive) {
      _ticker.stop();
    }
  }

  @override
  void dispose() {
    _ticker.dispose();
    _follower.dispose();
    _scroll.dispose();
    super.dispose();
  }

  void _onFrame(Duration elapsed) {
    final now = elapsed.inMicroseconds / 1000;
    final dt = _lastMs == 0 ? 16.0 : (now - _lastMs).clamp(1.0, 64.0);
    _lastMs = now;
    // Backpressure: when the box cannot keep up with the text, slow the text
    // instead of letting the tail slide out of view.
    _pump.scale = _follower.scale;
    final changed = _pump.tick(
      dt,
      streaming: widget.streaming,
      draining: !widget.streaming,
    );
    if (_pump.speedCps > 0) _follower.follow();
    _follower.follow();
    if (!changed) {
      if (!_pump.pending) _ticker.stop();
      return;
    }
    final next = _pump.visible;
    if (next.length != (_visible?.length ?? 0) && mounted) {
      setState(() => _visible = next);
    }
    if (!_pump.pending) _ticker.stop();
  }

  /// Summary under the title: what the model is saying right now.
  String get _summary {
    final live = widget.streaming ? lastStreamingLine(_visible ?? '') : '';
    if (live.isNotEmpty) return live;
    final measured = widget.durationMs;
    if (measured != null && measured > 0) {
      final seconds = math.max(1, (measured / 1000).ceil());
      return '持续了 $seconds 秒';
    }
    return '持续了几秒';
  }

  @override
  Widget build(BuildContext context) {
    final canOpen = widget.text.trim().isNotEmpty;
    final title = widget.streaming ? '正在思考' : '思考';
    return Padding(
      padding: const EdgeInsets.only(bottom: 10),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Material(
            color: Colors.transparent,
            child: InkWell(
              borderRadius: BorderRadius.circular(10),
              onTap: canOpen
                  ? () => setState(() {
                      _touched = true;
                      _expanded = !_expanded;
                    })
                  : null,
              child: Padding(
                padding: const EdgeInsets.fromLTRB(2, 6, 2, 6),
                child: Row(
                  children: [
                    Icon(
                      Icons.auto_awesome_outlined,
                      size: 14,
                      color: widget.streaming
                          ? context.deniaMuted
                          : context.deniaFaint,
                    ),
                    const SizedBox(width: 7),
                    _ThinkingLabel(
                      title: title,
                      streaming: widget.streaming,
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: _ThinkingSummary(
                        text: _summary,
                        live: widget.streaming && _expanded == false,
                      ),
                    ),
                    if (canOpen) ...[
                      const SizedBox(width: 4),
                      AnimatedRotation(
                        turns: _expanded ? 0.5 : 0,
                        duration: const Duration(milliseconds: 180),
                        curve: Curves.easeOut,
                        child: Icon(
                          Icons.expand_more_rounded,
                          size: 15,
                          color: context.deniaFaint,
                        ),
                      ),
                    ],
                  ],
                ),
              ),
            ),
          ),
          AnimatedSize(
            duration: const Duration(milliseconds: 200),
            curve: Curves.easeOut,
            alignment: Alignment.topLeft,
            child: _expanded && canOpen
                ? Padding(
                    padding: const EdgeInsets.only(left: 21, top: 2),
                    child: Container(
                      constraints: const BoxConstraints(maxHeight: 260),
                      width: double.infinity,
                      decoration: BoxDecoration(
                        border: Border(
                          left: BorderSide(
                            color: context.deniaBorder,
                            width: 1,
                          ),
                        ),
                      ),
                      padding: const EdgeInsets.only(left: 11),
                      child: SingleChildScrollView(
                        controller: _scroll,
                        child: SelectionArea(
                          child: Text(
                            _visible ?? '',
                            style: monoStyle(
                              context,
                              size: 12,
                              color: context.deniaMuted,
                            ).copyWith(height: 1.6),
                          ),
                        ),
                      ),
                    ),
                  )
                : const SizedBox(width: double.infinity),
          ),
        ],
      ),
    );
  }
}

/// Title of the thinking row; a live title carries a moving highlight so the
/// block reads as working rather than as a stale label.
class _ThinkingLabel extends StatelessWidget {
  const _ThinkingLabel({required this.title, required this.streaming});

  final String title;
  final bool streaming;

  @override
  Widget build(BuildContext context) {
    final style = TextStyle(
      fontSize: 12,
      height: 1.2,
      fontWeight: FontWeight.w500,
      color: streaming ? context.deniaText : context.deniaMuted,
    );
    if (!streaming) return Text(title, style: style);
    return _GlareText(text: title, style: style);
  }
}

/// A one-line mask that scrolls the newest characters into view.
///
/// A long thought line is wider than the row; keeping the left edge anchored
/// would show the oldest words forever. The right fade tells the reader there is
/// more text than fits without adding ellipsis noise mid-stream.
class _ThinkingSummary extends StatelessWidget {
  const _ThinkingSummary({required this.text, required this.live});

  final String text;
  final bool live;

  @override
  Widget build(BuildContext context) {
    final style = TextStyle(
      fontSize: 11.5,
      height: 1.3,
      color: live ? context.deniaMuted : context.deniaFaint,
      fontFamily: 'monospace',
    );
    if (!live) {
      return Text(text, maxLines: 1, overflow: TextOverflow.ellipsis, style: style);
    }
    return ShaderMask(
      shaderCallback: (bounds) => const LinearGradient(
        colors: [Colors.white, Colors.white, Colors.transparent],
        stops: [0.0, 0.88, 1.0],
      ).createShader(bounds),
      blendMode: BlendMode.dstIn,
      child: _GlareText(text: text, style: style, tail: true),
    );
  }
}

/// Text with a highlight band sliding across it.
///
/// The band is drawn by masking a bright copy of the same string over the base
/// colour, so the glyphs never move: only their brightness changes. That is the
/// difference between "working" and "loading" — nothing reflows.
class _GlareText extends StatefulWidget {
  const _GlareText({required this.text, required this.style, this.tail = false});

  final String text;
  final TextStyle style;

  /// Anchor to the end of the line instead of the start.
  final bool tail;

  @override
  State<_GlareText> createState() => _GlareTextState();
}

class _GlareTextState extends State<_GlareText>
    with SingleTickerProviderStateMixin {
  late final AnimationController _controller = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 2400),
  )..repeat();

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final base = widget.text;
    final align = widget.tail ? TextAlign.right : TextAlign.left;
    final unmasked = Text(
      base,
      maxLines: 1,
      softWrap: false,
      overflow: TextOverflow.clip,
      textAlign: align,
      style: widget.style,
    );
    return AnimatedBuilder(
      animation: _controller,
      builder: (context, _) {
        final shift = _controller.value * 2 - 1;
        return ShaderMask(
          shaderCallback: (bounds) => LinearGradient(
            colors: [
              widget.style.color ?? const Color(0xFFFFFFFF),
              const Color(0xFFFFFFFF),
              widget.style.color ?? const Color(0xFFFFFFFF),
            ],
            stops: [
              math.max(0.0, 0.5 + shift * 0.5 - 0.22),
              (0.5 + shift * 0.5).clamp(0.0, 1.0),
              math.min(1.0, 0.5 + shift * 0.5 + 0.22),
            ],
          ).createShader(bounds),
          blendMode: BlendMode.srcIn,
          child: unmasked,
        );
      },
    );
  }
}
