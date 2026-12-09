import 'package:material_ui/material_ui.dart';

import '../../theme.dart';
import 'denia_logo.dart';

/// Quiet monochrome top bar for a conversation session:
/// [←] [Title + Status / Model Capsule / Permission Capsule] [New]
///
/// The model selector rides on the status line as a capsule, because the model
/// belongs to the session rather than to one message. It reuses the permission
/// capsule's shape, fill, hairline border and type scale, so it reads as one of
/// the session's own switches instead of a transplanted composer control.
///
/// Keeping it here leaves the composer's action row to the draft, the content
/// tool and the submit key, which is the row that was overflowing on a phone.
class ChatHeaderBar extends StatelessWidget {
  const ChatHeaderBar({
    super.key,
    required this.title,
    required this.status,
    required this.running,
    required this.connected,
    required this.hasContent,
    required this.creating,
    required this.modelLabel,
    required this.onBack,
    required this.onNewSession,
    required this.onModelTap,
    this.reasoningEffort,
    this.permissionLabel,
    this.onPermissionTap,
  });

  final String title;
  final String status;
  final bool running;
  final bool connected;
  final bool hasContent;
  final bool creating;
  final String modelLabel;
  final String? reasoningEffort;
  final VoidCallback onBack;
  final VoidCallback onNewSession;
  final VoidCallback onModelTap;
  final String? permissionLabel;
  final VoidCallback? onPermissionTap;

  @override
  Widget build(BuildContext context) {
    final dotColor = connected ? context.deniaSuccess : context.deniaDanger;
    final statusColor = running
        ? context.deniaText
        : connected
        ? context.deniaTertiary
        : context.deniaDanger;

    return Container(
      padding: const EdgeInsets.fromLTRB(12, 6, 12, 8),
      decoration: BoxDecoration(
        color: context.deniaBg.withValues(alpha: 0.92),
        border: hasContent
            ? Border(
                bottom: BorderSide(
                  color: context.deniaBorderSubtle,
                  width: 0.8,
                ),
              )
            : null,
      ),
      child: Row(
        children: [
          _HeaderCircleKey(
            tooltip: '返回会话列表',
            onTap: onBack,
            child: const Icon(Icons.arrow_back_rounded, size: 19),
          ),
          const SizedBox(width: 10),
          Expanded(
            child: Column(
              mainAxisAlignment: MainAxisAlignment.center,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  title,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: const TextStyle(
                    fontSize: 15,
                    fontWeight: FontWeight.w600,
                    letterSpacing: -0.2,
                    height: 1.2,
                  ),
                ),
                const SizedBox(height: 3),
                // Capsule label caps are derived from the measured line width
                // rather than fixed: at 2x text on a 360dp phone the fixed caps
                // overflowed the row, and the capsules must shrink their own
                // labels instead of pushing the header into a second line.
                LayoutBuilder(
                  builder: (context, constraints) {
                    final room = constraints.maxWidth;
                    return Row(
                      children: [
                        if (running)
                          const DeniaInkMark(size: 11.5)
                        else
                          Container(
                            width: 5.5,
                            height: 5.5,
                            decoration: BoxDecoration(
                              color: dotColor,
                              shape: BoxShape.circle,
                            ),
                          ),
                        const SizedBox(width: 6),
                        Flexible(
                          child: Text(
                            status,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(
                              fontSize: 11.5,
                              fontWeight: running
                                  ? FontWeight.w500
                                  : FontWeight.w400,
                              color: statusColor,
                              height: 1.15,
                            ),
                          ),
                        ),
                        const SizedBox(width: 6),
                        _HeaderCapsule(
                          tooltip: '切换模型：$modelLabel',
                          icon: Icons.tune_rounded,
                          effort: reasoningEffort,
                          label: modelLabel,
                          maxLabelWidth: (room * 0.3).clamp(40, 88),
                          trailingChevron: true,
                          onTap: onModelTap,
                        ),
                        if (permissionLabel != null &&
                            onPermissionTap != null) ...[
                          const SizedBox(width: 6),
                          _HeaderCapsule(
                            tooltip: '工具权限：$permissionLabel',
                            icon: Icons.shield_outlined,
                            label: permissionLabel!,
                            maxLabelWidth: (room * 0.22).clamp(38, 64),
                            onTap: onPermissionTap!,
                          ),
                        ],
                      ],
                    );
                  },
                ),
              ],
            ),
          ),
          const SizedBox(width: 8),
          // Empty sessions have nothing to clear, and the model selector now
          // lives on the status line, so the corner key stays reserved for the
          // one action it can still perform.
          if (hasContent)
            _HeaderCircleKey(
              tooltip: '新会话',
              onTap: creating ? null : onNewSession,
              child: creating
                  ? SizedBox(
                      width: 14,
                      height: 14,
                      child: CircularProgressIndicator(
                        strokeWidth: 1.8,
                        color: context.deniaText,
                      ),
                    )
                  : const Icon(Icons.add_rounded, size: 20),
            ),
        ],
      ),
    );
  }
}

/// Status-line capsule for the session's own switches (model, permission).
///
/// Same fill, hairline, glyph size and type scale as the permission capsule it
/// sits beside; only the leading glyph and an optional effort meter differ. The
/// painted pill is short, so the tap area is padded to [_tapHeight] instead of
/// growing the glyph, keeping the header's two-line height unchanged.
class _HeaderCapsule extends StatelessWidget {
  const _HeaderCapsule({
    required this.tooltip,
    required this.icon,
    required this.label,
    required this.onTap,
    this.effort,
    this.maxLabelWidth = 72,
    this.trailingChevron = false,
  });

  static const double _tapHeight = 26;

  final String tooltip;
  final IconData icon;
  final String label;
  final String? effort;
  final double maxLabelWidth;
  final bool trailingChevron;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final hasEffort = effort != null && effort!.isNotEmpty;
    return Tooltip(
      message: tooltip,
      child: SizedBox(
        height: _tapHeight,
        child: Center(
          child: Material(
            color: context.deniaHoverFill,
            shape: const StadiumBorder(),
            clipBehavior: Clip.antiAlias,
            child: InkWell(
              onTap: onTap,
              customBorder: const StadiumBorder(),
              child: Container(
                padding: const EdgeInsets.symmetric(
                  horizontal: 7,
                  vertical: 2.5,
                ),
                decoration: ShapeDecoration(
                  shape: StadiumBorder(
                    side: BorderSide(
                      color: context.deniaBorderSubtle,
                      width: 0.8,
                    ),
                  ),
                ),
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    if (hasEffort)
                      DeniaEffortMeter(effort: effort, height: 10.5)
                    else
                      Icon(icon, size: 10.5, color: context.deniaMuted),
                    const SizedBox(width: 3),
                    ConstrainedBox(
                      constraints: BoxConstraints(maxWidth: maxLabelWidth),
                      child: Text(
                        label,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(
                          fontSize: 10.5,
                          fontWeight: FontWeight.w500,
                          height: 1.1,
                          color: context.deniaMuted,
                        ),
                      ),
                    ),
                    if (trailingChevron) ...[
                      const SizedBox(width: 1),
                      Icon(
                        Icons.expand_more_rounded,
                        size: 11,
                        color: context.deniaTertiary,
                      ),
                    ],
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

class _HeaderCircleKey extends StatelessWidget {
  const _HeaderCircleKey({
    required this.child,
    required this.tooltip,
    required this.onTap,
  });

  final Widget child;
  final String tooltip;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    return Tooltip(
      message: tooltip,
      child: SizedBox(
        width: 44,
        height: 44,
        child: Material(
          color: context.deniaHoverFill,
          shape: const CircleBorder(),
          clipBehavior: Clip.antiAlias,
          child: InkWell(
            onTap: onTap,
            customBorder: const CircleBorder(),
            child: IconTheme(
              data: IconThemeData(color: context.deniaText),
              child: Center(child: child),
            ),
          ),
        ),
      ),
    );
  }
}
