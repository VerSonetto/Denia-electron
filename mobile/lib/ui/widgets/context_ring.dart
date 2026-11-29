/// Context occupancy for the composer: a 14px ring that opens a breakdown sheet.
///
/// The console puts this next to the send key because it answers one question at
/// the moment the question is worth asking — "am I about to overrun the window?"
/// A phone has no hover and no room for a sidebar panel, so the same reading is
/// split in two: the ring carries the percentage at a glance, and a bottom sheet
/// carries the per-part split plus the manual compaction key.
library;

import 'dart:math' as math;

import 'package:material_ui/material_ui.dart';

import '../../models/context_usage.dart';
import '../../theme.dart';

/// Colour per split source: a fixed legend, so the same segment keeps the
/// same hue in the bar and in the rows below it.
Color _partColor(BuildContext context, ContextPartKey key) {
  final dark = context.isDark;
  return switch (key) {
    ContextPartKey.systemPrompt =>
      dark ? const Color(0xFF8FA6C4) : const Color(0xFF5C7CA6),
    ContextPartKey.metaUserContext =>
      dark ? const Color(0xFF9C8FC4) : const Color(0xFF7666A8),
    ContextPartKey.skills =>
      dark ? const Color(0xFF7FB3B8) : const Color(0xFF3F7C82),
    ContextPartKey.systemTools =>
      dark ? const Color(0xFF8FBFA8) : const Color(0xFF4F8A70),
    ContextPartKey.mcpTools =>
      dark ? const Color(0xFFC4A98F) : const Color(0xFF9A7346),
    ContextPartKey.messages =>
      dark ? const Color(0xFFA8ACB4) : const Color(0xFF6B7280),
  };
}

/// Share of the split total, keeping a non-zero part visible.
String _share(int tokens, int total) {
  final value = tokens / total * 100;
  if (value > 0 && value < 0.1) return '<0.1%';
  return '${value.toStringAsFixed(1)}%';
}

/// Compact token count: under 1k plain, then k / M, keeping one decimal while
/// the mantissa is below 100 (so "9.9k" never collapses to "10k" too early).
String _tokens(int value) {
  String scaled(double candidate) => candidate >= 100
      ? candidate.round().toString()
      : (candidate * 10).round().toStringAsFixed(1);
  if (value < 1000) return value.toString();
  if (value < 1000000) return "${scaled(value / 1000)}k";
  return "${scaled(value / 1000000)}M";
}

/// Percentage ring drawn next to the composer's model key.
///
/// Renders nothing without a measurement: an empty ring reads as "0% used" and
/// would be a lie. The tap target is padded beyond the 14px glyph so it stays
/// reachable on a phone.
class ContextRing extends StatelessWidget {
  const ContextRing({super.key, required this.usage, required this.onTap});

  final ContextUsage usage;

  /// Opens the breakdown sheet.
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final percent = usage.percent;
    // Near capacity is a warning, not decoration: the reader needs to see the
    // change without reading the number.
    final nearFull = percent >= 80;
    final track = context.deniaBorder.withValues(alpha: 0.9);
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
    final radius = math.min(size.width, size.height) / 2 - 1;
    final trackPaint = Paint()
      ..style = PaintingStyle.stroke
      ..strokeWidth = 1.6
      ..color = track;
    canvas.drawCircle(centre, radius, trackPaint);
    if (ratio <= 0) return;
    final fillPaint = Paint()
      ..style = PaintingStyle.stroke
      ..strokeWidth = 1.6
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

/// Breakdown sheet: the ring's numbers, the per-part split, and compaction.
///
/// `onCompact` is null when the reader cannot compact right now (session running,
/// or the host did not give us a session id) — the key is then disabled rather
/// than hidden, so the affordance stays discoverable.
Future<void> showContextSheet(
  BuildContext context, {
  required ContextUsage usage,
  required Future<String?> Function() onCompact,
  required bool canCompact,
}) {
  return showModalBottomSheet<void>(
    context: context,
    showDragHandle: true,
    isScrollControlled: true,
    builder: (sheetContext) => _ContextSheet(
      usage: usage,
      onCompact: onCompact,
      canCompact: canCompact,
    ),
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
      // Compaction is accepted asynchronously and reported through the event
      // stream, so a null result means "queued", not "done".
      _note = error ?? '已请求压缩，结果会显示在对话里';
    });
  }

  @override
  Widget build(BuildContext context) {
    final usage = widget.usage;
    final splitTotal = usage.parts.fold<int>(0, (sum, part) => sum + part.tokens);
    return SafeArea(
      child: ConstrainedBox(
        constraints: BoxConstraints(
          maxHeight: MediaQuery.sizeOf(context).height * 0.82,
        ),
        child: ListView(
          shrinkWrap: true,
          padding: const EdgeInsets.fromLTRB(20, 0, 20, 18),
          children: [
            Row(
              crossAxisAlignment: CrossAxisAlignment.baseline,
              textBaseline: TextBaseline.alphabetic,
              children: [
                Text(
                  '${usage.percent}%',
                  style: const TextStyle(
                    fontSize: 28,
                    fontWeight: FontWeight.w600,
                    letterSpacing: -0.6,
                    height: 1.1,
                  ),
                ),
                const SizedBox(width: 8),
                Text(
                  '上下文已用',
                  style: TextStyle(fontSize: 13, color: context.deniaMuted),
                ),
                const Spacer(),
                Text(
                  '~${_tokens(usage.usedTokens)} / ${_tokens(usage.windowTokens)}',
                  style: monoStyle(context, size: 11.5, color: context.deniaFaint),
                ),
              ],
            ),
            const SizedBox(height: 12),
            _StackedBar(usage: usage, total: splitTotal),
            if (usage.hasParts) ...[
              const SizedBox(height: 16),
              for (final part in usage.parts)
                Padding(
                  padding: const EdgeInsets.symmetric(vertical: 4),
                  child: Row(
                    children: [
                      Container(
                        width: 8,
                        height: 8,
                        margin: const EdgeInsets.only(right: 8),
                        decoration: BoxDecoration(
                          color: _partColor(context, part.key),
                          shape: BoxShape.circle,
                        ),
                      ),
                      Expanded(
                        child: Text(
                          part.label,
                          style: const TextStyle(fontSize: 13, height: 1.35),
                        ),
                      ),
                      Text(
                        splitTotal <= 0 ? '—' : _share(part.tokens, splitTotal),
                        style: monoStyle(
                          context,
                          size: 11.5,
                          color: context.deniaMuted,
                        ),
                      ),
                    ],
                  ),
                ),
              const SizedBox(height: 6),
              Text(
                usage.measured
                    ? '分段与总量一致，按实际请求估算。'
                    : '分段为估算值，总量取提供方上报的用量。',
                style: TextStyle(
                  fontSize: 11,
                  height: 1.5,
                  color: context.deniaFaint,
                ),
              ),
            ],
            const SizedBox(height: 18),
            SizedBox(
              height: 44,
              child: OutlinedButton.icon(
                onPressed: !widget.canCompact || _busy ? null : _compact,
                icon: _busy
                    ? const SizedBox(
                        width: 14,
                        height: 14,
                        child: CircularProgressIndicator(strokeWidth: 1.8),
                      )
                    : const Icon(Icons.compress, size: 16),
                label: Text(
                  _busy
                      ? '正在压缩…'
                      : widget.canCompact
                      ? '立即压缩上下文'
                      : '本轮运行中，结束后可压缩',
                  style: const TextStyle(fontSize: 13.5),
                ),
              ),
            ),
            if (_note != null)
              Padding(
                padding: const EdgeInsets.only(top: 8),
                child: Text(
                  _note!,
                  style: TextStyle(
                    fontSize: 11.5,
                    height: 1.5,
                    color: context.deniaMuted,
                  ),
                ),
              ),
          ],
        ),
      ),
    );
  }
}

/// Segment bar: widths follow each part's share of the window, so the bar's
/// filled area equals the ring's percentage instead of filling the full width.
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
      height: 6,
      child: ClipRRect(
        borderRadius: BorderRadius.circular(3),
        child: LayoutBuilder(
          builder: (context, constraints) {
            final filled = constraints.maxWidth * ratio;
            if (segments.isEmpty) {
              return Row(
                children: [
                  Container(width: filled, color: context.deniaMuted),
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
                  height: 6,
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
