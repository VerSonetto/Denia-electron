import 'package:material_ui/material_ui.dart';

import '../../models/context_usage.dart';
import '../../theme.dart';
import 'composer_glass.dart';
import 'composer_morph.dart';
import 'context_ring.dart';

/// Collapsible frosted-glass composer preserving the original morphing layout:
///
/// Closed: [+ add] [draft ....................] [ring + send/stop]
/// Open:   [draft ...................................]
///         [+ add] [model + effort]           [ring + send/stop]
///
/// The add key exists before expansion. Once the key drops to the action row,
/// the draft slides smoothly back to the card's line head.
class Composer extends StatefulWidget {
  const Composer({
    super.key,
    required this.controller,
    required this.focusNode,
    required this.running,
    required this.sending,
    required this.cancelling,
    required this.connected,
    required this.modelLabel,
    required this.onSend,
    required this.onStop,
    required this.onAddTap,
    required this.onModelTap,
    this.reasoningEffort,
    this.contextUsage,
    this.onContextTap,
    this.canOptimize = false,
    this.optimizing = false,
    this.optimized = false,
    this.onOptimize,
    this.onCancelOptimize,
    this.onUndoOptimize,
  });

  final TextEditingController controller;
  final FocusNode focusNode;
  final bool running;
  final bool sending;
  final bool cancelling;
  final bool connected;
  final String? modelLabel;
  final String? reasoningEffort;
  final Future<void> Function() onSend;
  final Future<void> Function() onStop;
  final VoidCallback onAddTap;
  final VoidCallback onModelTap;
  final ContextUsage? contextUsage;
  final VoidCallback? onContextTap;
  final bool canOptimize;
  final bool optimizing;
  final bool optimized;
  final VoidCallback? onOptimize;
  final VoidCallback? onCancelOptimize;
  final VoidCallback? onUndoOptimize;

  @override
  State<Composer> createState() => _ComposerState();
}

class _ComposerState extends State<Composer>
    with SingleTickerProviderStateMixin {
  late final AnimationController _open = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 240),
  );
  late final Animation<double> _fade = CurvedAnimation(
    parent: _open,
    curve: const Interval(0.18, 1, curve: Curves.easeOut),
  );
  late final ValueNotifier<bool> _hasDraft = ValueNotifier(
    widget.controller.text.trim().isNotEmpty,
  );
  String? _lastDraft;
  bool _focused = false;

  @override
  void initState() {
    super.initState();
    _focused = widget.focusNode.hasFocus;
    _lastDraft = widget.controller.text;
    widget.focusNode.addListener(_syncOpen);
    widget.controller.addListener(_syncDraft);
    _syncOpen();
  }

  @override
  void didUpdateWidget(Composer oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.focusNode != widget.focusNode) {
      oldWidget.focusNode.removeListener(_syncOpen);
      widget.focusNode.addListener(_syncOpen);
    }
    if (oldWidget.controller != widget.controller) {
      oldWidget.controller.removeListener(_syncDraft);
      widget.controller.addListener(_syncDraft);
      _syncDraft();
    }
    _syncOpen();
  }

  @override
  void dispose() {
    widget.focusNode.removeListener(_syncOpen);
    widget.controller.removeListener(_syncDraft);
    _hasDraft.dispose();
    _open.dispose();
    super.dispose();
  }

  void _syncDraft() {
    final text = widget.controller.text;
    if (text == _lastDraft) return;
    _lastDraft = text;
    final hasDraft = text.trim().isNotEmpty;
    if (_hasDraft.value == hasDraft) return;
    _hasDraft.value = hasDraft;
    _syncOpen();
  }

  void _syncOpen() {
    final hasFocus = widget.focusNode.hasFocus;
    if (hasFocus != _focused && mounted) {
      setState(() => _focused = hasFocus);
    }
    final shouldOpen = hasFocus || _hasDraft.value;
    if (shouldOpen) {
      if (!_open.isForwardOrCompleted) _open.forward();
    } else if (!_open.isDismissed) {
      _open.reverse();
    }
  }

  @override
  Widget build(BuildContext context) {
    final selectorFill = context.isDark
        ? Colors.white.withValues(alpha: 0.08)
        : Colors.black.withValues(alpha: 0.055);

    final field = TextField(
      controller: widget.controller,
      focusNode: widget.focusNode,
      minLines: 1,
      maxLines: 5,
      keyboardType: TextInputType.multiline,
      textInputAction: TextInputAction.newline,
      style: const TextStyle(fontSize: 15, height: 1.4),
      cursorWidth: 1.6,
      cursorColor: context.deniaText,
      decoration: InputDecoration(
        isDense: true,
        filled: false,
        border: InputBorder.none,
        enabledBorder: InputBorder.none,
        focusedBorder: InputBorder.none,
        disabledBorder: InputBorder.none,
        errorBorder: InputBorder.none,
        focusedErrorBorder: InputBorder.none,
        contentPadding: const EdgeInsets.fromLTRB(6, 10, 4, 10),
        hintStyle: TextStyle(
          color: MediaQuery.highContrastOf(context)
              ? context.deniaText
              : context.deniaMuted,
        ),
        hintText: !widget.connected
            ? '连接断开，等待重连…'
            : widget.running
            ? '补充要求以引导当前轮次…'
            : '给 Denia 发消息…',
      ),
    );

    final add = _AddKey(onTap: widget.onAddTap, fill: selectorFill);

    final usage = widget.contextUsage;
    final ring = usage == null
        ? const SizedBox.shrink()
        : ContextRing(usage: usage, onTap: widget.onContextTap ?? () {});

    final showOptimize =
        (widget.canOptimize && widget.onOptimize != null) ||
        widget.optimizing ||
        (widget.optimized && widget.onUndoOptimize != null);
    final optimize = _OptimizeKey(
      optimizing: widget.optimizing,
      optimized: widget.optimized,
      fill: selectorFill,
      onTap: widget.optimizing
          ? widget.onCancelOptimize
          : widget.optimized
          ? widget.onUndoOptimize
          : widget.onOptimize,
    );
    final footer = FadeTransition(
      opacity: _fade,
      child: ConstrainedBox(
        constraints: BoxConstraints(
          maxWidth: MediaQuery.sizeOf(context).width * 0.64,
        ),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Flexible(
              child: _ModelPill(
                label: widget.modelLabel ?? '选择模型',
                effort: widget.reasoningEffort,
                fill: selectorFill,
                onTap: widget.onModelTap,
              ),
            ),
            if (showOptimize) ...[const SizedBox(width: 6), optimize],
          ],
        ),
      ),
    );

    // Cursor moves and edits to an existing draft do not change the action.
    final trailing = ValueListenableBuilder<bool>(
      valueListenable: _hasDraft,
      builder: (context, hasDraft, _) {
        final stop = widget.running && !hasDraft;
        return _PrimaryKey(
          busy: stop ? widget.cancelling : widget.sending,
          enabled:
              widget.connected &&
              !(stop ? widget.cancelling : widget.sending) &&
              (stop || hasDraft),
          tooltip: stop
              ? '停止本轮'
              : widget.running
              ? '发送引导'
              : '发送消息',
          icon: stop
              ? Icons.stop_rounded
              : widget.running
              ? Icons.bolt_rounded
              : Icons.arrow_upward_rounded,
          onPressed: stop ? widget.onStop : widget.onSend,
        );
      },
    );

    return SafeArea(
      top: false,
      minimum: const EdgeInsets.only(bottom: 8),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(10, 4, 10, 0),
        child: ComposerGlass(
          focused: _focused,
          child: ComposerMorph(
            open: _open,
            children: [
              field,
              add,
              footer,
              _TrailingCluster(ring: ring, action: trailing),
            ],
          ),
        ),
      ),
    );
  }
}

class _TrailingCluster extends StatelessWidget {
  const _TrailingCluster({required this.ring, required this.action});

  final Widget ring;
  final Widget action;

  @override
  Widget build(BuildContext context) {
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [ring, if (ring is! SizedBox) const SizedBox(width: 2), action],
    );
  }
}

class _AddKey extends StatelessWidget {
  const _AddKey({required this.onTap, required this.fill});

  final VoidCallback onTap;
  final Color fill;

  @override
  Widget build(BuildContext context) {
    return Tooltip(
      message: '模型与权限',
      child: SizedBox(
        width: 44,
        height: 44,
        child: Center(
          child: Material(
            color: fill,
            shape: const CircleBorder(),
            clipBehavior: Clip.antiAlias,
            child: InkWell(
              onTap: onTap,
              customBorder: const CircleBorder(),
              child: Container(
                width: 34,
                height: 34,
                decoration: ShapeDecoration(
                  shape: CircleBorder(
                    side: BorderSide(
                      color: context.deniaBorderSubtle,
                      width: 0.6,
                    ),
                  ),
                ),
                child: Icon(
                  Icons.add_rounded,
                  size: 18,
                  color: context.deniaText,
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _ModelPill extends StatelessWidget {
  const _ModelPill({
    required this.label,
    required this.fill,
    required this.onTap,
    this.effort,
  });

  final String label;
  final String? effort;
  final Color fill;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final hasEffort = effort != null && effort!.isNotEmpty;
    final height = MediaQuery.textScalerOf(context).scale(30).clamp(30.0, 46.0);
    return Material(
      color: fill,
      shape: const StadiumBorder(),
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: onTap,
        customBorder: const StadiumBorder(),
        child: Container(
          height: height,
          padding: const EdgeInsets.fromLTRB(10, 0, 6, 0),
          decoration: ShapeDecoration(
            shape: StadiumBorder(
              side: BorderSide(color: context.deniaBorderSubtle, width: 0.6),
            ),
          ),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              if (hasEffort) ...[
                DeniaEffortMeter(effort: effort, height: 11),
                const SizedBox(width: 6),
              ],
              Flexible(
                child: Text(
                  label,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                    fontSize: 12,
                    fontWeight: FontWeight.w500,
                    color: context.deniaMuted,
                  ),
                ),
              ),
              const SizedBox(width: 2),
              Icon(
                Icons.expand_more_rounded,
                size: 14,
                color: context.deniaTertiary,
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _OptimizeKey extends StatelessWidget {
  const _OptimizeKey({
    required this.optimizing,
    required this.optimized,
    required this.fill,
    required this.onTap,
  });

  final bool optimizing;
  final bool optimized;
  final Color fill;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final enabled = onTap != null;
    final label = optimizing
        ? '取消优化'
        : optimized
        ? '撤销优化'
        : '优化提示词';
    return Tooltip(
      message: label,
      child: SizedBox(
        width: 44,
        height: 44,
        child: Center(
          child: Material(
            color: fill,
            shape: const CircleBorder(),
            clipBehavior: Clip.antiAlias,
            child: InkWell(
              onTap: enabled ? onTap : null,
              customBorder: const CircleBorder(),
              child: Container(
                width: 34,
                height: 34,
                decoration: ShapeDecoration(
                  shape: CircleBorder(
                    side: BorderSide(
                      color: context.deniaBorderSubtle,
                      width: 0.6,
                    ),
                  ),
                ),
                child: Center(
                  child: optimizing
                      ? SizedBox(
                          key: const ValueKey('optimize-busy'),
                          width: 14,
                          height: 14,
                          child: CircularProgressIndicator(
                            strokeWidth: 1.8,
                            color: context.deniaText,
                          ),
                        )
                      : Icon(
                          optimized
                              ? Icons.undo_rounded
                              : Icons.auto_awesome_outlined,
                          key: ValueKey(
                            optimized ? 'optimize-undo' : 'optimize',
                          ),
                          size: 16,
                          color: enabled
                              ? context.deniaText
                              : context.deniaTertiary,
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

class _PrimaryKey extends StatelessWidget {
  const _PrimaryKey({
    required this.busy,
    required this.enabled,
    required this.tooltip,
    required this.icon,
    required this.onPressed,
  });

  final bool busy;
  final bool enabled;
  final String tooltip;
  final IconData icon;
  final Future<void> Function() onPressed;

  @override
  Widget build(BuildContext context) {
    final fg = context.scheme.onPrimary;
    return Tooltip(
      message: tooltip,
      child: SizedBox(
        width: 46,
        height: 46,
        child: FilledButton(
          onPressed: enabled ? () => onPressed() : null,
          style: FilledButton.styleFrom(
            backgroundColor: context.scheme.primary,
            foregroundColor: fg,
            disabledBackgroundColor: context.deniaText.withValues(alpha: 0.09),
            disabledForegroundColor: context.deniaText.withValues(alpha: 0.28),
            minimumSize: const Size(46, 46),
            padding: EdgeInsets.zero,
            shape: const CircleBorder(),
          ),
          child: AnimatedSwitcher(
            duration: const Duration(milliseconds: 150),
            transitionBuilder: (child, animation) => ScaleTransition(
              scale: animation,
              child: FadeTransition(opacity: animation, child: child),
            ),
            child: busy
                ? SizedBox(
                    key: const ValueKey('busy'),
                    width: 15,
                    height: 15,
                    child: CircularProgressIndicator(strokeWidth: 2, color: fg),
                  )
                : Icon(icon, key: ValueKey(icon), size: 20),
          ),
        ),
      ),
    );
  }
}
