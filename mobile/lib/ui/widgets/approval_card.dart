import 'package:material_ui/material_ui.dart';

import '../../models/transcript.dart';
import '../../theme.dart';
import 'input_surface.dart';

class ApprovalCard extends StatelessWidget {
  const ApprovalCard({
    super.key,
    required this.approval,
    required this.busy,
    required this.onDecide,
  });

  final PendingApproval approval;
  final bool busy;
  final Future<void> Function(String decision) onDecide;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(12, 0, 12, 4),
      child: InputSurface(
        radius: 22,
        borderColor: context.deniaWarning.withValues(alpha: 0.35),
        padding: const EdgeInsets.fromLTRB(15, 13, 15, 13),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Icon(
                  Icons.shield_outlined,
                  size: 17,
                  color: context.deniaWarning,
                ),
                const SizedBox(width: 8),
                const Expanded(
                  child: Text(
                    '需要你的许可',
                    style: TextStyle(
                      fontSize: 14.5,
                      fontWeight: FontWeight.w600,
                      letterSpacing: -0.2,
                    ),
                  ),
                ),
                Container(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 9,
                    vertical: 3.5,
                  ),
                  decoration: ShapeDecoration(
                    color: context.deniaHoverFill,
                    shape: StadiumBorder(
                      side: BorderSide(
                        color: context.deniaBorderSubtle,
                        width: 0.8,
                      ),
                    ),
                  ),
                  child: Text(
                    approval.tool,
                    style: monoStyle(
                      context,
                      size: 11,
                      weight: FontWeight.w500,
                      color: context.deniaText,
                    ),
                  ),
                ),
              ],
            ),
            if (approval.reason != null &&
                approval.reason!.trim().isNotEmpty) ...[
              const SizedBox(height: 8),
              Text(
                approval.reason!,
                style: TextStyle(
                  fontSize: 13,
                  height: 1.5,
                  color: context.deniaMuted,
                ),
              ),
            ],
            if (approval.argsPreview.trim().isNotEmpty) ...[
              const SizedBox(height: 10),
              Container(
                width: double.infinity,
                padding: const EdgeInsets.all(10),
                decoration: BoxDecoration(
                  color: context.deniaCodeBg,
                  borderRadius: BorderRadius.circular(12),
                  border: Border.all(
                    color: context.deniaBorderSubtle,
                    width: 0.8,
                  ),
                ),
                child: Text(
                  approval.argsPreview.trim(),
                  maxLines: 6,
                  overflow: TextOverflow.ellipsis,
                  style: monoStyle(context, size: 11.5),
                ),
              ),
            ],
            const SizedBox(height: 12),
            Row(
              children: [
                OutlinedButton(
                  onPressed: busy ? null : () => onDecide('reject'),
                  style: OutlinedButton.styleFrom(
                    minimumSize: const Size(68, 38),
                    foregroundColor: context.deniaDanger,
                    side: BorderSide(
                      color: context.deniaDanger.withValues(alpha: 0.35),
                      width: 0.8,
                    ),
                    padding: const EdgeInsets.symmetric(horizontal: 13),
                  ),
                  child: const Text('拒绝'),
                ),
                const SizedBox(width: 8),
                Expanded(
                  child: OutlinedButton(
                    onPressed: busy ? null : () => onDecide('allow-session'),
                    style: OutlinedButton.styleFrom(
                      minimumSize: const Size(0, 38),
                      padding: const EdgeInsets.symmetric(horizontal: 8),
                    ),
                    child: const Text('本会话允许'),
                  ),
                ),
                const SizedBox(width: 8),
                Expanded(
                  child: FilledButton(
                    onPressed: busy ? null : () => onDecide('allow-once'),
                    style: FilledButton.styleFrom(
                      minimumSize: const Size(0, 38),
                      padding: const EdgeInsets.symmetric(horizontal: 8),
                    ),
                    child: busy
                        ? SizedBox(
                            width: 14,
                            height: 14,
                            child: CircularProgressIndicator(
                              strokeWidth: 2,
                              color: context.scheme.onPrimary,
                            ),
                          )
                        : const Text('允许一次'),
                  ),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}
