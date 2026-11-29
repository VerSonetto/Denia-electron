import 'package:denia_mobile/models/transcript.dart';
import 'package:denia_mobile/theme.dart';
import 'package:denia_mobile/ui/widgets/stream_blocks.dart';
import 'package:denia_mobile/ui/widgets/transcript_items.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

Widget _host(Widget child) {
  return MaterialApp(
    theme: DeniaTheme.dark(),
    home: Scaffold(body: SingleChildScrollView(child: child)),
  );
}

/// Longer than one paragraph threshold, so the pump has somewhere to advance to.
String _paragraphs(int count) {
  return List<String>.generate(
    count,
    (index) => '第 $index 段${'正文' * 80}',
  ).join('\n\n');
}

void main() {
  group('streaming markdown', () {
    testWidgets('reveals the body in steps instead of all at once', (
      tester,
    ) async {
      final text = _paragraphs(4);
      await tester.pumpWidget(
        _host(StreamingMarkdown(text: text, streaming: true)),
      );
      // Nothing past the pump's first step may be painted yet.
      await tester.pump();

      final firstPaint = _visibleText(tester);
      expect(firstPaint.length, lessThan(text.length));

      // Let the pump run: it must eventually catch up with the whole source.
      for (var step = 0; step < 40; step += 1) {
        await tester.pump(const Duration(milliseconds: 120));
      }
      final settled = _visibleText(tester);
      expect(settled.length, greaterThan(firstPaint.length));
    });

    testWidgets('a settled block paints its whole body immediately', (
      tester,
    ) async {
      final text = _paragraphs(3);
      await tester.pumpWidget(
        _host(StreamingMarkdown(text: text, streaming: false)),
      );
      await tester.pump();
      expect(_visibleText(tester), contains('第 2 段'));
    });
  });

  group('streaming thinking', () {
    testWidgets('shows the newest thought line while it streams', (
      tester,
    ) async {
      await tester.pumpWidget(
        _host(
          const StreamingThinking(
            text: '先看目录结构\n再读入口文件\n正在核对配置',
            streaming: true,
          ),
        ),
      );
      await tester.pump(const Duration(milliseconds: 120));
      expect(find.text('正在思考'), findsOneWidget);
    });

    testWidgets('reports the measured duration once it settles', (
      tester,
    ) async {
      await tester.pumpWidget(
        _host(
          const StreamingThinking(
            text: '想完了',
            streaming: false,
            durationMs: 4200,
          ),
        ),
      );
      await tester.pump();
      // Settled and untouched: the block folds back to its summary line.
      expect(find.text('持续了 5 秒'), findsOneWidget);
    });

    testWidgets('expands the reasoning body on tap after settling', (
      tester,
    ) async {
      await tester.pumpWidget(
        _host(
          const StreamingThinking(
            text: '完整推理正文',
            streaming: false,
            durationMs: 1000,
          ),
        ),
      );
      await tester.pump();
      expect(find.text('完整推理正文'), findsNothing);

      await tester.tap(find.text('持续了 1 秒'));
      await tester.pumpAndSettle();
      expect(find.text('完整推理正文'), findsOneWidget);
    });
  });

  group('assistant message', () {
    testWidgets('renders reasoning above the answer and settles both', (
      tester,
    ) async {
      final item = AssistantItem(seq: 1, turn: 1, step: 1, streaming: false)
        ..blocks = [
          AssistantBlock(
            kind: AssistantBlockKind.reasoning,
            text: '推理过程',
            startedAt: 1000,
            endedAt: 3000,
          ),
          AssistantBlock(kind: AssistantBlockKind.text, text: '最终答复正文'),
        ];
      await tester.pumpWidget(_host(AssistantMessageView(item: item)));
      await tester.pump();

      expect(find.text('最终答复正文'), findsOneWidget);
      expect(find.text('持续了 2 秒'), findsOneWidget);
      expect(find.text('推理过程'), findsNothing, reason: '默认收在摘要行后面');
    });
  });
}

/// Concatenated text currently painted inside the streaming markdown subtree.
///
/// Markdown paragraphs render as `Text.rich`, whose `data` is null and whose
/// content lives in the span tree — reading `Text.data` alone would report an
/// empty page and make these assertions pass vacuously.
String _visibleText(WidgetTester tester) {
  final buffer = StringBuffer();
  for (final element in find.byType(RichText).evaluate()) {
    final text = (element.widget as RichText).text.toPlainText();
    if (text.isNotEmpty) buffer.write(text);
  }
  for (final element in find.byType(Text).evaluate()) {
    final data = (element.widget as Text).data;
    if (data != null && data.isNotEmpty) buffer.write(data);
  }
  return buffer.toString();
}
