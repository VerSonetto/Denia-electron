import 'dart:async';

import 'package:material_ui/material_ui.dart';

import '../../models/context_usage.dart';
import '../../theme.dart';
import 'composer_glass.dart';
import 'composer_morph.dart';
import 'context_ring.dart';

/// Floating frost composer for one conversation.
///
/// Closed: [add] [draft ......................] [ring] [send]
/// Open:   [draft .......................................]
///         [add] [optimize]                [ring] [send]
///
/// The model selector lives in the session header, not here: it belongs to the
/// session rather than to one message, and keeping it out of the dock leaves
/// the field, the content tools and the submit key as the only things competing
/// for the last row.
///
/// All three dock keys share one visual diameter ([_ComposerKey.visualSize]) and
/// one touch target ([_ComposerKey.hitSize]). The submit key reads as primary
/// because it is the only solid-filled circle, not because it is bigger.
class Composer extends StatefulWidget {
  const Composer({
    super.key,
    required this.controller,
    required this.focusNode,
    required this.running,
    required this.sending,
    required this.cancelling,
    required this.connected,
    required this.onSend,
    required this.onStop,
    required this.onAddTap,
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

  /// Non-text gate for the optimize key: online, idle, model ready.
  ///
  /// Draft-non-emptiness is intentionally excluded here and handled inside the
  /// composer from [controller], so the key reacts to typing on the next frame.
  /// The parent screen does not rebuild on every keystroke, so folding "has
  /// text" into a parent-computed gate makes the key lag until an unrelated
  /// session/app event arrives.
  final bool canOptimize;
  final bool optimizing;
  final bool optimized;

  final Future<void> Function() onSend;
  final Future<void> Function() onStop;
  final VoidCallback onAddTap;
  final ContextUsage? contextUsage;
  final VoidCallback? onContextTap;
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
        contentPadding: const EdgeInsets.fromLTRB(8, 11, 8, 11),
        hintStyle: TextStyle(
          color: MediaQuery.highContrastOf(context)
              ? context.deniaText
              : context.deniaMuted,
        ),
        hintText: !widget.connected
            ? '连接断开，等待重连…'
            : widget.running
            ? '补充要求以引导本轮…'
            : '给 Denia 发消息…',
      ),
    );

    final add = _ComposerKey(
      key: const ValueKey('composer-add'),
      tooltip: '会话设置',
      icon: Icons.add_rounded,
      iconSize: 17,
      onTap: widget.onAddTap,
    );

    final usage = widget.contextUsage;
    final ring = usage == null
        ? const SizedBox.shrink()
        : ContextRing(usage: usage, onTap: widget.onContextTap ?? () {});

    final optimize = _ComposerKey(
      key: const ValueKey('composer-optimize'),
      tooltip: widget.optimizing
          ? '取消优化'
          : widget.optimized
          ? '撤销优化'
          : '优化提示词',
      onTap: widget.optimizing
          ? widget.onCancelOptimize
          : widget.optimized
          ? widget.onUndoOptimize
          : widget.onOptimize,
      icon: widget.optimized ? Icons.undo_rounded : Icons.auto_awesome_outlined,
      iconSize: 15.5,
      busy: widget.optimizing,
      busyKey: const ValueKey('optimize-busy'),
    );

    // The lower row of the expanded state holds the content tools only. Draft
    // presence drives the optimize key from here so typing surfaces it
    // immediately, exactly like the submit key below: the parent does not
    // rebuild on every keystroke.
    final footer = FadeTransition(
      opacity: _fade,
      child: ValueListenableBuilder<bool>(
        valueListenable: _hasDraft,
        builder: (context, hasDraft, _) {
          final visible =
              (widget.canOptimize && hasDraft && widget.onOptimize != null) ||
              widget.optimizing ||
              (widget.optimized && widget.onUndoOptimize != null);
          return Row(
            mainAxisSize: MainAxisSize.min,
            children: [if (visible) optimize],
          );
        },
      ),
    );

    // Cursor moves and edits to an existing draft do not change the action.
    final trailing = ValueListenableBuilder<bool>(
      valueListenable: _hasDraft,
      builder: (context, hasDraft, _) {
        final stop = widget.running && !hasDraft;
        return _ComposerKey(
          key: const ValueKey('composer-primary'),
          tooltip: stop
              ? '停止本轮'
              : widget.running
              ? '发送引导'
              : '发送消息',
          filled: true,
          iconSize: 16,
          enabled:
              widget.connected &&
              !(stop ? widget.cancelling : widget.sending) &&
              (stop || hasDraft),
          busy: stop ? widget.cancelling : widget.sending,
          icon: stop
              ? Icons.stop_rounded
              : widget.running
              ? Icons.bolt_rounded
              : Icons.arrow_upward_rounded,
          onTap: () {
            // Errors surface through the screen's own toasts.
            if (stop) {
              unawaited(widget.onStop());
            } else {
              unawaited(widget.onSend());
            }
          },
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
    final hasRing = ring is! SizedBox;
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [ring, if (hasRing) const SizedBox(width: 2), action],
    );
  }
}

/// One key of the composer row.
///
/// [visualSize] is the painted circle; [hitSize] is the touch target around it.
/// They are deliberately different: the three keys need equal visual weight, but
/// none of them may fall under the 44pt minimum touch target.
class _ComposerKey extends StatelessWidget {
  const _ComposerKey({
    super.key,
    required this.tooltip,
    required this.icon,
    required this.onTap,
    this.iconSize = 16,
    this.filled = false,
    this.enabled = true,
    this.busy = false,
    this.busyKey = const ValueKey('busy'),
  });

  static const double hitSize = 44;
  static const double visualSize = 32;

  final String tooltip;
  final IconData icon;
  final VoidCallback? onTap;
  final double iconSize;
  final bool filled;
  final bool enabled;
  final bool busy;
  final Key busyKey;

  @override
  Widget build(BuildContext context) {
    final active = enabled && onTap != null;
    final quietFill = context.isDark
        ? Colors.white.withValues(alpha: 0.08)
        : Colors.black.withValues(alpha: 0.055);
    final fill = filled
        ? context.scheme.primary
        : active
        ? quietFill
        : context.deniaText.withValues(alpha: 0.04);
    final foreground = filled
        ? (active
              ? context.scheme.onPrimary
              : context.scheme.onPrimary.withValues(alpha: 0.45))
        : active
        ? context.deniaText
        : context.deniaText.withValues(alpha: 0.28);

    return Semantics(
      button: true,
      enabled: active,
      label: tooltip,
      child: SizedBox(
        width: hitSize,
        height: hitSize,
        child: Material(
          color: Colors.transparent,
          shape: const CircleBorder(),
          clipBehavior: Clip.antiAlias,
          child: InkResponse(
            onTap: active ? () => onTap!() : null,
            radius: hitSize / 2,
            containedInkWell: true,
            customBorder: const CircleBorder(),
            child: Center(
              child: AnimatedContainer(
                duration: MediaQuery.disableAnimationsOf(context)
                    ? Duration.zero
                    : const Duration(milliseconds: 150),
                curve: Curves.easeOut,
                width: visualSize,
                height: visualSize,
                decoration: BoxDecoration(
                  color: fill,
                  shape: BoxShape.circle,
                  border: filled
                      ? null
                      : Border.all(
                          color: context.deniaBorderSubtle,
                          width: 0.6,
                        ),
                ),
                child: Center(
                  child: AnimatedSwitcher(
                    duration: const Duration(milliseconds: 150),
                    transitionBuilder: (child, animation) => ScaleTransition(
                      scale: animation,
                      child: FadeTransition(opacity: animation, child: child),
                    ),
                    child: busy
                        ? SizedBox(
                            key: busyKey,
                            width: iconSize - 2,
                            height: iconSize - 2,
                            child: CircularProgressIndicator(
                              strokeWidth: 1.8,
                              color: foreground,
                            ),
                          )
                        : Icon(
                            icon,
                            key: ValueKey(icon),
                            size: iconSize,
                            color: foreground,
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
