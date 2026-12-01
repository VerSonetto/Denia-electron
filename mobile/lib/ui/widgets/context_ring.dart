library;

import 'dart:math' as math;

import 'package:material_ui/material_ui.dart';

import '../../core/format.dart';
import '../../models/context_usage.dart';
import '../../theme.dart';

/// Context-window segment colors derived from Denia Desktop (`composer.css`):
/// `#9D8CFF` violet, `#2DD4BF` teal, `#F0A83C` amber, plus calm cool companions.
Color _partColor(BuildContext context, ContextPartKey key) {
  final dark = context.isDark;
  return switch (key) {
    ContextPartKey.systemPrompt =>
      dark ? const Color(0xFF9D8CFF) : const Color(0xFF7560EB),
    ContextPartKey.metaUserContext =>
      dark ? const Color(0xFF6187D8) : const Color(0xFF4369BE),
    ContextPartKey.skills =>
      dark ? const Color(0xFF2DD4BF) : const Color(0xFF129A88),
    ContextPartKey.systemTools =>
      dark ? const Color(0xFF38BDF8) : const Color(0xFF0284C7),
    ContextPartKey.mcpTools =>
      dark ? const Color(0xFFC084FC) : const Color(0xFF9333EA),
    ContextPartKey.messages =>
      dark ? const Color(0xFFF0A83C) : const Color(0xFFD98218),
  };
}

String _share(int tokens, int total) {
  final value = tokens / total * 100;
  if (value > 0 && value < 0.1) return '<0.1%';
  return '${value.toStringAsFixed(1)}%';
}

/// Percentage ring drawn next to the composer's send key (`40×40` tap target,
/// `16×16` glyph) so it stays compact in both collapsed and expanded states.
class ContextRing extends StatelessWidget {
  const ContextRing({super.key, required this.usage, required this.onTap});

  final ContextUsage usage;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final percent = usage.percent;
    final nearFull = percent >= 80;
    final track = context.deniaBorder;
    final fill = nearFull ? context.deniaWarning : context.deniaMuted;

    return Tooltip(
      message: '上下文已用 $percent%',
      child: SizedBox(
        width: 40,
        height: 40,
        child: Center(
          child: Material(
            color: Colors.transparent,
            shape: const CircleBorder(),
            clipBehavior: Clip.antiAlias,
            child: InkWell(
              onTap: onTap,
              customBorder: const CircleBorder(),
              child: SizedBox(
                width: 32,
                height: 32,
                child: Center(
                  child: SizedBox(
                    width: 16,
                    height: 16,
                    child: CustomPaint(
                      painter: _RingPainter(
                        ratio: usage.ratio,
                        track: track,
                        fill: fill,
                      ),
                    ),
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _RingPainter extends CustomPainter {
  const _RingPainter({
    required this.ratio,
    required this.track,
    required this.fill,
  });

  final double ratio;
  final Color track;
  final Color fill;

  @override
  void paint(Canvas canvas, Size size) {
    final centre = Offset(size.width / 2, size.height / 2);
    final radius = math.min(size.width, size.height) / 2 - 1.1;
    final trackPaint = Paint()
      ..style = PaintingStyle.stroke
      ..strokeWidth = 1.7
      ..color = track;
    canvas.drawCircle(centre, radius, trackPaint);
    if (ratio <= 0) return;
    final fillPaint = Paint()
      ..style = PaintingStyle.stroke
      ..strokeWidth = 1.7
      ..strokeCap = StrokeCap.round
      ..color = fill;
    canvas.drawArc(
      Rect.fromCircle(center: centre, radius: radius),
      -math.pi / 2,
      2 * math.pi * ratio,
      false,
      fillPaint,
    );
  }

  @override
  bool shouldRepaint(_RingPainter old) =>
      old.ratio != ratio || old.track != track || old.fill != fill;
}

Future<void> showContextSheet(
  BuildContext context, {
  required ContextUsage usage,
  required Future<String?> Function() onCompact,
  required bool canCompact,
  Listenable? updates,
  ContextUsage? Function()? readUsage,
  bool Function()? readCanCompact,
}) {
  return showModalBottomSheet<void>(
    context: context,
    showDragHandle: true,
    isScrollControlled: true,
    builder: (sheetContext) {
      Widget buildSheet() {
        final current = readUsage == null ? usage : readUsage();
        if (current == null) {
          return const SafeArea(
            child: Padding(
              padding: EdgeInsets.all(24),
              child: Text('暂无上下文占用数据'),
            ),
          );
        }
        return _ContextSheet(
          usage: current,
          onCompact: onCompact,
          canCompact: readCanCompact?.call() ?? canCompact,
        );
      }
      return updates == null
          ? buildSheet()
          : ListenableBuilder(listenable: updates, builder: (_, _) => buildSheet());
    },
  );
}

class _ContextSheet extends StatefulWidget {
  const _ContextSheet({
    required this.usage,
    required this.onCompact,
    required this.canCompact,
  });

  final ContextUsage usage;
  final Future<String?> Function() onCompact;
  final bool canCompact;

  @override
  State<_ContextSheet> createState() => _ContextSheetState();
}

class _ContextSheetState extends State<_ContextSheet> {
  bool _busy = false;
  String? _note;

  Future<void> _compact() async {
    if (_busy || !widget.canCompact) return;
    setState(() {
      _busy = true;
      _note = null;
    });
    final error = await widget.onCompact();
    if (!mounted) return;
    setState(() {
      _busy = false;
      _note = error ?? '已提交上下文压缩请求，结果将在对话流中更新';
    });
  }

  @override
  Widget build(BuildContext context) {
    final usage = widget.usage;
    final splitTotal = usage.parts.fold<int>(
      0,
      (sum, part) => sum + part.tokens,
    );
    return SafeArea(
      child: ConstrainedBox(
        constraints: BoxConstraints(
          maxHeight: MediaQuery.sizeOf(context).height * 0.84,
        ),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(20, 4, 14, 12),
              child: Row(
                children: [
                  const Expanded(
                    child: Text(
                      '上下文窗口占用',
                      style: TextStyle(
                        fontSize: 17,
                        fontWeight: FontWeight.w600,
                        letterSpacing: -0.25,
                      ),
                    ),
                  ),
                  IconButton(
                    tooltip: '关闭',
                    onPressed: () => Navigator.pop(context),
                    icon: Icon(
                      Icons.close_rounded,
                      size: 19,
                      color: context.deniaMuted,
                    ),
                  ),
                ],
              ),
            ),
            Flexible(
              child: ListView(
                shrinkWrap: true,
                padding: const EdgeInsets.fromLTRB(20, 0, 20, 20),
                children: [
                  Container(
                    padding: const EdgeInsets.all(16),
                    decoration: BoxDecoration(
                      color: context.deniaRaised,
                      borderRadius: BorderRadius.circular(18),
                      border: Border.all(
                        color: context.deniaBorderSubtle,
                        width: 0.8,
                      ),
                    ),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Row(
                          crossAxisAlignment: CrossAxisAlignment.baseline,
                          textBaseline: TextBaseline.alphabetic,
                          children: [
                            Text(
                              '${usage.percent}%',
                              style: const TextStyle(
                                fontSize: 32,
                                fontWeight: FontWeight.w600,
                                letterSpacing: -0.9,
                                height: 1.05,
                              ),
                            ),
                            const SizedBox(width: 8),
                            Text(
                              '已使用',
                              style: TextStyle(
                                fontSize: 12.5,
                                color: context.deniaMuted,
                              ),
                            ),
                            const Spacer(),
                            Text(
                              '~${formatTokens(usage.usedTokens)} / ${formatTokens(usage.windowTokens)}',
                              style: monoStyle(
                                context,
                                size: 12,
                                weight: FontWeight.w500,
                                color: context.deniaMuted,
                              ),
                            ),
                          ],
                        ),
                        const SizedBox(height: 14),
                        _StackedBar(usage: usage, total: splitTotal),
                      ],
                    ),
                  ),
                  if (usage.hasParts) ...[
                    const SizedBox(height: 16),
                    Padding(
                      padding: const EdgeInsets.only(left: 2, bottom: 8),
                      child: Text(
                        '分项明细',
                        style: TextStyle(
                          fontSize: 12,
                          fontWeight: FontWeight.w500,
                          color: context.deniaTertiary,
                        ),
                      ),
                    ),
                    Container(
                      decoration: BoxDecoration(
                        color: context.deniaRaised,
                        borderRadius: BorderRadius.circular(16),
                        border: Border.all(
                          color: context.deniaBorderSubtle,
                          width: 0.8,
                        ),
                      ),
                      child: Column(
                        children: [
                          for (
                            var i = 0;
                            i < usage.parts.length;
                            i += 1
                          ) ...[
                            if (i > 0)
                              Divider(
                                height: 1,
                                color: context.deniaBorderSubtle,
                              ),
                            Padding(
                              padding: const EdgeInsets.symmetric(
                                horizontal: 14,
                                vertical: 10,
                              ),
                              child: Row(
                                children: [
                                  Container(
                                    width: 8,
                                    height: 8,
                                    margin: const EdgeInsets.only(right: 10),
                                    decoration: BoxDecoration(
                                      color: _partColor(
                                        context,
                                        usage.parts[i].key,
                                      ),
                                      shape: BoxShape.circle,
                                    ),
                                  ),
                                  Expanded(
                                    child: Text(
                                      usage.parts[i].label,
                                      style: const TextStyle(
                                        fontSize: 13.5,
                                        fontWeight: FontWeight.w400,
                                      ),
                                    ),
                                  ),
                                  Text(
                                    formatTokens(usage.parts[i].tokens),
                                    style: monoStyle(
                                      context,
                                      size: 11.5,
                                      color: context.deniaTertiary,
                                    ),
                                  ),
                                  const SizedBox(width: 10),
                                  SizedBox(
                                    width: 48,
                                    child: Text(
                                      splitTotal <= 0
                                          ? '—'
                                          : _share(
                                              usage.parts[i].tokens,
                                              splitTotal,
                                            ),
                                      textAlign: TextAlign.right,
                                      style: monoStyle(
                                        context,
                                        size: 12,
                                        weight: FontWeight.w500,
                                        color: context.deniaText,
                                      ),
                                    ),
                                  ),
                                ],
                              ),
                            ),
                          ],
                        ],
                      ),
                    ),
                    const SizedBox(height: 8),
                    Text(
                      usage.measured
                          ? '各分段与预测总量吻合，按下一轮实际负载估算。'
                          : '各分段为启发式估算值，总量以模型服务商上报为准。',
                      style: TextStyle(
                        fontSize: 11.5,
                        height: 1.5,
                        color: context.deniaTertiary,
                      ),
                    ),
                  ],
                  const SizedBox(height: 18),
                  FilledButton.icon(
                    onPressed: !widget.canCompact || _busy ? null : _compact,
                    icon: _busy
                        ? SizedBox(
                            width: 15,
                            height: 15,
                            child: CircularProgressIndicator(
                              strokeWidth: 2,
                              color: context.scheme.onPrimary,
                            ),
                          )
                        : const Icon(Icons.compress_rounded, size: 17),
                    label: Text(
                      _busy
                          ? '正在请求压缩…'
                          : widget.canCompact
                          ? '立即压缩上下文'
                          : '当前轮次运行中，结束后可压缩',
                    ),
                  ),
                  if (_note != null)
                    Padding(
                      padding: const EdgeInsets.only(top: 10),
                      child: Text(
                        _note!,
                        textAlign: TextAlign.center,
                        style: TextStyle(
                          fontSize: 12,
                          height: 1.5,
                          color: context.deniaMuted,
                        ),
                      ),
                    ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _StackedBar extends StatelessWidget {
  const _StackedBar({required this.usage, required this.total});

  final ContextUsage usage;
  final int total;

  @override
  Widget build(BuildContext context) {
    final ratio = usage.ratio;
    final segments = usage.hasParts && total > 0
        ? [
            for (final part in usage.parts)
              if (part.tokens > 0)
                (
                  key: part.key,
                  flex: part.tokens,
                  color: _partColor(context, part.key),
                ),
          ]
        : const <({ContextPartKey key, int flex, Color color})>[];
    return SizedBox(
      height: 7,
      child: ClipRRect(
        borderRadius: BorderRadius.circular(999),
        child: LayoutBuilder(
          builder: (context, constraints) {
            final filled = constraints.maxWidth * ratio;
            if (segments.isEmpty) {
              return Row(
                children: [
                  Container(width: filled, color: context.deniaText),
                  Expanded(child: Container(color: context.deniaBorder)),
                ],
              );
            }
            return Stack(
              children: [
                Positioned.fill(
                  child: Container(color: context.deniaBorder),
                ),
                SizedBox(
                  width: filled,
                  height: 7,
                  child: Row(
                    children: [
                      for (final segment in segments)
                        Expanded(
                          flex: segment.flex,
                          child: Container(color: segment.color),
                        ),
                    ],
                  ),
                ),
              ],
            );
          },
        ),
      ),
    );
  }
}
