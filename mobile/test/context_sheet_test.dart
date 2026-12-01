import 'package:denia_mobile/models/context_usage.dart';
import 'package:denia_mobile/theme.dart';
import 'package:denia_mobile/ui/widgets/context_ring.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

ContextUsage _usage(int used, int window) => ContextUsage(
  usedTokens: used,
  windowTokens: window,
  parts: const [
    ContextPart(
      key: ContextPartKey.messages,
      label: '对话消息',
      chars: 400,
      tokens: 10000,
    ),
    ContextPart(
      key: ContextPartKey.systemPrompt,
      label: '系统提示词',
      chars: 200,
      tokens: 380,
    ),
  ],
);

Future<void> _openSheet(WidgetTester tester, ContextUsage usage) async {
  await tester.pumpWidget(
    MaterialApp(
      theme: DeniaTheme.dark(),
      home: Scaffold(
        body: Builder(
          builder: (context) => Center(
            child: TextButton(
              onPressed: () => showContextSheet(
                context,
                usage: usage,
                canCompact: false,
                onCompact: () async => null,
              ),
              child: const Text('open'),
            ),
          ),
        ),
      ),
    ),
  );
  await tester.tap(find.text('open'));
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('a million-token window reads as 1M, not 10.0M', (tester) async {
    await _openSheet(tester, _usage(10380, 1000000));

    expect(find.text('~10.4k / 1M'), findsOneWidget);
    expect(find.textContaining('10.0M'), findsNothing);
    expect(find.textContaining('104k'), findsNothing);
  });

  testWidgets('part rows keep their own scale', (tester) async {
    await _openSheet(tester, _usage(10380, 1000000));

    expect(find.text('10k'), findsOneWidget);
    expect(find.text('380'), findsOneWidget);
  });

  testWidgets('a sub-100k reading is not inflated', (tester) async {
    await _openSheet(tester, _usage(3200, 32000));

    expect(find.text('~3.2k / 32k'), findsOneWidget);
    expect(find.textContaining('32.0k'), findsNothing);
  });
}
