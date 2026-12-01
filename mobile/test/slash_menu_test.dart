import 'package:denia_mobile/models/slash.dart';
import 'package:denia_mobile/theme.dart';
import 'package:denia_mobile/ui/widgets/slash_menu.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

void main() {
  const entries = [
    ...SlashEntry.builtins,
    SlashEntry('browser-guide', '浏览器控制与调试手册', kind: SlashKind.skill),
    SlashEntry('deploy-prod', '生产发布工作流', kind: SlashKind.skill, userOnly: true),
  ];

  testWidgets(
    'slash menu matches composer monochrome glass tokens and groups',
    (tester) async {
      SlashEntry? picked;
      await tester.pumpWidget(
        MaterialApp(
          theme: DeniaTheme.dark(),
          home: Scaffold(
            body: Align(
              alignment: Alignment.bottomCenter,
              child: SlashCommandMenu(
                entries: entries,
                query: '',
                onSelect: (entry) => picked = entry,
              ),
            ),
          ),
        ),
      );

      expect(find.text('命令'), findsOneWidget);
      expect(find.text('技能'), findsOneWidget);
      expect(find.text('/plan'), findsOneWidget);
      expect(find.text('/compact'), findsOneWidget);
      expect(find.text('立即执行'), findsOneWidget);

      final outerPadding = tester.widget<Padding>(
        find
            .descendant(
              of: find.byType(SlashCommandMenu),
              matching: find.byType(Padding),
            )
            .first,
      );
      expect(outerPadding.padding, const EdgeInsets.fromLTRB(10, 0, 10, 6));

      final surface = tester
          .widgetList<DecoratedBox>(
            find.descendant(
              of: find.byType(SlashCommandMenu),
              matching: find.byType(DecoratedBox),
            ),
          )
          .firstWhere((box) {
            final dec = box.decoration;
            return dec is BoxDecoration &&
                dec.borderRadius ==
                    const BorderRadius.all(Radius.circular(22)) &&
                dec.color != null;
          });
      final decoration = surface.decoration as BoxDecoration;
      expect(decoration.color, DeniaTheme.darkInput.withValues(alpha: 0.86));
      expect((decoration.border! as Border).top.width, 0.8);

      await tester.scrollUntilVisible(
        find.text('/deploy-prod'),
        80,
        scrollable: find.byType(Scrollable),
      );
      expect(find.text('仅用户'), findsOneWidget);

      await tester.tap(find.text('/deploy-prod'));
      await tester.pump();
      expect(picked?.name, 'deploy-prod');
    },
  );

  testWidgets('slash menu renders a quiet empty state on unmatched query', (
    tester,
  ) async {
    await tester.pumpWidget(
      MaterialApp(
        theme: DeniaTheme.light(),
        home: Scaffold(
          body: Align(
            alignment: Alignment.bottomCenter,
            child: SlashCommandMenu(
              entries: const [],
              query: 'unknown',
              onSelect: (_) {},
            ),
          ),
        ),
      ),
    );

    expect(find.text('没有匹配「/unknown」的命令或技能'), findsOneWidget);
  });
}
