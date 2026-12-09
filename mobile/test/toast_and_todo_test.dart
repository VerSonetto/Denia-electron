import 'package:denia_mobile/models/session.dart';
import 'package:denia_mobile/models/transcript.dart';
import 'package:denia_mobile/ui/toast.dart';
import 'package:denia_mobile/ui/widgets/todo_steps.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

/// 顶部 toast 的位置契约。
///
/// 底部浮起来的 SnackBar 会压在输入岛、发送键和"回到底部"按钮上；键盘一弹，
/// 三者挤在一起时最先被盖住的正是输入区。这里断言四件事：
///   1) toast 在屏幕上半部分，且避开状态栏；
///   2) 它不覆盖输入区所在的底部条带；
///   3) 键盘弹出（viewInsets 变大）时位置不变，仍然远离输入区；
///   4) 同一时刻只有一条，新的替换旧的。
void main() {
  Widget host(Widget child, {double bottomInset = 0, double topInset = 24}) {
    return MaterialApp(
      home: MediaQuery(
        data: MediaQueryData(
          size: const Size(400, 800),
          padding: EdgeInsets.only(top: topInset),
          viewPadding: EdgeInsets.only(top: topInset),
          viewInsets: EdgeInsets.only(bottom: bottomInset),
        ),
        child: Scaffold(
          body: Stack(
            children: [
              // 模拟输入岛：贴底 120px。
              Positioned(
                left: 0,
                right: 0,
                bottom: 0,
                height: 120,
                child: Container(
                  key: const ValueKey('composer'),
                  color: const Color(0xFF222222),
                ),
              ),
              child,
            ],
          ),
        ),
      ),
    );
  }

  Future<void> show(WidgetTester tester, String message) async {
    final context = tester.element(find.byType(Scaffold));
    DeniaToast.show(context, message);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 200));
    // toast 自带 2.4s 自动关闭计时器；测试主体结束时必须把它清掉，否则框架
    // 会因"组件树已销毁但仍有挂起计时器"判失败。挂在 tester 上保证在
    // 组件树销毁**之前**执行。
    addTearDown(DeniaToast.dismiss);
  }

  testWidgets('the toast sits in the upper area, below the status bar',
      (tester) async {
    await tester.pumpWidget(host(const SizedBox.shrink()));
    await show(tester, '已保存');
    final toasts = find.text('已保存');
    expect(toasts, findsOneWidget);
    final rect = tester.getRect(toasts);
    expect(rect.top, greaterThan(24), reason: '不得压住状态栏');
    expect(rect.bottom, lessThan(400), reason: '应在屏幕上半部分');
  });

  testWidgets('the toast never overlaps the composer seat', (tester) async {
    await tester.pumpWidget(host(const SizedBox.shrink()));
    await show(tester, '已保存');
    final toast = tester.getRect(find.text('已保存'));
    final composer = tester.getRect(find.byKey(const ValueKey('composer')));
    expect(toast.overlaps(composer), isFalse);
  });

  testWidgets('a keyboard does not move the toast into the composer',
      (tester) async {
    await tester.pumpWidget(host(const SizedBox.shrink()));
    await show(tester, '已保存');
    final before = tester.getRect(find.text('已保存'));

    // 键盘弹出：底部 inset 抬高，输入区被顶起。
    await tester.pumpWidget(host(const SizedBox.shrink(), bottomInset: 320));
    await tester.pump();
    final after = tester.getRect(find.text('已保存'));
    expect(after.top, before.top, reason: '顶部定位不随键盘移动');
    final composer = tester.getRect(find.byKey(const ValueKey('composer')));
    expect(after.overlaps(composer), isFalse);
  });

  testWidgets('a new toast replaces the previous one instead of stacking',
      (tester) async {
    await tester.pumpWidget(host(const SizedBox.shrink()));
    await show(tester, '第一条');
    await show(tester, '第二条');
    expect(find.text('第一条'), findsNothing);
    expect(find.text('第二条'), findsOneWidget);
  });

  testWidgets('dismiss removes the toast', (tester) async {
    await tester.pumpWidget(host(const SizedBox.shrink()));
    await show(tester, '临时提示');
    DeniaToast.dismiss();
    await tester.pump();
    expect(find.text('临时提示'), findsNothing);
  });

  group('TodoStepsCard', () {
    List<TodoStep> steps() => const [
          TodoStep(content: '梳理实现', status: TodoStatus.completed),
          TodoStep(content: '改造渲染', status: TodoStatus.inProgress),
          TodoStep(content: '补测试', status: TodoStatus.pending),
        ];

    testWidgets('it is a vertical step list, not the desktop table',
        (tester) async {
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: TodoStepsCard(todos: steps(), running: true),
          ),
        ),
      );
      await tester.pump();
      // 运行中默认展开：三步文字都在，且不是表格。
      expect(find.text('梳理实现'), findsOneWidget);
      expect(find.text('改造渲染'), findsOneWidget);
      expect(find.text('补测试'), findsOneWidget);
      expect(find.byType(Table), findsNothing);
    });

    testWidgets('the collapsed summary counts progress and names the current step',
        (tester) async {
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: TodoStepsCard(todos: steps(), initiallyExpanded: false),
          ),
        ),
      );
      await tester.pump();
      expect(find.textContaining('1/3 完成'), findsOneWidget);
      expect(find.textContaining('正在做：改造渲染'), findsOneWidget);
      expect(find.text('补测试'), findsNothing);
    });

    testWidgets('tapping the header expands the steps', (tester) async {
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: TodoStepsCard(todos: steps(), initiallyExpanded: false),
          ),
        ),
      );
      await tester.pump();
      await tester.tap(find.textContaining('1/3 完成'));
      await tester.pumpAndSettle();
      expect(find.text('补测试'), findsOneWidget);
    });

    testWidgets('a finished turn folds the steps once it settles',
        (tester) async {
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(body: TodoStepsCard(todos: steps(), running: true)),
        ),
      );
      await tester.pump();
      expect(find.text('补测试'), findsOneWidget);
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(body: TodoStepsCard(todos: steps(), running: false)),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.text('补测试'), findsNothing);
    });
  });

  group('TranscriptFolder todo state', () {
    SessionEnvelope event(int seq, String type, Map<String, Object?> data) {
      return SessionEnvelope(
        seq: seq,
        time: DateTime.now().millisecondsSinceEpoch,
        type: type,
        data: data,
      );
    }

    test('todo_write arguments become a step list', () {
      final parsed = TodoStep.parse(
        '{"todos":[{"content":"A","status":"completed"},'
        '{"content":"B","status":"in_progress"}]}',
      );
      expect(parsed, isNotNull);
      expect(parsed!.length, 2);
      expect(parsed[0].status, TodoStatus.completed);
      expect(parsed[1].status, TodoStatus.inProgress);
    });

    test('malformed arguments do not become a step list', () {
      expect(TodoStep.parse('{"todos":[{"content":"A"'), isNull);
      expect(TodoStep.parse('{"todos":[{"content":"","status":"pending"}]}'), isNull);
      expect(TodoStep.parse('{"todos":[{"content":"A","status":"doing"}]}'), isNull);
      expect(TodoStep.parse('{}'), isNull);
    });

    test('a todo_write tool call renders steps and keeps the previous list', () {
      final folder = TranscriptFolder();
      folder.apply(event(1, 'tool-call', {
        'call_id': 'c1',
        'name': 'todo_write',
        'arguments': '{"todos":[{"content":"A","status":"in_progress"}]}',
      }));
      final first = folder.items.whereType<ToolItem>().single;
      expect(first.rendersTodoSteps, isTrue);
      expect(first.previousTodos, isNull);

      folder.apply(event(2, 'tool-result', {
        'call_id': 'c1',
        'content': '已更新任务列表',
        'is_error': false,
      }));
      folder.apply(event(3, 'tool-call', {
        'call_id': 'c2',
        'name': 'todo_write',
        'arguments': '{"todos":[{"content":"A","status":"completed"}]}',
      }));
      final second = folder.items.whereType<ToolItem>().last;
      expect(second.previousTodos?.single.status, TodoStatus.inProgress);
      expect(second.todos?.single.status, TodoStatus.completed);
    });

    test('a todo-write event overrides the parsed arguments', () {
      final folder = TranscriptFolder();
      folder.apply(event(1, 'tool-call', {
        'call_id': 'c1',
        'name': 'todo_write',
        'arguments': '{"todos":[{"content":"A","status":"pending"}]}',
      }));
      folder.apply(event(2, 'todo-write', {
        'todos': [
          {'content': 'A', 'status': 'completed'},
        ],
      }));
      final tool = folder.items.whereType<ToolItem>().single;
      expect(tool.todos?.single.status, TodoStatus.completed);
    });

    test('other tools keep rendering as ordinary tool rows', () {
      final folder = TranscriptFolder();
      folder.apply(event(1, 'tool-call', {
        'call_id': 'c1',
        'name': 'bash',
        'arguments': '{"command":"ls"}',
      }));
      final tool = folder.items.whereType<ToolItem>().single;
      expect(tool.rendersTodoSteps, isFalse);
    });
  });
}
