import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import '../../models/session.dart';
import '../../models/transcript.dart';
import '../../theme.dart';
import 'denia_logo.dart';
import 'stream_blocks.dart';

class UserMessageView extends StatelessWidget {
  const UserMessageView({
    super.key,
    required this.item,
    this.showRewind = false,
    this.onTap,
    this.onRewind,
  });

  final UserMessageItem item;
  final bool showRewind;
  final VoidCallback? onTap;
  final VoidCallback? onRewind;

  @override
  Widget build(BuildContext context) {
    final maxWidth = MediaQuery.sizeOf(context).width * 0.84;
    return Padding(
      padding: EdgeInsets.only(bottom: showRewind ? 8 : 20, top: 4),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.end,
        children: [
          Row(
            mainAxisAlignment: MainAxisAlignment.end,
            children: [
              _MessageTap(
                onTap: onTap,
                child: ConstrainedBox(
                  constraints: BoxConstraints(maxWidth: maxWidth),
                  child: Container(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 15,
                      vertical: 10.5,
                    ),
                    decoration: BoxDecoration(
                      color: context.deniaBubble,
                      borderRadius: BorderRadius.circular(20),
                      border: Border.all(
                        color: context.deniaBorderSubtle,
                        width: 0.8,
                      ),
                    ),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        if (item.text.trim().isNotEmpty)
                          SelectionArea(
                            child: Text(
                              item.text,
                              style: const TextStyle(
                                fontSize: 15,
                                height: 1.54,
                                letterSpacing: -0.05,
                              ),
                            ),
                          ),
                        if (item.images.isNotEmpty) ...[
                          if (item.text.trim().isNotEmpty)
                            const SizedBox(height: 8),
                          Wrap(
                            spacing: 6,
                            runSpacing: 6,
                            children: [
                              for (final image in item.images)
                                _UserImage(image: image),
                            ],
                          ),
                        ],
                      ],
                    ),
                  ),
                ),
              ),
            ],
          ),
          AnimatedSize(
            duration: const Duration(milliseconds: 160),
            curve: Curves.easeOut,
            alignment: Alignment.topRight,
            child: showRewind && onRewind != null
                ? Padding(
                    padding: const EdgeInsets.only(top: 6, right: 2),
                    child: Tooltip(
                      message: '回退到此消息',
                      child: Material(
                        color: context.deniaLayer2,
                        shape: const StadiumBorder(),
                        clipBehavior: Clip.antiAlias,
                        child: InkWell(
                          onTap: onRewind,
                          customBorder: const StadiumBorder(),
                          child: Container(
                            padding: const EdgeInsets.symmetric(
                              horizontal: 10,
                              vertical: 5,
                            ),
                            decoration: ShapeDecoration(
                              shape: StadiumBorder(
                                side: BorderSide(
                                  color: context.deniaBorder,
                                  width: 0.8,
                                ),
                              ),
                            ),
                            child: Row(
                              mainAxisSize: MainAxisSize.min,
                              children: [
                                Icon(
                                  Icons.undo_rounded,
                                  size: 13,
                                  color: context.deniaMuted,
                                ),
                                const SizedBox(width: 4),
                                Text(
                                  '回退到此消息',
                                  style: TextStyle(
                                    fontSize: 11.5,
                                    fontWeight: FontWeight.w500,
                                    color: context.deniaText,
                                  ),
                                ),
                              ],
                            ),
                          ),
                        ),
                      ),
                    ),
                  )
                : const SizedBox.shrink(),
          ),
        ],
      ),
    );
  }
}

class _MessageTap extends StatefulWidget {
  const _MessageTap({required this.child, this.onTap});

  final Widget child;
  final VoidCallback? onTap;

  @override
  State<_MessageTap> createState() => _MessageTapState();
}

class _MessageTapState extends State<_MessageTap> {
  Offset? _origin;
  DateTime? _downAt;
  bool _moved = false;

  void _down(PointerDownEvent event) {
    _origin = event.position;
    _downAt = DateTime.now();
    _moved = false;
  }

  void _move(PointerMoveEvent event) {
    final origin = _origin;
    if (origin != null && (event.position - origin).distance > 7) {
      _moved = true;
    }
  }

  void _up(PointerUpEvent event) {
    final downAt = _downAt;
    final isTap =
        !_moved &&
        downAt != null &&
        DateTime.now().difference(downAt) < const Duration(milliseconds: 420);
    _origin = null;
    _downAt = null;
    _moved = false;
    if (isTap) widget.onTap?.call();
  }

  void _cancel(PointerCancelEvent event) {
    _origin = null;
    _downAt = null;
    _moved = false;
  }

  @override
  Widget build(BuildContext context) {
    return Listener(
      behavior: HitTestBehavior.translucent,
      onPointerDown: _down,
      onPointerMove: _move,
      onPointerUp: _up,
      onPointerCancel: _cancel,
      child: widget.child,
    );
  }
}

class _UserImage extends StatelessWidget {
  const _UserImage({required this.image});

  final ImageAttachment image;

  @override
  Widget build(BuildContext context) {
    Uint8List? bytes;
    try {
      bytes = base64Decode(image.data);
    } catch (_) {
      bytes = null;
    }
    if (bytes == null) {
      return Container(
        width: 120,
        height: 90,
        decoration: BoxDecoration(
          color: context.deniaRaised,
          borderRadius: BorderRadius.circular(12),
          border: Border.all(color: context.deniaBorderSubtle, width: 0.8),
        ),
        alignment: Alignment.center,
        child: Icon(Icons.broken_image_outlined, color: context.deniaMuted),
      );
    }
    return Container(
      decoration: BoxDecoration(
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: context.deniaBorderSubtle, width: 0.8),
      ),
      clipBehavior: Clip.antiAlias,
      child: Image.memory(
        bytes,
        width: 160,
        height: 180,
        fit: BoxFit.cover,
        errorBuilder: (context, error, stack) => Container(
          width: 160,
          height: 120,
          color: context.deniaRaised,
          alignment: Alignment.center,
          child: Icon(Icons.broken_image_outlined, color: context.deniaMuted),
        ),
      ),
    );
  }
}

/// Reading-first assistant response evolved from Denia Desktop (`conversation.css`):
/// quiet reasoning trace, crisp Markdown prose, animated Denia ink indicator
/// while awaiting tokens, and a subtle copy/token footer on completion.
class AssistantMessageView extends StatelessWidget {
  const AssistantMessageView({
    super.key,
    required this.item,
    this.showActions = false,
  });

  final AssistantItem item;
  final bool showActions;

  @override
  Widget build(BuildContext context) {
    final reasoning = item.reasoningText;
    final texts = item.blocks
        .where(
          (block) =>
              block.kind == AssistantBlockKind.text &&
              block.text.trim().isNotEmpty,
        )
        .toList(growable: false);
    final reasoningDuration = item.blocks
        .where((block) => block.kind == AssistantBlockKind.reasoning)
        .map((block) => block.durationMs)
        .firstWhere((value) => value != null, orElse: () => null);
    final bodyText = texts.map((block) => block.text).join('\n\n').trim();
    final hasBody = reasoning.isNotEmpty || texts.isNotEmpty;

    return Padding(
      padding: const EdgeInsets.only(bottom: 22),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (reasoning.isNotEmpty)
            StreamingThinking(
              text: reasoning,
              streaming: item.streaming && texts.isEmpty,
              durationMs: reasoningDuration,
            ),
          if (texts.isNotEmpty)
            for (final block in texts)
              Padding(
                padding: const EdgeInsets.only(bottom: 2),
                child: StreamingMarkdown(
                  text: block.text,
                  streaming: item.streaming && identical(block, texts.last),
                ),
              ),
          if (!hasBody && item.streaming)
            const Padding(
              padding: EdgeInsets.only(top: 2, bottom: 4),
              child: _WaitingReply(),
            ),
          if (item.interrupted)
            Padding(
              padding: const EdgeInsets.only(top: 6),
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 4),
                decoration: ShapeDecoration(
                  color: context.deniaWarning.withValues(alpha: 0.10),
                  shape: StadiumBorder(
                    side: BorderSide(
                      color: context.deniaWarning.withValues(alpha: 0.25),
                      width: 0.8,
                    ),
                  ),
                ),
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Icon(
                      Icons.stop_circle_outlined,
                      size: 13,
                      color: context.deniaWarning,
                    ),
                    const SizedBox(width: 4),
                    Text(
                      '已中断',
                      style: TextStyle(
                        fontSize: 11.5,
                        fontWeight: FontWeight.w500,
                        color: context.deniaWarning,
                      ),
                    ),
                  ],
                ),
              ),
            ),
          if (item.streaming && hasBody)
            Padding(
              padding: const EdgeInsets.only(top: 4),
              child: BlinkingCaret(
                color: context.deniaText.withValues(alpha: 0.72),
              ),
            ),
          if (showActions && !item.streaming && bodyText.isNotEmpty)
            _AssistantActions(text: bodyText, usage: item.usage),
        ],
      ),
    );
  }
}

class _WaitingReply extends StatelessWidget {
  const _WaitingReply();

  @override
  Widget build(BuildContext context) {
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        const DeniaInkMark(size: 17),
        const SizedBox(width: 8),
        Text(
          '思考中…',
          style: TextStyle(
            fontSize: 13,
            color: context.deniaTertiary,
          ),
        ),
      ],
    );
  }
}

class _AssistantActions extends StatelessWidget {
  const _AssistantActions({required this.text, required this.usage});

  final String text;
  final TokenUsage? usage;

  Future<void> _copy(BuildContext context) async {
    await Clipboard.setData(ClipboardData(text: text));
    if (!context.mounted) return;
    ScaffoldMessenger.of(context)
        .showSnackBar(const SnackBar(content: Text('回答已复制')));
  }

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(top: 6),
      child: Row(
        children: [
          Material(
            color: Colors.transparent,
            shape: const StadiumBorder(),
            clipBehavior: Clip.antiAlias,
            child: InkWell(
              onTap: () => _copy(context),
              customBorder: const StadiumBorder(),
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 5),
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Icon(
                      Icons.copy_rounded,
                      size: 13,
                      color: context.deniaTertiary,
                    ),
                    const SizedBox(width: 4),
                    Text(
                      '复制',
                      style: TextStyle(
                        fontSize: 12,
                        fontWeight: FontWeight.w500,
                        color: context.deniaTertiary,
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ),
          const Spacer(),
          if (usage != null && usage!.outputTokens > 0)
            Text(
              '${compactTokens(usage!.outputTokens)} tokens',
              style: monoStyle(
                context,
                size: 11,
                color: context.deniaFaint,
              ),
            ),
        ],
      ),
    );
  }
}

class NoticeView extends StatefulWidget {
  const NoticeView({super.key, required this.item});

  final NoticeItem item;

  @override
  State<NoticeView> createState() => _NoticeViewState();
}

class _NoticeViewState extends State<NoticeView> {
  bool _expanded = false;

  @override
  Widget build(BuildContext context) {
    final item = widget.item;
    final color = switch (item.kind) {
      NoticeKind.error => context.deniaDanger,
      NoticeKind.warning => context.deniaWarning,
      _ => context.deniaMuted,
    };
    final icon = switch (item.kind) {
      NoticeKind.error => Icons.error_outline_rounded,
      NoticeKind.warning => Icons.warning_amber_rounded,
      NoticeKind.compaction => Icons.compress_rounded,
      NoticeKind.command => Icons.terminal_rounded,
      NoticeKind.info => Icons.info_outline_rounded,
    };
    final expandable =
        item.kind == NoticeKind.compaction ||
        (item.kind == NoticeKind.command && item.text.length > 240);

    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: Material(
        color: item.kind == NoticeKind.error
            ? context.deniaDanger.withValues(alpha: 0.07)
            : context.deniaLayer2,
        borderRadius: BorderRadius.circular(14),
        clipBehavior: Clip.antiAlias,
        child: InkWell(
          onTap: expandable
              ? () => setState(() => _expanded = !_expanded)
              : null,
          child: Container(
            width: double.infinity,
            padding: const EdgeInsets.symmetric(horizontal: 13, vertical: 10),
            decoration: BoxDecoration(
              borderRadius: BorderRadius.circular(14),
              border: Border.all(
                color: item.kind == NoticeKind.error
                    ? color.withValues(alpha: 0.25)
                    : context.deniaBorderSubtle,
                width: 0.8,
              ),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Icon(icon, size: 15, color: color),
                    const SizedBox(width: 7),
                    Expanded(
                      child: Text(
                        item.title,
                        style: TextStyle(
                          fontSize: 12.5,
                          height: 1.35,
                          fontWeight: FontWeight.w500,
                          color: item.kind == NoticeKind.info
                              ? context.deniaMuted
                              : color,
                        ),
                      ),
                    ),
                    if (expandable)
                      Icon(
                        _expanded
                            ? Icons.keyboard_arrow_up_rounded
                            : Icons.keyboard_arrow_down_rounded,
                        size: 16,
                        color: context.deniaTertiary,
                      ),
                  ],
                ),
                if (item.text.trim().isNotEmpty && (_expanded || !expandable))
                  Padding(
                    padding: const EdgeInsets.only(top: 6, left: 22),
                    child: item.kind == NoticeKind.command
                        ? Text(
                            item.text,
                            style: monoStyle(context, size: 11.5),
                            maxLines: _expanded ? null : 6,
                            overflow: _expanded ? null : TextOverflow.ellipsis,
                          )
                        : Text(
                            item.text,
                            style: TextStyle(
                              fontSize: 12.5,
                              height: 1.55,
                              color: context.deniaMuted,
                            ),
                          ),
                  ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class BlinkingCaret extends StatefulWidget {
  const BlinkingCaret({super.key, required this.color});

  final Color color;

  @override
  State<BlinkingCaret> createState() => _BlinkingCaretState();
}

class _BlinkingCaretState extends State<BlinkingCaret>
    with SingleTickerProviderStateMixin {
  late final AnimationController _controller = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 650),
  )..repeat(reverse: true);

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return FadeTransition(
      opacity: Tween<double>(begin: 0.2, end: 0.92).animate(_controller),
      child: Container(
        width: 2.2,
        height: 15,
        decoration: BoxDecoration(
          color: widget.color,
          borderRadius: BorderRadius.circular(2),
        ),
      ),
    );
  }
}

String compactTokens(int value) {
  if (value >= 1000) {
    return '${(value / 1000).toStringAsFixed(value >= 10000 ? 0 : 1)}k';
  }
  return '$value';
}
