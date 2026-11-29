import 'package:denia_mobile/models/transcript.dart';
import 'package:denia_mobile/theme.dart';
import 'package:denia_mobile/ui/widgets/transcript_items.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

AssistantItem _answer({bool streaming = false, List<AssistantBlock>? blocks}) {
  final item = AssistantItem(
    seq: 1,
    turn: 1,
    step: 1,
    streaming: streaming,
  );
  item.blocks = blocks ??
      [AssistantBlock(kind: AssistantBlockKind.text, text: '最终答复')];
  return item;
}

Widget _host(Widget child) => MaterialApp(
  theme: DeniaTheme.dark(),
  home: Scaffold(body: SingleChildScrollView(child: child)),
);

int _copyKeys(WidgetTester tester) => find.text('复制').evaluate().length;

void main() {
  group('copy key placement', () {
    testWidgets('a finished answer shown as the turn tail carries the key', (
      tester,
    ) async {
      await tester.pumpWidget(
        _host(AssistantMessageView(item: _answer(), showActions: true)),
      );
      await tester.pump();
      expect(_copyKeys(tester), 1);
    });

    testWidgets('an intermediate step carries no key', (tester) async {
      // This is the regression the phone showed: every assistant message had a
      // copy button, so a long turn sprouted one per step.
      await tester.pumpWidget(
        _host(AssistantMessageView(item: _answer())),
      );
      await tester.pump();
      expect(_copyKeys(tester), 0);
    });

    testWidgets('a still-streaming answer carries no key', (tester) async {
      await tester.pumpWidget(
        _host(
          AssistantMessageView(
            item: _answer(streaming: true),
            showActions: true,
          ),
        ),
      );
      await tester.pump();
      expect(_copyKeys(tester), 0);
    });

    testWidgets('the default is no key, so a missed call site stays quiet', (
      tester,
    ) async {
      await tester.pumpWidget(
        _host(AssistantMessageView(item: _answer())),
      );
      await tester.pump();
      expect(_copyKeys(tester), 0);
    });
  });

  group('thinking block', () {
    testWidgets('reasoning renders above the answer without its own copy key', (
      tester,
    ) async {
      final item = _answer(
        blocks: [
          AssistantBlock(
            kind: AssistantBlockKind.reasoning,
            text: '推理',
            startedAt: 0,
            endedAt: 2000,
          ),
          AssistantBlock(kind: AssistantBlockKind.text, text: '最终答复'),
        ],
      );
      await tester.pumpWidget(
        _host(AssistantMessageView(item: item, showActions: true)),
      );
      await tester.pump();
      // One key, on the answer — the reasoning block never grows one.
      expect(_copyKeys(tester), 1);
      expect(find.text('最终答复'), findsOneWidget);
    });
  });
}
