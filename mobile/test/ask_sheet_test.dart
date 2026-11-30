import 'package:denia_mobile/models/ask.dart';
import 'package:denia_mobile/theme.dart';
import 'package:denia_mobile/ui/widgets/ask_entry.dart';
import 'package:denia_mobile/ui/widgets/ask_sheet.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

const _questions = [
  AskQuestion(
    id: 'scope',
    text: '选择范围？',
    options: [AskOption('部分'), AskOption('全部', recommended: true)],
  ),
  AskQuestion(
    id: 'checks',
    text: '要执行哪些检查？',
    multiSelect: true,
    options: [AskOption('测试'), AskOption('构建')],
  ),
  AskQuestion(id: 'notes', text: '还有什么补充？'),
];

AskRequest _request({bool expired = false}) => AskRequest(
  id: 'ask',
  callId: 'tool',
  questions: _questions,
  deadline: DateTime.now().add(Duration(minutes: expired ? -1 : 5)),
);

Widget _screen(
  AskRequest request,
  AskDraft draft,
  ValueNotifier<bool> pending,
  Future<String?> Function(List<AskAnswer>, bool) settle,
) => MaterialApp(
  theme: DeniaTheme.dark(),
  home: Scaffold(
    body: Align(
      alignment: Alignment.bottomCenter,
      child: Builder(
        builder: (context) => AskEntry(
          request: request,
          pendingCount: 1,
          onTap: () => showModalBottomSheet<void>(
            context: context,
            isScrollControlled: true,
            useSafeArea: true,
            builder: (context) => ValueListenableBuilder(
              valueListenable: pending,
              builder: (context, value, _) => AskAnswerSheet(
                request: request,
                draft: draft,
                pending: value,
                busy: false,
                onSettle: settle,
              ),
            ),
          ),
        ),
      ),
    ),
  ),
);

void main() {
  testWidgets(
    'touch flow keeps drafts across closing and retry; confirms only on submit',
    (tester) async {
      final pending = ValueNotifier(true);
      addTearDown(pending.dispose);
      final posts = <List<AskAnswer>>[];
      await tester.pumpWidget(
        _screen(_request(), AskDraft(), pending, (answers, cancel) async {
          expect(cancel, isFalse);
          posts.add(answers);
          if (posts.length == 1) return 'network error';
          pending.value = false;
          return null;
        }),
      );
      Future<void> tap(String label) async {
        final finder = find.text(label).last;
        await tester.ensureVisible(finder);
        await tester.tap(finder);
        await tester.pumpAndSettle();
      }

      expect(find.byType(AskAnswerSheet), findsNothing);
      await tap('有问题待回答');
      expect(find.text('推荐'), findsOneWidget);
      await tap('全部');
      expect(find.text('选择范围？'), findsNWidgets(2));
      await tap('下一题');
      await tap('测试');
      await tap('构建');
      await tap('自己填写');
      await tester.enterText(find.byType(TextField), '  在真机上测试  ');
      await tester.pumpAndSettle();
      expect(posts, isEmpty);
      await tester.tap(find.byTooltip('收起提问'));
      await tester.pumpAndSettle();
      expect(find.byType(AskAnswerSheet), findsNothing);
      await tap('有问题待回答');
      expect(find.text('要执行哪些检查？'), findsOneWidget);
      expect(find.text('  在真机上测试  '), findsOneWidget);
      await tap('下一题');
      expect(find.byType(TextField), findsOneWidget);
      await tap('跳过');
      await tap('提交回答');
      expect(find.textContaining('草稿已保留'), findsOneWidget);
      expect(posts.single.map((answer) => answer.toJson()), [
        {
          'id': 'scope',
          'selected': ['全部'],
        },
        {
          'id': 'checks',
          'selected': ['测试', '构建'],
          'custom': '在真机上测试',
        },
        {'id': 'notes', 'selected': [], 'skipped': true},
      ]);
      await tap('提交回答');
      expect(posts, hasLength(2));
      expect(
        posts[1].map((answer) => answer.toJson()),
        posts[0].map((answer) => answer.toJson()),
      );
      expect(find.byType(AskAnswerSheet), findsNothing);
    },
  );

  testWidgets(
    'keyboard insets leave the action reachable; closing and cancelling are distinct',
    (tester) async {
      tester.view.physicalSize = const Size(360, 640);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      addTearDown(tester.view.resetViewInsets);
      final pending = ValueNotifier(true);
      addTearDown(pending.dispose);
      bool? cancelled;
      await tester.pumpWidget(
        _screen(_request(), AskDraft(), pending, (_, cancel) async {
          cancelled = cancel;
          pending.value = false;
          return null;
        }),
      );
      await tester.tap(find.text('有问题待回答'));
      await tester.pumpAndSettle();
      await tester.ensureVisible(find.text('自己填写'));
      await tester.tap(find.text('自己填写'));
      await tester.pumpAndSettle();
      tester.view.viewInsets = const FakeViewPadding(bottom: 300);
      await tester.pumpAndSettle();
      expect(tester.getBottomLeft(find.text('下一题')).dy, lessThan(340));
      expect(tester.takeException(), isNull);
      tester.view.resetViewInsets();
      await tester.pumpAndSettle();
      await tester.tap(find.text('放弃'));
      await tester.pumpAndSettle();
      expect(cancelled, isNull);
      await tester.tap(find.text('继续作答'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('放弃'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('确认放弃'));
      await tester.pumpAndSettle();
      expect(cancelled, isTrue);
      expect(find.byType(AskAnswerSheet), findsNothing);
    },
  );

  testWidgets(
    'timeout disables answering; an external resolution closes the sheet',
    (tester) async {
      final pending = ValueNotifier(true);
      addTearDown(pending.dispose);
      await tester.pumpWidget(
        _screen(_request(expired: true), AskDraft(), pending, (_, _) async {
          fail('an expired layer should not submit answers');
        }),
      );
      await tester.tap(find.text('有问题待回答'));
      await tester.pumpAndSettle();
      expect(find.text('已超时'), findsOneWidget);
      expect(
        tester.widget<FilledButton>(find.byType(FilledButton)).onPressed,
        isNull,
      );
      pending.value = false;
      await tester.pumpAndSettle();
      expect(find.byType(AskAnswerSheet), findsNothing);
    },
  );
}
