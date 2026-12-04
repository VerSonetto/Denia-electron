import 'package:denia_mobile/data/key_value_store.dart';
import 'package:denia_mobile/data/server_repository.dart';
import 'package:denia_mobile/models/knowledge.dart';
import 'package:denia_mobile/state/app_controller.dart';
import 'package:denia_mobile/theme.dart';
import 'package:denia_mobile/ui/widgets/composer.dart';
import 'package:denia_mobile/ui/widgets/knowledge_chips.dart';
import 'package:denia_mobile/ui/widgets/knowledge_picker_sheet.dart';
import 'package:denia_mobile/ui/widgets/project_creator_sheet.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

KnowledgeBase _base(String id, String name) => KnowledgeBase(
  id: id,
  name: name,
  createdAt: 1,
  updatedAt: 1,
  sources: const [],
  documentCount: 4,
  chunkCount: 12,
);

Widget _atPhoneSize(Widget child) {
  return MaterialApp(
    theme: DeniaTheme.dark(),
    builder: (context, app) {
      final media = MediaQuery.of(context);
      return MediaQuery(
        data: media.copyWith(
          textScaler: const TextScaler.linear(2),
          size: const Size(360, 780),
        ),
        child: app ?? const SizedBox.shrink(),
      );
    },
    home: Scaffold(body: child),
  );
}

void main() {
  testWidgets('workspace creator survives a large-font phone surface', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(360, 780);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    final app = AppController(
      repository: ServerRepository(MemoryKeyValueStore()),
    );
    addTearDown(app.dispose);
    await tester.pumpWidget(_atPhoneSize(ProjectCreatorSheet(app: app)));
    await tester.pump();
    expect(tester.takeException(), isNull);
    expect(find.text('新建工作区'), findsOneWidget);
    expect(find.text('选择电脑目录'), findsOneWidget);
  });

  testWidgets('knowledge picker and composer chips fit a large-font phone', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(360, 780);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    final bases = [_base('kb1', '产品文档'), _base('kb2', '接口规范')];
    await tester.pumpWidget(
      _atPhoneSize(
        KnowledgePickerSheet(
          initialBases: bases,
          selectedIds: const {'kb1'},
          reload: () async => bases,
        ),
      ),
    );
    await tester.pump();
    expect(tester.takeException(), isNull);
    expect(find.text('产品文档'), findsOneWidget);
    expect(find.text('接口规范'), findsOneWidget);

    await tester.pumpWidget(
      _atPhoneSize(
        KnowledgeChips(
          bases: bases,
          selectedIds: const {'kb1', 'kb2'},
          onTap: () {},
          onRemove: (_) {},
        ),
      ),
    );
    await tester.pump();
    expect(tester.takeException(), isNull);
    expect(find.text('接口规范'), findsOneWidget);
  });

  testWidgets('composer optimize row fits a large-font phone surface', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(360, 780);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    final controller = TextEditingController(text: '把结果整理一下');
    final focus = FocusNode();
    addTearDown(controller.dispose);
    addTearDown(focus.dispose);
    await tester.pumpWidget(
      _atPhoneSize(
        Composer(
          controller: controller,
          focusNode: focus,
          running: false,
          sending: false,
          cancelling: false,
          connected: true,
          modelLabel: 'a-very-long-model-name-for-layout',
          canOptimize: true,
          onSend: () async {},
          onStop: () async {},
          onAddTap: () {},
          onModelTap: () {},
          onOptimize: () {},
          onUndoOptimize: () {},
        ),
      ),
    );
    await tester.pump(const Duration(milliseconds: 300));
    expect(tester.takeException(), isNull);
    expect(find.byIcon(Icons.auto_awesome_outlined), findsOneWidget);
  });
}
