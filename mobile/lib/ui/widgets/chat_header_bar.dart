import 'package:material_ui/material_ui.dart';

import '../../theme.dart';
import 'denia_logo.dart';

/// Quiet monochrome top bar for a conversation session:
/// [←] [Session Title + Live Status / Permission Capsule] [+ New / Model]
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
                Row(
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
                    if (permissionLabel != null && onPermissionTap != null) ...[
                      const SizedBox(width: 6),
                      Material(
                        color: context.deniaHoverFill,
                        shape: const StadiumBorder(),
                        clipBehavior: Clip.antiAlias,
                        child: InkWell(
                          onTap: onPermissionTap,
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
                                Icon(
                                  Icons.shield_outlined,
                                  size: 10.5,
                                  color: context.deniaMuted,
                                ),
                                const SizedBox(width: 3),
                                Text(
                                  permissionLabel!,
                                  style: TextStyle(
                                    fontSize: 10.5,
                                    fontWeight: FontWeight.w500,
                                    height: 1.1,
                                    color: context.deniaMuted,
                                  ),
                                ),
                              ],
                            ),
                          ),
                        ),
                      ),
                    ],
                  ],
                ),
              ],
            ),
          ),
          const SizedBox(width: 8),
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
            )
          else
            _HeaderCircleKey(
              tooltip: '切换模型',
              onTap: onModelTap,
              child: const Icon(Icons.tune_rounded, size: 18),
            ),
        ],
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
        width: 36,
        height: 36,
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
