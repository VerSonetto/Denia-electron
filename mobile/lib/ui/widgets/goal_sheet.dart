import 'dart:async';

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/format.dart';
import '../../models/goal.dart';
import '../../state/chat_controller.dart';
import '../../theme.dart';

String _formatGoalSeconds(int seconds) {
  final total = seconds < 0 ? 0 : seconds;
  final hours = total ~/ 3600;
  final minutes = (total % 3600) ~/ 60;
  final rest = total % 60;
  if (hours > 0) {
    return '${hours}h${minutes.toString().padLeft(2, '0')}m';
  }
  if (minutes > 0) {
    return '${minutes}m${rest.toString().padLeft(2, '0')}s';
  }
  return '${rest}s';
}

Color _goalStatusColor(BuildContext context, String status) {
  return switch (status) {
    'active' => context.deniaSuccess,
    'budget-limited' => context.deniaWarning,
    'complete' => context.deniaText,
    _ => context.deniaMuted,
  };
}

/// Compact session-goal bar floating above the composer dock.
class GoalEntry extends StatefulWidget {
  const GoalEntry({
    super.key,
    required this.goal,
    required this.busy,
    required this.onTap,
    required this.onToggle,
  });

  static const double dockExtent = 52;

  final SessionGoal goal;
  final bool busy;
  final VoidCallback onTap;
  final VoidCallback? onToggle;

  @override
  State<GoalEntry> createState() => _GoalEntryState();
}

class _GoalEntryState extends State<GoalEntry> {
  Timer? _ticker;

  @override
  void initState() {
    super.initState();
    _syncTicker();
  }

  @override
  void didUpdateWidget(covariant GoalEntry oldWidget) {
    super.didUpdateWidget(oldWidget);
    _syncTicker();
  }

  @override
  void dispose() {
    _ticker?.cancel();
    super.dispose();
  }

  void _syncTicker() {
    final running = widget.goal.isRunning;
    if (running && _ticker == null) {
      _ticker = Timer.periodic(const Duration(seconds: 1), (_) {
        if (mounted) setState(() {});
      });
    } else if (!running && _ticker != null) {
      _ticker?.cancel();
      _ticker = null;
    }
  }

  @override
  Widget build(BuildContext context) {
    final goal = widget.goal;
    final statusColor = _goalStatusColor(context, goal.status);
    final budgetText = goal.tokenBudget == null
        ? formatTokens(goal.tokensUsed)
        : '${formatTokens(goal.tokensUsed)}/${formatTokens(goal.tokenBudget!)}';
    final canPause = goal.status == 'active';
    final canResume =
        goal.status == 'paused' || goal.status == 'budget-limited';

    return Padding(
      padding: const EdgeInsets.fromLTRB(10, 0, 10, 6),
      child: Material(
        color: context.deniaSurface,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(18),
          side: BorderSide(color: context.deniaBorder, width: 0.8),
        ),
        clipBehavior: Clip.antiAlias,
        child: InkWell(
          onTap: widget.onTap,
          child: SizedBox(
            height: 44,
            child: Padding(
              padding: const EdgeInsets.fromLTRB(12, 0, 8, 0),
              child: Row(
                children: [
                  Container(
                    width: 6.5,
                    height: 6.5,
                    decoration: BoxDecoration(
                      color: statusColor,
                      shape: BoxShape.circle,
                    ),
                  ),
                  const SizedBox(width: 8),
                  Text(
                    goal.statusLabel,
                    style: TextStyle(
                      fontSize: 11.5,
                      fontWeight: FontWeight.w600,
                      color: statusColor,
                    ),
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text(
                      goal.objective,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(
                        fontSize: 12.5,
                        color: context.deniaText,
                      ),
                    ),
                  ),
                  const SizedBox(width: 8),
                  Container(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 7,
                      vertical: 2.5,
                    ),
                    decoration: ShapeDecoration(
                      color: context.deniaHoverFill,
                      shape: StadiumBorder(
                        side: BorderSide(
                          color: context.deniaBorderSubtle,
                          width: 0.6,
                        ),
                      ),
                    ),
                    child: Text(
                      '#$budgetText · #${goal.iteration}'.replaceFirst('#', ''),
                      style: monoStyle(
                        context,
                        size: 10.5,
                        weight: FontWeight.w500,
                        color: context.deniaMuted,
                      ).copyWith(height: 1.2),
                    ),
                  ),
                  if ((canPause || canResume) && widget.onToggle != null) ...[
                    const SizedBox(width: 4),
                    SizedBox(
                      width: 30,
                      height: 30,
                      child: IconButton(
                        padding: EdgeInsets.zero,
                        tooltip: canPause ? '暂停目标' : '恢复目标',
                        onPressed: widget.busy ? null : widget.onToggle,
                        icon: Icon(
                          canPause
                              ? Icons.pause_rounded
                              : Icons.play_arrow_rounded,
                          size: 17,
                          color: context.deniaText,
                        ),
                      ),
                    ),
                  ] else ...[
                    const SizedBox(width: 4),
                    Icon(
                      Icons.chevron_right_rounded,
                      size: 17,
                      color: context.deniaTertiary,
                    ),
                  ],
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class GoalSheet extends StatefulWidget {
  const GoalSheet({super.key, required this.chat});

  final ChatController chat;

  @override
  State<GoalSheet> createState() => _GoalSheetState();
}

class _GoalSheetState extends State<GoalSheet> {
  final _objective = TextEditingController();
  final _budget = TextEditingController();
  Timer? _ticker;
  bool _editing = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    widget.chat.addListener(_syncTicker);
    _syncTicker();
  }

  @override
  void dispose() {
    widget.chat.removeListener(_syncTicker);
    _ticker?.cancel();
    _objective.dispose();
    _budget.dispose();
    super.dispose();
  }

  void _syncTicker() {
    final running = widget.chat.goal?.isRunning ?? false;
    if (running && _ticker == null) {
      _ticker = Timer.periodic(const Duration(seconds: 1), (_) {
        if (mounted) setState(() {});
      });
    } else if (!running && _ticker != null) {
      _ticker?.cancel();
      _ticker = null;
    }
  }

  Future<void> _read() async {
    final error = await widget.chat.refreshGoal();
    if (mounted) setState(() => _error = error);
  }

  void _edit(SessionGoal? goal) {
    HapticFeedback.selectionClick();
    _objective.text = goal?.objective ?? '';
    _budget.text = goal?.tokenBudget?.toString() ?? '';
    setState(() {
      _editing = true;
      _error = null;
    });
  }

  Future<void> _change(String action) async {
    final form = action == 'set' || action == 'edit';
    final objective = _objective.text.trim();
    final budgetText = _budget.text.trim();
    final budget = int.tryParse(budgetText);
    if (form && objective.isEmpty) {
      setState(() => _error = '请输入目标内容');
      return;
    }
    if (form && budgetText.isNotEmpty && (budget == null || budget < 0)) {
      setState(() => _error = 'Token 预算须为非负整数，留空表示不限制');
      return;
    }
    HapticFeedback.lightImpact();
    final error = await widget.chat.changeGoal(
      action,
      objective: form ? objective : null,
      tokenBudget: budget == 0 ? null : budget,
      updateBudget: form,
    );
    if (!mounted) return;
    setState(() {
      _error = error;
      if (error == null) _editing = false;
    });
  }

  Future<void> _clear() async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialog) => AlertDialog(
        title: const Text('清除当前目标？'),
        content: const Text('清除后，本会话不会继续自动推进此目标。'),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(dialog, false),
            child: const Text('保留'),
          ),
          TextButton(
            onPressed: () => Navigator.pop(dialog, true),
            style: TextButton.styleFrom(foregroundColor: context.deniaDanger),
            child: const Text('清除'),
          ),
        ],
      ),
    );
    if (mounted && confirmed == true) await _change('clear');
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: widget.chat,
    builder: (context, _) {
      final goal = widget.chat.goal;
      final loaded = widget.chat.goalLoaded;
      final busy = widget.chat.goalBusy;
      final insets = MediaQuery.viewInsetsOf(context).bottom;

      return Padding(
        padding: EdgeInsets.only(bottom: insets),
        child: SafeArea(
          top: false,
          child: ConstrainedBox(
            constraints: BoxConstraints(
              maxHeight: MediaQuery.sizeOf(context).height * 0.86,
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
                          '会话目标',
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
                      if (!loaded) ...[
                        _EmptyGoalCard(
                          title: '尚未读取目标状态',
                          subtitle: '从桌面端同步当前会话的长期目标进度',
                          actionLabel: '刷新状态',
                          onAction: _read,
                        ),
                      ] else if (_editing) ...[
                        _GoalFieldLabel(text: '目标内容'),
                        _GoalTextField(
                          controller: _objective,
                          enabled: !busy,
                          minLines: 3,
                          maxLines: 5,
                          hintText: '描述验收标准与期望交付物…',
                        ),
                        const SizedBox(height: 14),
                        _GoalFieldLabel(text: 'Token 预算（选填）'),
                        _GoalTextField(
                          controller: _budget,
                          enabled: !busy,
                          minLines: 1,
                          maxLines: 1,
                          keyboardType: TextInputType.number,
                          hintText: '留空或填 0 表示不设上限',
                        ),
                        if (_error != null) ...[
                          const SizedBox(height: 10),
                          _GoalErrorBanner(message: _error!),
                        ],
                        const SizedBox(height: 16),
                        Row(
                          children: [
                            Expanded(
                              child: OutlinedButton(
                                onPressed: busy
                                    ? null
                                    : () => setState(() {
                                        _editing = false;
                                        _error = null;
                                      }),
                                style: OutlinedButton.styleFrom(
                                  minimumSize: const Size(0, 44),
                                ),
                                child: const Text('取消'),
                              ),
                            ),
                            const SizedBox(width: 10),
                            Expanded(
                              flex: 2,
                              child: FilledButton(
                                onPressed: busy
                                    ? null
                                    : () => _change(
                                        goal == null ? 'set' : 'edit',
                                      ),
                                style: FilledButton.styleFrom(
                                  minimumSize: const Size(0, 44),
                                ),
                                child: Text(busy ? '正在保存…' : '保存目标'),
                              ),
                            ),
                          ],
                        ),
                      ] else if (goal == null) ...[
                        _EmptyGoalCard(
                          title: '当前会话尚未设置目标',
                          subtitle: '启用目标模式后，每轮结束会由宿主独立校验是否达成，未完成时自动推进下一轮。',
                          actionLabel: '设置目标',
                          primary: true,
                          onAction: () => _edit(null),
                        ),
                      ] else ...[
                        _GoalSummaryCard(goal: goal),
                        if (_error != null) ...[
                          const SizedBox(height: 10),
                          _GoalErrorBanner(message: _error!),
                        ],
                        const SizedBox(height: 12),
                        Row(
                          children: [
                            if (goal.status == 'active')
                              Expanded(
                                child: OutlinedButton.icon(
                                  onPressed: busy
                                      ? null
                                      : () => _change('pause'),
                                  style: OutlinedButton.styleFrom(
                                    minimumSize: const Size(0, 42),
                                  ),
                                  icon: const Icon(
                                    Icons.pause_rounded,
                                    size: 16,
                                  ),
                                  label: const Text('暂停'),
                                ),
                              )
                            else if (goal.status == 'paused' ||
                                goal.status == 'budget-limited')
                              Expanded(
                                child: FilledButton.icon(
                                  onPressed: busy
                                      ? null
                                      : () => _change('resume'),
                                  style: FilledButton.styleFrom(
                                    minimumSize: const Size(0, 42),
                                  ),
                                  icon: const Icon(
                                    Icons.play_arrow_rounded,
                                    size: 16,
                                  ),
                                  label: const Text('恢复推进'),
                                ),
                              ),
                            if (goal.status != 'complete')
                              const SizedBox(width: 8),
                            Expanded(
                              child: OutlinedButton.icon(
                                onPressed: busy ? null : () => _edit(goal),
                                style: OutlinedButton.styleFrom(
                                  minimumSize: const Size(0, 42),
                                ),
                                icon: const Icon(Icons.edit_outlined, size: 15),
                                label: const Text('编辑'),
                              ),
                            ),
                            const SizedBox(width: 8),
                            OutlinedButton(
                              onPressed: busy ? null : _clear,
                              style: OutlinedButton.styleFrom(
                                minimumSize: const Size(0, 42),
                                foregroundColor: context.deniaDanger,
                                side: BorderSide(
                                  color: context.deniaDanger.withValues(
                                    alpha: 0.35,
                                  ),
                                  width: 0.8,
                                ),
                                padding: const EdgeInsets.symmetric(
                                  horizontal: 14,
                                ),
                              ),
                              child: const Text('清除'),
                            ),
                          ],
                        ),
                        const SizedBox(height: 18),
                        Padding(
                          padding: const EdgeInsets.only(left: 2, bottom: 8),
                          child: Text(
                            '校验历史',
                            style: TextStyle(
                              fontSize: 12,
                              fontWeight: FontWeight.w500,
                              color: context.deniaTertiary,
                            ),
                          ),
                        ),
                        if (goal.verifications.isEmpty)
                          Container(
                            padding: const EdgeInsets.all(14),
                            decoration: BoxDecoration(
                              color: context.deniaRaised,
                              borderRadius: BorderRadius.circular(16),
                              border: Border.all(
                                color: context.deniaBorderSubtle,
                                width: 0.8,
                              ),
                            ),
                            child: Text(
                              '本轮完成后将在此记录校验结论。',
                              style: TextStyle(
                                fontSize: 12.5,
                                color: context.deniaMuted,
                              ),
                            ),
                          )
                        else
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
                                  i < goal.verifications.length;
                                  i += 1
                                ) ...[
                                  if (i > 0)
                                    Divider(
                                      height: 1,
                                      color: context.deniaBorderSubtle,
                                    ),
                                  _VerificationRow(
                                    entry:
                                        goal.verifications[goal
                                                .verifications
                                                .length -
                                            1 -
                                            i],
                                  ),
                                ],
                              ],
                            ),
                          ),
                      ],
                    ],
                  ),
                ),
              ],
            ),
          ),
        ),
      );
    },
  );
}

class _GoalSummaryCard extends StatelessWidget {
  const _GoalSummaryCard({required this.goal});

  final SessionGoal goal;

  @override
  Widget build(BuildContext context) {
    final statusColor = _goalStatusColor(context, goal.status);
    final budget = goal.tokenBudget;
    final ratio = (budget != null && budget > 0)
        ? (goal.tokensUsed / budget).clamp(0.0, 1.0)
        : null;
    final elapsed = _formatGoalSeconds(goal.liveElapsedSeconds());

    return Container(
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: context.deniaRaised,
        borderRadius: BorderRadius.circular(18),
        border: Border.all(color: context.deniaBorderSubtle, width: 0.8),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                decoration: ShapeDecoration(
                  color: statusColor.withValues(alpha: 0.12),
                  shape: StadiumBorder(
                    side: BorderSide(
                      color: statusColor.withValues(alpha: 0.32),
                      width: 0.6,
                    ),
                  ),
                ),
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Container(
                      width: 5.5,
                      height: 5.5,
                      decoration: BoxDecoration(
                        color: statusColor,
                        shape: BoxShape.circle,
                      ),
                    ),
                    const SizedBox(width: 5),
                    Text(
                      goal.statusLabel,
                      style: TextStyle(
                        fontSize: 11.5,
                        fontWeight: FontWeight.w600,
                        color: statusColor,
                      ),
                    ),
                  ],
                ),
              ),
              const Spacer(),
              Text(
                '第 ${goal.iteration} 轮 · $elapsed',
                style: monoStyle(
                  context,
                  size: 11.5,
                  color: context.deniaMuted,
                ).copyWith(height: 1.2),
              ),
            ],
          ),
          const SizedBox(height: 12),
          SelectableText(
            goal.objective,
            style: TextStyle(
              fontSize: 14,
              height: 1.45,
              color: context.deniaText,
            ),
          ),
          const SizedBox(height: 14),
          Row(
            children: [
              Text(
                '累计用量',
                style: TextStyle(fontSize: 12, color: context.deniaMuted),
              ),
              const Spacer(),
              Text(
                budget == null
                    ? '${formatTokens(goal.tokensUsed)} tokens · 不限预算'
                    : '${formatTokens(goal.tokensUsed)} / ${formatTokens(budget)} tokens',
                style: monoStyle(
                  context,
                  size: 11.5,
                  weight: FontWeight.w500,
                  color: context.deniaText,
                ).copyWith(height: 1.2),
              ),
            ],
          ),
          if (ratio != null) ...[
            const SizedBox(height: 8),
            ClipRRect(
              borderRadius: BorderRadius.circular(4),
              child: LinearProgressIndicator(
                value: ratio,
                minHeight: 5,
                backgroundColor: context.deniaBorder,
                valueColor: AlwaysStoppedAnimation<Color>(
                  ratio >= 1.0 ? context.deniaWarning : context.deniaText,
                ),
              ),
            ),
          ],
        ],
      ),
    );
  }
}

class _VerificationRow extends StatelessWidget {
  const _VerificationRow({required this.entry});

  final GoalVerification entry;

  @override
  Widget build(BuildContext context) {
    final badgeColor = switch (entry.outcome) {
      'pass' => context.deniaSuccess,
      'failed' => context.deniaDanger,
      _ => context.deniaWarning,
    };
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Text(
                '第 ${entry.iteration} 轮',
                style: monoStyle(
                  context,
                  size: 12,
                  weight: FontWeight.w600,
                  color: context.deniaText,
                ).copyWith(height: 1.2),
              ),
              const SizedBox(width: 8),
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 2),
                decoration: ShapeDecoration(
                  color: badgeColor.withValues(alpha: 0.12),
                  shape: StadiumBorder(
                    side: BorderSide(
                      color: badgeColor.withValues(alpha: 0.3),
                      width: 0.6,
                    ),
                  ),
                ),
                child: Text(
                  entry.outcomeLabel,
                  style: TextStyle(
                    fontSize: 10.5,
                    fontWeight: FontWeight.w600,
                    color: badgeColor,
                  ),
                ),
              ),
              const Spacer(),
              if (entry.at > 0)
                Text(
                  TimeOfDay.fromDateTime(
                    DateTime.fromMillisecondsSinceEpoch(entry.at),
                  ).format(context),
                  style: monoStyle(
                    context,
                    size: 11,
                    color: context.deniaTertiary,
                  ).copyWith(height: 1.2),
                ),
            ],
          ),
          if (entry.reason != null && entry.reason!.trim().isNotEmpty) ...[
            const SizedBox(height: 6),
            Text(
              entry.reason!.trim(),
              style: TextStyle(
                fontSize: 12.5,
                height: 1.4,
                color: context.deniaMuted,
              ),
            ),
          ],
          if (entry.nextAction != null &&
              entry.nextAction!.trim().isNotEmpty) ...[
            const SizedBox(height: 4),
            Text(
              '下一步：${entry.nextAction!.trim()}',
              style: TextStyle(
                fontSize: 12,
                height: 1.4,
                color: context.deniaTertiary,
              ),
            ),
          ],
        ],
      ),
    );
  }
}

class _EmptyGoalCard extends StatelessWidget {
  const _EmptyGoalCard({
    required this.title,
    required this.subtitle,
    required this.actionLabel,
    required this.onAction,
    this.primary = false,
  });

  final String title;
  final String subtitle;
  final String actionLabel;
  final VoidCallback onAction;
  final bool primary;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.all(18),
      decoration: BoxDecoration(
        color: context.deniaRaised,
        borderRadius: BorderRadius.circular(18),
        border: Border.all(color: context.deniaBorderSubtle, width: 0.8),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Container(
                width: 34,
                height: 34,
                decoration: BoxDecoration(
                  color: context.deniaHoverFill,
                  borderRadius: BorderRadius.circular(10),
                  border: Border.all(
                    color: context.deniaBorderSubtle,
                    width: 0.6,
                  ),
                ),
                child: Icon(
                  Icons.flag_outlined,
                  size: 17,
                  color: context.deniaText,
                ),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: Text(
                  title,
                  style: const TextStyle(
                    fontSize: 14.5,
                    fontWeight: FontWeight.w600,
                  ),
                ),
              ),
            ],
          ),
          const SizedBox(height: 10),
          Text(
            subtitle,
            style: TextStyle(
              fontSize: 12.5,
              height: 1.45,
              color: context.deniaMuted,
            ),
          ),
          const SizedBox(height: 14),
          if (primary)
            FilledButton.icon(
              onPressed: onAction,
              style: FilledButton.styleFrom(minimumSize: const Size(0, 42)),
              icon: const Icon(Icons.add_rounded, size: 17),
              label: Text(actionLabel),
            )
          else
            OutlinedButton(
              onPressed: onAction,
              style: OutlinedButton.styleFrom(minimumSize: const Size(0, 42)),
              child: Text(actionLabel),
            ),
        ],
      ),
    );
  }
}

class _GoalFieldLabel extends StatelessWidget {
  const _GoalFieldLabel({required this.text});

  final String text;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(left: 2, bottom: 6),
      child: Text(
        text,
        style: TextStyle(
          fontSize: 12,
          fontWeight: FontWeight.w500,
          color: context.deniaTertiary,
        ),
      ),
    );
  }
}

class _GoalTextField extends StatelessWidget {
  const _GoalTextField({
    required this.controller,
    required this.enabled,
    required this.minLines,
    required this.maxLines,
    required this.hintText,
    this.keyboardType,
  });

  final TextEditingController controller;
  final bool enabled;
  final int minLines;
  final int maxLines;
  final String hintText;
  final TextInputType? keyboardType;

  @override
  Widget build(BuildContext context) {
    return Container(
      clipBehavior: Clip.antiAlias,
      decoration: BoxDecoration(
        color: context.deniaRaised,
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: context.deniaBorder, width: 0.8),
      ),
      child: TextField(
        controller: controller,
        enabled: enabled,
        minLines: minLines,
        maxLines: maxLines,
        keyboardType: keyboardType,
        cursorColor: context.deniaText,
        style: const TextStyle(fontSize: 14, height: 1.45),
        decoration: InputDecoration(
          isDense: true,
          filled: false,
          border: InputBorder.none,
          enabledBorder: InputBorder.none,
          focusedBorder: InputBorder.none,
          disabledBorder: InputBorder.none,
          errorBorder: InputBorder.none,
          focusedErrorBorder: InputBorder.none,
          contentPadding: const EdgeInsets.fromLTRB(13, 11, 13, 11),
          hintText: hintText,
          hintStyle: TextStyle(fontSize: 13.5, color: context.deniaTertiary),
        ),
      ),
    );
  }
}

class _GoalErrorBanner extends StatelessWidget {
  const _GoalErrorBanner({required this.message});

  final String message;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
      decoration: BoxDecoration(
        color: context.deniaDanger.withValues(alpha: 0.1),
        borderRadius: BorderRadius.circular(12),
        border: Border.all(
          color: context.deniaDanger.withValues(alpha: 0.3),
          width: 0.8,
        ),
      ),
      child: Text(
        message,
        style: TextStyle(fontSize: 12.5, color: context.deniaDanger),
      ),
    );
  }
}
