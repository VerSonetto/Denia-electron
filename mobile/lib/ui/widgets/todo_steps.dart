import 'dart:math' as math;

import 'package:material_ui/material_ui.dart';

import '../../models/transcript.dart';
import '../../theme.dart';

/// 对话流里的待办步骤栏。
///
/// 与桌面卡片刻意不同：桌面按"表"来组织（每行一条、右侧状态徽标、变化项高亮），
/// 小屏上没有横向空间放四列，于是改成**竖向步骤条** —— 左侧一条贯穿的细线把
/// 步骤串成一条时间线，每步一个状态点，右侧是文字。读者扫一眼就知道做到哪了，
/// 不需要读状态文案。
///
/// 折叠态只占一行：「3/7 完成 · 正在做：xxx」。运行中的轮次里默认展开，
/// 历史消息默认折叠（回合结束后读者关心的是结论，不是当时的清单）。
class TodoStepsCard extends StatefulWidget {
  const TodoStepsCard({
    super.key,
    required this.todos,
    this.previousTodos,
    this.running = false,
    this.initiallyExpanded,
  });

  final List<TodoStep> todos;

  /// 上一次清单：用来标出本次推进了哪几条。
  final List<TodoStep>? previousTodos;
  final bool running;

  /// 缺省：运行中展开、历史折叠。
  final bool? initiallyExpanded;

  @override
  State<TodoStepsCard> createState() => _TodoStepsCardState();
}

class _TodoStepsCardState extends State<TodoStepsCard> {
  late bool _expanded = widget.initiallyExpanded ?? widget.running;

  @override
  void didUpdateWidget(TodoStepsCard oldWidget) {
    super.didUpdateWidget(oldWidget);
    // 只跟随"运行 → 结束"这一次转变自动收起，不覆盖用户手动开合。
    if (oldWidget.running && !widget.running && widget.initiallyExpanded == null) {
      _expanded = false;
    }
  }

  int get _done =>
      widget.todos.where((step) => step.status == TodoStatus.completed).length;

  TodoStep? get _active {
    for (final step in widget.todos) {
      if (step.status == TodoStatus.inProgress) return step;
    }
    return null;
  }

  /// 本次推进了哪几条：正文与状态都相同视为没变化。
  Set<String> _changed() {
    final previous = widget.previousTodos;
    if (previous == null) return const {};
    final before = <String, TodoStatus>{
      for (final step in previous) step.content: step.status,
    };
    final changed = <String>{};
    for (final step in widget.todos) {
      final old = before[step.content];
      if (old == null || old != step.status) changed.add(step.content);
    }
    return changed;
  }

  @override
  Widget build(BuildContext context) {
    final active = _active;
    final summary = active == null
        ? '$_done/${widget.todos.length} 完成'
        : '$_done/${widget.todos.length} 完成 · 正在做：${active.content}';
    final changed = _changed();
    return Padding(
      padding: const EdgeInsets.only(bottom: 10),
      child: Container(
        decoration: BoxDecoration(
          color: context.deniaSurface,
          borderRadius: BorderRadius.circular(13),
          border: Border.all(color: context.deniaBorderSubtle, width: 0.8),
        ),
        clipBehavior: Clip.antiAlias,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            _head(context, summary, active),
            AnimatedSize(
              duration: MediaQuery.disableAnimationsOf(context)
                  ? Duration.zero
                  : const Duration(milliseconds: 180),
              curve: Curves.easeOutCubic,
              alignment: Alignment.topLeft,
              child: _expanded
                  ? Padding(
                      padding: const EdgeInsets.fromLTRB(12, 2, 12, 12),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          for (var index = 0; index < widget.todos.length; index += 1)
                            _step(
                              context,
                              widget.todos[index],
                              isLast: index == widget.todos.length - 1,
                              changed: changed.contains(widget.todos[index].content),
                            ),
                        ],
                      ),
                    )
                  : const SizedBox(width: double.infinity),
            ),
          ],
        ),
      ),
    );
  }

  Widget _head(BuildContext context, String summary, TodoStep? active) {
    return InkWell(
      onTap: () => setState(() => _expanded = !_expanded),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(12, 10, 10, 9),
        child: Row(
          children: [
            _ProgressDial(done: _done, total: widget.todos.length, running: active != null),
            const SizedBox(width: 9),
            Expanded(
              child: Text(
                summary,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(
                  fontSize: 12.5,
                  height: 1.25,
                  fontWeight: active == null ? FontWeight.w500 : FontWeight.w600,
                  color: active == null ? context.deniaMuted : context.deniaText,
                ),
              ),
            ),
            const SizedBox(width: 4),
            AnimatedRotation(
              turns: _expanded ? 0.5 : 0,
              duration: MediaQuery.disableAnimationsOf(context)
                  ? Duration.zero
                  : const Duration(milliseconds: 180),
              curve: Curves.easeOut,
              child: Icon(
                Icons.keyboard_arrow_down_rounded,
                size: 17,
                color: context.deniaTertiary,
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _step(
    BuildContext context,
    TodoStep step, {
    required bool isLast,
    required bool changed,
  }) {
    final done = step.status == TodoStatus.completed;
    final active = step.status == TodoStatus.inProgress;
    final textColor = done
        ? context.deniaTertiary
        : active
        ? context.deniaText
        : context.deniaMuted;
    return IntrinsicHeight(
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          // 左侧时间线：点在 Row 顶部对齐，连线贯穿到底（最后一步不画）。
          SizedBox(
            width: 16,
            child: Column(
              children: [
                const SizedBox(height: 4),
                _Dot(done: done, active: active),
                if (!isLast)
                  Expanded(
                    child: Container(
                      width: 1.2,
                      margin: const EdgeInsets.symmetric(vertical: 2),
                      color: context.deniaBorderSubtle,
                    ),
                  ),
              ],
            ),
          ),
          const SizedBox(width: 8),
          Expanded(
            child: Padding(
              padding: EdgeInsets.only(top: 1, bottom: isLast ? 0 : 10),
              child: Text(
                step.content,
                style: TextStyle(
                  fontSize: 13,
                  height: 1.45,
                  fontWeight: active ? FontWeight.w600 : FontWeight.w400,
                  color: textColor,
                  decoration: done ? TextDecoration.lineThrough : null,
                  decorationColor: context.deniaBorderStrong,
                ),
              ),
            ),
          ),
          if (changed)
            Padding(
              padding: const EdgeInsets.only(left: 6, top: 3),
              child: Container(
                width: 4,
                height: 4,
                decoration: BoxDecoration(
                  color: active ? context.deniaText : context.deniaTertiary,
                  shape: BoxShape.circle,
                ),
              ),
            ),
        ],
      ),
    );
  }
}

/// 环形进度：小屏上比"N/M"更省横向空间，也让"正在做"有可动的一点。
class _ProgressDial extends StatelessWidget {
  const _ProgressDial({
    required this.done,
    required this.total,
    required this.running,
  });

  final int done;
  final int total;
  final bool running;

  @override
  Widget build(BuildContext context) {
    final ratio = total == 0 ? 0.0 : done / total;
    return SizedBox(
      width: 17,
      height: 17,
      child: TweenAnimationBuilder<double>(
        tween: Tween(begin: 0, end: ratio),
        duration: MediaQuery.disableAnimationsOf(context)
            ? Duration.zero
            : const Duration(milliseconds: 320),
        curve: Curves.easeOutCubic,
        builder: (context, value, _) => CustomPaint(
          painter: _DialPainter(
            ratio: value,
            track: context.deniaBorderSubtle,
            fill: running ? context.deniaText : context.deniaTertiary,
          ),
        ),
      ),
    );
  }
}

class _DialPainter extends CustomPainter {
  const _DialPainter({
    required this.ratio,
    required this.track,
    required this.fill,
  });

  final double ratio;
  final Color track;
  final Color fill;

  @override
  void paint(Canvas canvas, Size size) {
    final center = size.center(Offset.zero);
    final radius = math.min(size.width, size.height) / 2 - 1;
    final trackPaint = Paint()
      ..style = PaintingStyle.stroke
      ..strokeWidth = 1.6
      ..color = track;
    canvas.drawCircle(center, radius, trackPaint);
    if (ratio <= 0) return;
    final fillPaint = Paint()
      ..style = PaintingStyle.stroke
      ..strokeWidth = 1.8
      ..strokeCap = StrokeCap.round
      ..color = fill;
    canvas.drawArc(
      Rect.fromCircle(center: center, radius: radius),
      -math.pi / 2,
      math.pi * 2 * ratio.clamp(0.0, 1.0),
      false,
      fillPaint,
    );
  }

  @override
  bool shouldRepaint(_DialPainter oldDelegate) =>
      oldDelegate.ratio != ratio ||
      oldDelegate.track != track ||
      oldDelegate.fill != fill;
}

/// 单个步骤的状态点。
class _Dot extends StatelessWidget {
  const _Dot({required this.done, required this.active});

  final bool done;
  final bool active;

  @override
  Widget build(BuildContext context) {
    if (done) {
      return Container(
        width: 9,
        height: 9,
        alignment: Alignment.center,
        decoration: BoxDecoration(
          color: context.deniaTertiary,
          shape: BoxShape.circle,
        ),
        child: Icon(
          Icons.check_rounded,
          size: 7,
          color: context.deniaSurface,
        ),
      );
    }
    return Container(
      width: 9,
      height: 9,
      decoration: BoxDecoration(
        shape: BoxShape.circle,
        color: active ? context.deniaText : Colors.transparent,
        border: Border.all(
          color: active ? context.deniaText : context.deniaBorderStrong,
          width: 1.3,
        ),
        boxShadow: active
            ? [
                BoxShadow(
                  color: context.deniaText.withValues(alpha: 0.18),
                  blurRadius: 5,
                  spreadRadius: 1,
                ),
              ]
            : null,
      ),
    );
  }
}
