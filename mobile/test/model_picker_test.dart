import 'package:denia_mobile/models/session.dart';
import 'package:denia_mobile/theme.dart';
import 'package:denia_mobile/ui/widgets/model_picker.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

const _current = ModelOption(
  id: 'gpt-6.2-sol',
  name: 'gpt-6.2-sol',
  contextWindow: 1050000,
  efforts: ['off', 'low', 'medium', 'high', 'xhigh', 'max'],
  defaultEffort: 'off',
);
const _plain = ModelOption(
  id: 'devin/swe-2-flash',
  name: 'devin/swe-2-flash (devin)',
  contextWindow: 200000,
);
const _catalog = ModelCatalog(
  groups: [
    ModelGroup(id: 'aicat', name: 'aicat', models: [_current]),
    ModelGroup(id: 'magpie', name: 'magpie', models: [_plain]),
  ],
);

Widget _host(
  void Function(ModelChoice? result) onResult, {
  ModelCatalog? catalog = _catalog,
  ModelCatalogLoader? loader,
  ModelChoice? current = const ModelChoice(
    provider: 'aicat',
    model: 'gpt-6.2-sol',
    reasoningEffort: 'medium',
  ),
}) {
  return MaterialApp(
    theme: DeniaTheme.light(),
    home: Builder(
      builder: (context) => Scaffold(
        body: Center(
          child: FilledButton(
            onPressed: () async {
              onResult(
                await showModelPicker(
                  context: context,
                  catalog: catalog,
                  current: current,
                  loader: loader,
                ),
              );
            },
            child: const Text('open'),
          ),
        ),
      ),
    ),
  );
}

void main() {
  testWidgets('picks a thinking effort without a default-model row', (
    tester,
  ) async {
    await tester.binding.setSurfaceSize(const Size(412, 915));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    ModelChoice? result;
    await tester.pumpWidget(_host((value) => result = value));
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();

    expect(find.text('桌面端默认'), findsNothing);
    expect(find.text('gpt-6.2-sol'), findsOneWidget);
    expect(find.text('中'), findsOneWidget);

    await tester.tap(find.text('高'));
    await tester.pumpAndSettle();

    expect(result?.provider, 'aicat');
    expect(result?.model, 'gpt-6.2-sol');
    expect(result?.reasoningEffort, 'high');
  });

  testWidgets('a model without efforts commits immediately', (tester) async {
    await tester.binding.setSurfaceSize(const Size(412, 915));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    ModelChoice? result;
    await tester.pumpWidget(_host((value) => result = value));
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();

    await tester.scrollUntilVisible(
      find.text('devin/swe-2-flash (devin)'),
      160,
      scrollable: find.byType(Scrollable).last,
    );
    await tester.tap(find.text('devin/swe-2-flash (devin)'));
    await tester.pumpAndSettle();

    expect(result?.provider, 'magpie');
    expect(result?.model, 'devin/swe-2-flash');
    expect(result?.reasoningEffort, isNull);
  });

  testWidgets('promotes a current provider that is not first', (tester) async {
    await tester.binding.setSurfaceSize(const Size(412, 915));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    await tester.pumpWidget(
      _host(
        (_) {},
        current: const ModelChoice(
          provider: 'magpie',
          model: 'devin/swe-2-flash',
        ),
      ),
    );
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();

    expect(tester.takeException(), isNull);
    expect(find.text('devin/swe-2-flash (devin)'), findsOneWidget);
    expect(find.text('gpt-6.2-sol'), findsOneWidget);
  });

  testWidgets('shows a retryable error instead of a blank sheet', (
    tester,
  ) async {
    await tester.binding.setSurfaceSize(const Size(412, 915));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    var attempts = 0;
    Future<({ModelCatalog? catalog, String? error})> load({
      bool force = false,
    }) async {
      attempts += 1;
      if (attempts == 1) {
        return (catalog: null, error: '网络暂时不可用');
      }
      return (catalog: _catalog, error: null);
    }

    await tester.pumpWidget(_host((_) {}, catalog: null, loader: load));
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();

    expect(find.text('模型目录加载失败'), findsOneWidget);
    expect(find.text('网络暂时不可用'), findsOneWidget);

    await tester.tap(find.text('重试'));
    await tester.pumpAndSettle();

    expect(find.text('gpt-6.2-sol'), findsOneWidget);
    expect(attempts, 2);
  });
}
