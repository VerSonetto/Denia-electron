import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/json.dart';
import '../../models/session.dart';
import '../../models/transcript.dart';
import '../../theme.dart';
import 'markdown_view.dart';

({String title, String plan, String preview}) _parsePlanArgs(
  PendingApproval? approval,
) {
  if (approval == null) {
    return (title: '', plan: '', preview: '点击阅读完整方案并选择批准或修订');
  }
  JsonMap args = const {};
  try {
    args = asMap(jsonDecode(approval.argsPreview));
  } catch (_) {
    args = const {};
  }
  final title = asString(args['title']).trim();
  final plan = asString(args['plan']).trim();
  if (title.isNotEmpty) {
    return (title: title, plan: plan, preview: title);
  }
  final firstLine = plan
      .split('\n')
      .map((line) => line.replaceFirst(RegExp(r'^[#>*\-\s]+'), '').trim())
      .firstWhere((line) => line.isNotEmpty, orElse: () => '点击阅读完整方案并选择批准或修订');
  return (title: title, plan: plan, preview: firstLine);
}

/// Floating dock entry aligned with `AskEntry` when `exit_plan` awaits review.
class PlanReviewEntry extends StatelessWidget {
  const PlanReviewEntry({super.key, required this.onTap, this.approval});

  static double dockExtentOf(BuildContext context) =>
      (MediaQuery.textScalerOf(context).scale(28) + 16)
          .clamp(64.0, double.infinity)
          .toDouble();

  final VoidCallback onTap;
  final PendingApproval? approval;

  @override
  Widget build(BuildContext context) {
    final parsed = _parsePlanArgs(approval);
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 0, 16, 8),
      child: Semantics(
        liveRegion: true,
        button: true,
        label: '计划待审批，${parsed.preview}',
        excludeSemantics: true,
        onTap: onTap,
        child: Material(
          color: context.deniaSurface,
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(16),
            side: BorderSide(color: context.deniaBorderStrong, width: 0.8),
          ),
          clipBehavior: Clip.antiAlias,
          child: InkWell(
            onTap: onTap,
            child: SizedBox(
              height: dockExtentOf(context) - 8,
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 12),
                child: Row(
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
                        Icons.architecture_rounded,
                        size: 18,
                        color: context.deniaText,
                      ),
                    ),
                    const SizedBox(width: 10),
                    Expanded(
                      child: Column(
                        mainAxisAlignment: MainAxisAlignment.center,
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          const Text(
                            '计划待审批',
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(
                              fontSize: 13,
                              fontWeight: FontWeight.w600,
                            ),
                          ),
                          Text(
                            parsed.preview,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(
                              fontSize: 12,
                              color: context.deniaMuted,
                            ),
                          ),
                        ],
                      ),
                    ),
                    const SizedBox(width: 8),
                    Icon(
                      Icons.keyboard_arrow_up_rounded,
                      size: 20,
                      color: context.deniaMuted,
                    ),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class PlanReviewSheet extends StatefulWidget {
  const PlanReviewSheet({
    super.key,
    required this.approval,
    required this.pending,
    required this.currentModelLabel,
    required this.pickModel,
    required this.onDecision,
    required this.onExit,
  });

  final PendingApproval approval;
  final bool pending;
  final String? currentModelLabel;
  final Future<ModelChoice?> Function(BuildContext) pickModel;
  final Future<String?> Function(
    String decision,
    PermissionChoice? mode,
    ModelChoice? model,
    String feedback,
  )
  onDecision;
  final Future<String?> Function() onExit;

  @override
  State<PlanReviewSheet> createState() => _PlanReviewSheetState();
}

class _PlanReviewSheetState extends State<PlanReviewSheet> {
  final _feedback = TextEditingController();
  late final ({String title, String plan, String preview}) _parsed;
  var _mode = PermissionChoice.autoEdit;
  ModelChoice? _model;
  var _approve = true;
  var _busy = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    _parsed = _parsePlanArgs(widget.approval);
  }

  @override
  void dispose() {
    _feedback.dispose();
    super.dispose();
  }

  Future<void> _run(Future<String?> Function() action) async {
    HapticFeedback.lightImpact();
    setState(() {
      _busy = true;
      _error = null;
    });
    final error = await action();
    if (!mounted) return;
    if (error == null) {
      Navigator.of(context).pop();
      return;
    }
    setState(() {
      _busy = false;
      _error = error;
    });
  }

  @override
  Widget build(BuildContext context) {
    final plan = _parsed.plan;
    final title = _parsed.title;
    final enabled = widget.pending && !_busy;
    final screenHeight = MediaQuery.sizeOf(context).height;
    final insets = MediaQuery.viewInsetsOf(context).bottom;

    return Padding(
      padding: EdgeInsets.only(bottom: insets),
      child: SafeArea(
        top: false,
        child: ConstrainedBox(
          constraints: BoxConstraints(maxHeight: screenHeight * 0.88),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(20, 4, 14, 10),
                child: Row(
                  children: [
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            title.isEmpty ? '计划审批' : title,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: const TextStyle(
                              fontSize: 17,
                              fontWeight: FontWeight.w600,
                              letterSpacing: -0.25,
                            ),
                          ),
                          const SizedBox(height: 2),
                          Text(
                            widget.pending ? '等待你的审批决策' : '该审批已结算',
                            style: TextStyle(
                              fontSize: 12,
                              color: widget.pending
                                  ? context.deniaMuted
                                  : context.deniaTertiary,
                            ),
                          ),
                        ],
                      ),
                    ),
                    IconButton(
                      tooltip: '关闭',
                      onPressed: () => Navigator.of(context).pop(),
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
                      padding: const EdgeInsets.all(15),
                      decoration: BoxDecoration(
                        color: context.deniaRaised,
                        borderRadius: BorderRadius.circular(18),
                        border: Border.all(
                          color: context.deniaBorderSubtle,
                          width: 0.8,
                        ),
                      ),
                      child: plan.isNotEmpty
                          ? MarkdownView(plan)
                          : Text(
                              '未能读取计划正文',
                              style: TextStyle(
                                fontSize: 13,
                                color: context.deniaMuted,
                              ),
                            ),
                    ),
                    const SizedBox(height: 16),
                    _SegmentedRow(
                      children: [
                        _SegmentItem(
                          label: '批准执行',
                          icon: Icons.check_rounded,
                          selected: _approve,
                          enabled: enabled,
                          onTap: () => setState(() => _approve = true),
                        ),
                        _SegmentItem(
                          label: '退回修改',
                          icon: Icons.edit_note_rounded,
                          selected: !_approve,
                          enabled: enabled,
                          onTap: () => setState(() => _approve = false),
                        ),
                      ],
                    ),
                    if (_approve) ...[
                      const SizedBox(height: 12),
                      Container(
                        padding: const EdgeInsets.all(12),
                        decoration: BoxDecoration(
                          color: context.deniaRaised,
                          borderRadius: BorderRadius.circular(16),
                          border: Border.all(
                            color: context.deniaBorderSubtle,
                            width: 0.8,
                          ),
                        ),
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.stretch,
                          children: [
                            Text(
                              '批准后执行权限',
                              style: TextStyle(
                                fontSize: 11.5,
                                fontWeight: FontWeight.w500,
                                color: context.deniaTertiary,
                              ),
                            ),
                            const SizedBox(height: 8),
                            _SegmentedRow(
                              children: [
                                for (final mode in [
                                  PermissionChoice.autoEdit,
                                  PermissionChoice.full,
                                ])
                                  _SegmentItem(
                                    label: mode.label,
                                    selected: _mode == mode,
                                    danger: mode == PermissionChoice.full,
                                    enabled: enabled,
                                    onTap: () => setState(() => _mode = mode),
                                  ),
                              ],
                            ),
                            if (_mode == PermissionChoice.full) ...[
                              const SizedBox(height: 6),
                              Text(
                                PermissionChoice.full.description,
                                style: TextStyle(
                                  fontSize: 11.5,
                                  color: context.deniaDanger,
                                ),
                              ),
                            ],
                            const SizedBox(height: 10),
                            Material(
                              color: context.deniaHoverFill,
                              borderRadius: BorderRadius.circular(12),
                              clipBehavior: Clip.antiAlias,
                              child: InkWell(
                                onTap: enabled
                                    ? () async {
                                        final picked = await widget.pickModel(
                                          context,
                                        );
                                        if (mounted && picked != null) {
                                          setState(() => _model = picked);
                                        }
                                      }
                                    : null,
                                child: Padding(
                                  padding: const EdgeInsets.symmetric(
                                    horizontal: 12,
                                    vertical: 9,
                                  ),
                                  child: Row(
                                    children: [
                                      Icon(
                                        Icons.tune_rounded,
                                        size: 15,
                                        color: context.deniaMuted,
                                      ),
                                      const SizedBox(width: 8),
                                      Text(
                                        '执行模型',
                                        style: TextStyle(
                                          fontSize: 12.5,
                                          color: context.deniaMuted,
                                        ),
                                      ),
                                      const Spacer(),
                                      if (_model?.reasoningEffort != null) ...[
                                        DeniaEffortMeter(
                                          effort: _model!.reasoningEffort,
                                          height: 11,
                                        ),
                                        const SizedBox(width: 6),
                                      ],
                                      Flexible(
                                        child: Text(
                                          _model?.model ??
                                              widget.currentModelLabel ??
                                              '跟随当前会话',
                                          maxLines: 1,
                                          overflow: TextOverflow.ellipsis,
                                          style: monoStyle(
                                            context,
                                            size: 12,
                                            weight: FontWeight.w500,
                                            color: context.deniaText,
                                          ),
                                        ),
                                      ),
                                      const SizedBox(width: 4),
                                      Icon(
                                        Icons.chevron_right_rounded,
                                        size: 16,
                                        color: context.deniaTertiary,
                                      ),
                                    ],
                                  ),
                                ),
                              ),
                            ),
                          ],
                        ),
                      ),
                    ],
                    const SizedBox(height: 12),
                    Container(
                      clipBehavior: Clip.antiAlias,
                      decoration: BoxDecoration(
                        color: context.deniaRaised,
                        borderRadius: BorderRadius.circular(16),
                        border: Border.all(
                          color: context.deniaBorder,
                          width: 0.8,
                        ),
                      ),
                      child: TextField(
                        controller: _feedback,
                        enabled: enabled,
                        minLines: 2,
                        maxLines: 4,
                        cursorColor: context.deniaText,
                        style: const TextStyle(fontSize: 13.5, height: 1.45),
                        decoration: InputDecoration(
                          isDense: true,
                          filled: false,
                          hintText: _approve
                              ? '补充执行建议或约束（选填）…'
                              : '说明需要调整的方向，交由 AI 修订后重新提交…',
                          hintStyle: TextStyle(
                            fontSize: 13,
                            color: context.deniaTertiary,
                          ),
                          border: InputBorder.none,
                          enabledBorder: InputBorder.none,
                          focusedBorder: InputBorder.none,
                          disabledBorder: InputBorder.none,
                          errorBorder: InputBorder.none,
                          focusedErrorBorder: InputBorder.none,
                          contentPadding: const EdgeInsets.all(13),
                        ),
                      ),
                    ),
                    if (_error != null) ...[
                      const SizedBox(height: 10),
                      Text(
                        _error!,
                        style: TextStyle(
                          fontSize: 12.5,
                          color: context.deniaDanger,
                        ),
                      ),
                    ],
                    const SizedBox(height: 16),
                    Row(
                      children: [
                        OutlinedButton(
                          onPressed: enabled ? () => _run(widget.onExit) : null,
                          style: OutlinedButton.styleFrom(
                            minimumSize: const Size(88, 44),
                            padding: const EdgeInsets.symmetric(horizontal: 14),
                          ),
                          child: const Text('退出计划'),
                        ),
                        const SizedBox(width: 10),
                        Expanded(
                          child: FilledButton(
                            onPressed: enabled && (plan.isNotEmpty || !_approve)
                                ? () => _run(
                                    () => widget.onDecision(
                                      _approve ? 'allow-once' : 'reject',
                                      _approve ? _mode : null,
                                      _approve ? _model : null,
                                      _feedback.text,
                                    ),
                                  )
                                : null,
                            style: FilledButton.styleFrom(
                              minimumSize: const Size(0, 44),
                            ),
                            child: Text(
                              _busy
                                  ? '正在提交…'
                                  : _approve
                                  ? '确认执行'
                                  : '提交修改意见',
                            ),
                          ),
                        ),
                      ],
                    ),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _SegmentedRow extends StatelessWidget {
  const _SegmentedRow({required this.children});

  final List<Widget> children;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.all(3.5),
      decoration: BoxDecoration(
        color: context.deniaSurface,
        borderRadius: BorderRadius.circular(13),
        border: Border.all(color: context.deniaBorderSubtle, width: 0.8),
      ),
      child: Row(
        children: [
          for (var i = 0; i < children.length; i += 1) ...[
            if (i > 0) const SizedBox(width: 4),
            Expanded(child: children[i]),
          ],
        ],
      ),
    );
  }
}

class _SegmentItem extends StatelessWidget {
  const _SegmentItem({
    required this.label,
    required this.selected,
    required this.enabled,
    required this.onTap,
    this.icon,
    this.danger = false,
  });

  final String label;
  final IconData? icon;
  final bool selected;
  final bool enabled;
  final bool danger;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final fg = !enabled
        ? context.deniaTertiary
        : selected
        ? (danger ? context.deniaDanger : context.deniaText)
        : context.deniaMuted;
    return Material(
      color: selected
          ? (danger
                ? context.deniaDanger.withValues(alpha: 0.12)
                : context.deniaActiveFill)
          : Colors.transparent,
      borderRadius: BorderRadius.circular(10),
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: enabled
            ? () {
                HapticFeedback.selectionClick();
                onTap();
              }
            : null,
        borderRadius: BorderRadius.circular(10),
        child: Container(
          height: 35,
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(10),
            border: selected
                ? Border.all(
                    color: danger
                        ? context.deniaDanger.withValues(alpha: 0.35)
                        : context.deniaBorderStrong,
                    width: 0.8,
                  )
                : null,
          ),
          alignment: Alignment.center,
          child: Row(
            mainAxisAlignment: MainAxisAlignment.center,
            mainAxisSize: MainAxisSize.min,
            children: [
              if (icon != null) ...[
                Icon(icon, size: 15, color: fg),
                const SizedBox(width: 5),
              ],
              Flexible(
                child: Text(
                  label,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                    fontSize: 13,
                    fontWeight: selected ? FontWeight.w600 : FontWeight.w500,
                    color: fg,
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
