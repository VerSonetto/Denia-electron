import 'dart:math' as math;
import 'dart:ui' as ui;

import 'package:material_ui/material_ui.dart';

import '../../models/slash.dart';
import '../../theme.dart';

/// Floating `/` command and skill picker anchored directly above [Composer].
///
/// Shares the composer's monochrome frosted surface, hairline border, and horizontal
/// inset so the menu reads as part of the input dock rather than a foreign sheet.
class SlashCommandMenu extends StatelessWidget {
  const SlashCommandMenu({
    super.key,
    required this.entries,
    required this.query,
    required this.onSelect,
    this.maxHeight = 232,
  });

  static const _radius = BorderRadius.all(Radius.circular(22));
  static final _blur = ui.ImageFilter.blur(
    sigmaX: 10,
    sigmaY: 10,
    tileMode: TileMode.clamp,
  );

  final List<SlashEntry> entries;
  final String query;
  final ValueChanged<SlashEntry> onSelect;
  final double maxHeight;

  /// Approximate vertical space reserved for transcript scroll padding.
  static double dockExtentFor(int matchCount) {
    if (matchCount <= 0) return 60;
    return math.min(238, 28 + matchCount * 54.0);
  }

  @override
  Widget build(BuildContext context) {
    final dark = context.isDark;
    final highContrast = MediaQuery.highContrastOf(context);
    final tint = dark ? DeniaTheme.darkInput : DeniaTheme.lightInput;
    final fill = highContrast
        ? tint
        : tint.withValues(alpha: dark ? 0.86 : 0.90);
    final rim = highContrast
        ? context.deniaText.withValues(alpha: 0.65)
        : (dark ? context.deniaBorder : context.deniaBorderSubtle);
    final shadows = highContrast
        ? null
        : [
            BoxShadow(
              color: dark
                  ? Colors.black.withValues(alpha: 0.36)
                  : const Color(0x160E1016),
              blurRadius: 14,
              offset: const Offset(0, 5),
            ),
            BoxShadow(
              color: dark
                  ? Colors.black.withValues(alpha: 0.18)
                  : const Color(0x0A0E1016),
              blurRadius: 4,
              offset: const Offset(0, 1),
            ),
          ];

    return Padding(
      padding: const EdgeInsets.fromLTRB(10, 0, 10, 6),
      child: Semantics(
        container: true,
        label: '斜杠命令与技能候选',
        child: DecoratedBox(
          decoration: BoxDecoration(borderRadius: _radius, boxShadow: shadows),
          child: ClipRRect(
            borderRadius: _radius,
            child: BackdropFilter(
              enabled: !highContrast,
              filter: _blur,
              child: DecoratedBox(
                decoration: BoxDecoration(
                  color: fill,
                  borderRadius: _radius,
                  border: Border.all(color: rim, width: 0.8),
                ),
                child: entries.isEmpty
                    ? _EmptyState(query: query)
                    : ConstrainedBox(
                        constraints: BoxConstraints(maxHeight: maxHeight),
                        child: _SlashList(entries: entries, onSelect: onSelect),
                      ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _SlashList extends StatelessWidget {
  const _SlashList({required this.entries, required this.onSelect});

  final List<SlashEntry> entries;
  final ValueChanged<SlashEntry> onSelect;

  @override
  Widget build(BuildContext context) {
    final rows = <Widget>[];
    SlashKind? previousKind;
    for (var i = 0; i < entries.length; i += 1) {
      final entry = entries[i];
      if (entry.kind != previousKind) {
        if (previousKind != null) {
          rows.add(
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 3),
              child: Divider(height: 1, color: context.deniaBorderSubtle),
            ),
          );
        }
        rows.add(
          _GroupHeader(title: entry.kind == SlashKind.command ? '命令' : '技能'),
        );
        previousKind = entry.kind;
      }
      rows.add(_SlashTile(entry: entry, onTap: () => onSelect(entry)));
    }

    return ListView(
      shrinkWrap: true,
      padding: const EdgeInsets.all(6),
      keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.manual,
      children: rows,
    );
  }
}

class _GroupHeader extends StatelessWidget {
  const _GroupHeader({required this.title});

  final String title;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(10, 5, 10, 3),
      child: Text(
        title,
        style: TextStyle(
          fontSize: 11,
          fontWeight: FontWeight.w600,
          letterSpacing: 0.4,
          height: 1.2,
          color: context.deniaTertiary,
        ),
      ),
    );
  }
}

class _SlashTile extends StatelessWidget {
  const _SlashTile({required this.entry, required this.onTap});

  final SlashEntry entry;
  final VoidCallback onTap;

  IconData _iconFor(SlashEntry item) {
    if (item.kind == SlashKind.skill) return Icons.auto_awesome_outlined;
    return switch (item.name) {
      'plan' => Icons.architecture_rounded,
      'compact' => Icons.compress_rounded,
      'goal' => Icons.flag_outlined,
      _ => Icons.terminal_rounded,
    };
  }

  @override
  Widget build(BuildContext context) {
    final hasDescription = entry.description.trim().isNotEmpty;
    return Material(
      color: Colors.transparent,
      borderRadius: BorderRadius.circular(14),
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(14),
        splashColor: context.deniaActiveFill,
        highlightColor: context.deniaHoverFill,
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 7.5),
          child: Row(
            children: [
              Container(
                width: 30,
                height: 30,
                decoration: BoxDecoration(
                  color: context.deniaHoverFill,
                  borderRadius: BorderRadius.circular(9),
                  border: Border.all(
                    color: context.deniaBorderSubtle,
                    width: 0.6,
                  ),
                ),
                child: Icon(
                  _iconFor(entry),
                  size: 15.5,
                  color: context.deniaMuted,
                ),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Row(
                      children: [
                        Flexible(
                          child: Text(
                            '/${entry.name}',
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: monoStyle(
                              context,
                              size: 13,
                              weight: FontWeight.w600,
                              color: context.deniaText,
                            ).copyWith(height: 1.25),
                          ),
                        ),
                        if (entry.userOnly) ...[
                          const SizedBox(width: 6),
                          const _SlashBadge(label: '仅用户'),
                        ] else if (entry.isImmediate) ...[
                          const SizedBox(width: 6),
                          const _SlashBadge(label: '立即执行'),
                        ],
                      ],
                    ),
                    if (hasDescription) ...[
                      const SizedBox(height: 2),
                      Text(
                        entry.description.trim(),
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(
                          fontSize: 11.5,
                          height: 1.25,
                          color: context.deniaMuted,
                        ),
                      ),
                    ],
                  ],
                ),
              ),
              const SizedBox(width: 8),
              Icon(
                entry.isImmediate
                    ? Icons.bolt_rounded
                    : Icons.north_west_rounded,
                size: 14,
                color: context.deniaFaint,
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _SlashBadge extends StatelessWidget {
  const _SlashBadge({required this.label});

  final String label;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 1.5),
      decoration: ShapeDecoration(
        color: context.deniaHoverFill,
        shape: StadiumBorder(
          side: BorderSide(color: context.deniaBorderSubtle, width: 0.6),
        ),
      ),
      child: Text(
        label,
        style: TextStyle(
          fontSize: 10,
          fontWeight: FontWeight.w500,
          height: 1.25,
          color: context.deniaTertiary,
        ),
      ),
    );
  }
}

class _EmptyState extends StatelessWidget {
  const _EmptyState({required this.query});

  final String query;

  @override
  Widget build(BuildContext context) {
    final trimmed = query.trim();
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 13),
      child: Row(
        children: [
          Icon(Icons.terminal_rounded, size: 15, color: context.deniaTertiary),
          const SizedBox(width: 9),
          Expanded(
            child: Text(
              trimmed.isEmpty ? '暂无可用命令或技能' : '没有匹配「/$trimmed」的命令或技能',
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(
                fontSize: 12.5,
                height: 1.3,
                color: context.deniaTertiary,
              ),
            ),
          ),
        ],
      ),
    );
  }
}
