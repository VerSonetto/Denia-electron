import 'package:denia_mobile/models/context_usage.dart';
import 'package:denia_mobile/ui/widgets/context_ring.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

void main() {
  testWidgets('an open sheet follows the latest host reading', (tester) async {
    final usage = ValueNotifier<ContextUsage?>(
      const ContextUsage(usedTokens: 1000, windowTokens: 10000),
    );
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Builder(
            builder: (context) => TextButton(
              onPressed: () => showContextSheet(
                context,
                usage: usage.value!,
                canCompact: false,
                onCompact: () async => null,
                updates: usage,
                readUsage: () => usage.value,
              ),
              child: const Text('open'),
            ),
          ),
        ),
      ),
    );
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();
    expect(find.textContaining('10%'), findsOneWidget);
    usage.value = const ContextUsage(usedTokens: 3000, windowTokens: 10000);
    await tester.pumpAndSettle();
    expect(find.textContaining('10%'), findsNothing);
    expect(find.textContaining('30%'), findsOneWidget);
    usage.value = null;
    await tester.pumpAndSettle();
    expect(find.text('暂无上下文占用数据'), findsOneWidget);
    await tester.pumpWidget(const SizedBox.shrink());
    usage.dispose();
  });
}
