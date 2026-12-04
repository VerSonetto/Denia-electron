import 'package:material_ui/material_ui.dart';

import '../../models/knowledge.dart';
import '../../theme.dart';

/// Selected knowledge bases above the composer. Kept as a single horizontal
/// line so a long list cannot push the transcript off screen.
class KnowledgeChips extends StatelessWidget {
  const KnowledgeChips({
    super.key,
    required this.bases,
    required this.selectedIds,
    required this.onTap,
    required this.onRemove,
  });

  final List<KnowledgeBase> bases;
  final Set<String> selectedIds;
  final VoidCallback onTap;
  final ValueChanged<String> onRemove;

  @override
  Widget build(BuildContext context) {
    final selected = [
      for (final base in bases)
        if (selectedIds.contains(base.id)) base,
    ];
    if (selected.isEmpty) return const SizedBox.shrink();
    final height = MediaQuery.textScalerOf(context).scale(44).clamp(44.0, 58.0);
    return Padding(
      padding: const EdgeInsets.fromLTRB(14, 2, 14, 4),
      child: SizedBox(
        height: height,
        child: ListView.separated(
          scrollDirection: Axis.horizontal,
          itemCount: selected.length,
          separatorBuilder: (_, _) => const SizedBox(width: 6),
          itemBuilder: (context, index) {
            final base = selected[index];
            return Material(
              color: context.deniaHoverFill,
              shape: const StadiumBorder(),
              clipBehavior: Clip.antiAlias,
              child: InkWell(
                onTap: onTap,
                customBorder: const StadiumBorder(),
                child: Container(
                  padding: const EdgeInsets.fromLTRB(10, 0, 2, 0),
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
                        Icons.menu_book_outlined,
                        size: 14,
                        color: context.deniaMuted,
                      ),
                      const SizedBox(width: 6),
                      ConstrainedBox(
                        constraints: const BoxConstraints(maxWidth: 150),
                        child: Text(
                          base.name,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(
                            fontSize: 12,
                            fontWeight: FontWeight.w500,
                          ),
                        ),
                      ),
                      const SizedBox(width: 2),
                      IconButton(
                        tooltip: '移除 ${base.name}',
                        onPressed: () => onRemove(base.id),
                        visualDensity: VisualDensity.compact,
                        constraints: const BoxConstraints.tightFor(
                          width: 34,
                          height: 34,
                        ),
                        padding: EdgeInsets.zero,
                        icon: Icon(
                          Icons.close_rounded,
                          size: 14,
                          color: context.deniaTertiary,
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            );
          },
        ),
      ),
    );
  }
}
