import 'package:denia_mobile/theme.dart';
import 'package:denia_mobile/ui/widgets/chat_header_bar.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

const _model = 'Claude Sonnet 4.5';
const _permission = '自动编辑';

Widget _bar({
  required VoidCallback onModelTap,
  String status = 'feature/composer · 已连接',
  bool hasContent = true,
  String? reasoningEffort = 'high',
  String? permissionLabel = _permission,
  VoidCallback? onPermissionTap,
}) {
  return MaterialApp(
    theme: DeniaTheme.dark(),
    home: Scaffold(
      body: ChatHeaderBar(
        title: '重构移动端输入区',
        status: status,
        running: false,
        connected: true,
        hasContent: hasContent,
        creating: false,
        modelLabel: _model,
        reasoningEffort: reasoningEffort,
        permissionLabel: permissionLabel,
        onPermissionTap: onPermissionTap ?? () {},
        onBack: () {},
        onNewSession: () {},
        onModelTap: onModelTap,
      ),
    ),
  );
}

Widget _atPhone(Widget child, {double scale = 1}) {
  return MediaQuery(
    data: MediaQueryData(
      size: const Size(360, 780),
      textScaler: TextScaler.linear(scale),
    ),
    child: child,
  );
}

void main() {
  testWidgets('the model selector lives in the header and opens the picker', (
    tester,
  ) async {
    var picks = 0;
    await tester.pumpWidget(_bar(onModelTap: () => picks += 1));
    await tester.pumpAndSettle();

    expect(find.text(_model), findsOneWidget);
    // Effort rides beside the label so the header reads model + effort at once.
    expect(find.byType(DeniaEffortMeter), findsOneWidget);

    await tester.tap(find.text(_model));
    await tester.pumpAndSettle();
    expect(picks, 1);
  });

  testWidgets('the model capsule stays reachable in an empty session', (
    tester,
  ) async {
    // Empty sessions have no corner key; the capsule must still be the entry.
    var picks = 0;
    await tester.pumpWidget(
      _bar(onModelTap: () => picks += 1, hasContent: false),
    );
    await tester.pumpAndSettle();

    expect(find.text(_model), findsOneWidget);
    await tester.tap(find.text(_model));
    await tester.pumpAndSettle();
    expect(picks, 1);
  });

  testWidgets('the model capsule falls back to a glyph without effort', (
    tester,
  ) async {
    await tester.pumpWidget(_bar(onModelTap: () {}, reasoningEffort: null));
    await tester.pumpAndSettle();

    expect(find.byType(DeniaEffortMeter), findsNothing);
    expect(find.byIcon(Icons.tune_rounded), findsOneWidget);
  });

  testWidgets('the status line fits a phone at large text scales', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(360, 780);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    for (final scale in [1.0, 1.3, 2.0]) {
      await tester.pumpWidget(_atPhone(_bar(onModelTap: () {}), scale: scale));
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull, reason: 'scale $scale');
      expect(find.text(_model), findsOneWidget);
      expect(find.text(_permission), findsOneWidget);
    }
  });
}
