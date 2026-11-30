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

/// Quiet collapsible reasoning trace evolved from Denia Desktop (`conversation.css`).
class StreamingThinking extends StatefulWidget {
  const StreamingThinking({
    super.key,
    required this.text,
    required this.streaming,
    this.durationMs,
  });

  final String text;
  final bool streaming;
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
      padding: const EdgeInsets.only(bottom: 12),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Material(
            color: Colors.transparent,
            borderRadius: BorderRadius.circular(10),
            clipBehavior: Clip.antiAlias,
            child: InkWell(
              onTap: canOpen
                  ? () => setState(() {
                      _touched = true;
                      _expanded = !_expanded;
                    })
                  : null,
              borderRadius: BorderRadius.circular(10),
              child: Padding(
                padding: const EdgeInsets.symmetric(vertical: 5, horizontal: 2),
                child: Row(
                  children: [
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
                          Icons.keyboard_arrow_down_rounded,
                          size: 16,
                          color: context.deniaTertiary,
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
                    padding: const EdgeInsets.only(top: 4, left: 4),
                    child: Container(
                      constraints: const BoxConstraints(maxHeight: 260),
                      width: double.infinity,
                      decoration: BoxDecoration(
                        border: Border(
                          left: BorderSide(
                            color: widget.streaming
                                ? context.deniaBorderStrong
                                : context.deniaBorder,
                            width: 1.5,
                          ),
                        ),
                      ),
                      child: SingleChildScrollView(
                        controller: _scroll,
                        padding: const EdgeInsets.fromLTRB(12, 2, 4, 4),
                        child: SelectionArea(
                          child: Text(
                            _visible ?? '',
                            style: TextStyle(
                              fontSize: 13,
                              height: 1.6,
                              color: context.deniaMuted,
                            ),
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

class _ThinkingLabel extends StatelessWidget {
  const _ThinkingLabel({required this.title, required this.streaming});

  final String title;
  final bool streaming;

  @override
  Widget build(BuildContext context) {
    final style = TextStyle(
      fontSize: 12.5,
      height: 1.2,
      fontWeight: FontWeight.w500,
      color: streaming ? context.deniaMuted : context.deniaTertiary,
    );
    if (!streaming) return Text(title, style: style);
    return _GlareText(text: title, style: style);
  }
}

class _ThinkingSummary extends StatelessWidget {
  const _ThinkingSummary({required this.text, required this.live});

  final String text;
  final bool live;

  @override
  Widget build(BuildContext context) {
    final style = TextStyle(
      fontSize: 12,
      height: 1.25,
      color: live ? context.deniaTertiary : context.deniaFaint,
    );
    if (!live) {
      return Text(
        text,
        maxLines: 1,
        overflow: TextOverflow.ellipsis,
        style: style,
      );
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

class _GlareText extends StatefulWidget {
  const _GlareText({
    required this.text,
    required this.style,
    this.tail = false,
  });

  final String text;
  final TextStyle style;
  final bool tail;

  @override
  State<_GlareText> createState() => _GlareTextState();
}

class _GlareTextState extends State<_GlareText>
    with SingleTickerProviderStateMixin {
  late final AnimationController _controller = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 2200),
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
    final highlight = context.deniaText;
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
              widget.style.color ?? highlight,
              highlight,
              widget.style.color ?? highlight,
            ],
            stops: [
              math.max(0.0, 0.5 + shift * 0.5 - 0.24),
              (0.5 + shift * 0.5).clamp(0.0, 1.0),
              math.min(1.0, 0.5 + shift * 0.5 + 0.24),
            ],
          ).createShader(bounds),
          blendMode: BlendMode.srcIn,
          child: unmasked,
        );
      },
    );
  }
}
