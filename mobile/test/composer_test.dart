import 'package:denia_mobile/theme.dart';
import 'package:denia_mobile/ui/widgets/composer.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

Widget _composer({
  required TextEditingController controller,
  required FocusNode focus,
  required bool running,
  required VoidCallback onSend,
  required VoidCallback onStop,
  VoidCallback? onAddTap,
  bool canOptimize = false,
  bool optimizing = false,
  bool optimized = false,
  VoidCallback? onOptimize,
  VoidCallback? onUndoOptimize,
}) {
  return MaterialApp(
    theme: DeniaTheme.dark(),
    home: Scaffold(
      body: Composer(
        controller: controller,
        focusNode: focus,
        running: running,
        sending: false,
        cancelling: false,
        connected: true,
        onSend: () async => onSend(),
        onStop: () async => onStop(),
        onAddTap: onAddTap ?? () {},
        canOptimize: canOptimize,
        optimizing: optimizing,
        optimized: optimized,
        onOptimize: onOptimize,
        onCancelOptimize: onOptimize,
        onUndoOptimize: onUndoOptimize,
      ),
    ),
  );
}

void main() {
  testWidgets('the primary key switches between send, stop and steer', (
    tester,
  ) async {
    final controller = TextEditingController();
    final focus = FocusNode();
    addTearDown(controller.dispose);
    addTearDown(focus.dispose);
    var sends = 0;
    var stops = 0;

    var adds = 0;
    await tester.pumpWidget(
      _composer(
        controller: controller,
        focus: focus,
        running: false,
        onSend: () => sends += 1,
        onStop: () => stops += 1,
        onAddTap: () => adds += 1,
      ),
    );

    // The add key is present before the composer expands.
    expect(find.byIcon(Icons.add_rounded), findsOneWidget);
    await tester.tap(find.byIcon(Icons.add_rounded));
    expect(adds, 1);

    // Empty idle: nothing to send.
    final primaryKey = find.byKey(const ValueKey('composer-primary'));
    InkResponse primaryInk() => tester.widget<InkResponse>(
      find.descendant(of: primaryKey, matching: find.byType(InkResponse)),
    );
    expect(primaryInk().onTap, isNull);

    await tester.enterText(find.byType(TextField), 'hello');
    await tester.pumpAndSettle();
    expect(find.byIcon(Icons.arrow_upward_rounded), findsOneWidget);
    expect(primaryInk().onTap, isNotNull);
    await tester.tap(primaryKey);
    await tester.pumpAndSettle();
    expect(sends, 1);

    controller.clear();
    await tester.pumpWidget(
      _composer(
        controller: controller,
        focus: focus,
        running: true,
        onSend: () => sends += 1,
        onStop: () => stops += 1,
      ),
    );
    await tester.pumpAndSettle();
    expect(find.byIcon(Icons.stop_rounded), findsOneWidget);
    await tester.tap(primaryKey);
    await tester.pumpAndSettle();
    expect(stops, 1);

    await tester.enterText(find.byType(TextField), 'steer this');
    await tester.pumpAndSettle();
    expect(find.byIcon(Icons.bolt_rounded), findsOneWidget);
    expect(find.byIcon(Icons.stop_rounded), findsNothing);
    await tester.tap(primaryKey);
    await tester.pumpAndSettle();
    expect(sends, 2);
  });

  testWidgets('an empty draft disables the primary key', (tester) async {
    final controller = TextEditingController();
    final focus = FocusNode();
    addTearDown(controller.dispose);
    addTearDown(focus.dispose);
    await tester.pumpWidget(
      _composer(
        controller: controller,
        focus: focus,
        running: false,
        onSend: () {},
        onStop: () {},
      ),
    );
    await tester.enterText(find.byType(TextField), 'draft');
    await tester.pumpAndSettle();
    final primary = find.byKey(const ValueKey('composer-primary'));
    InkResponse primaryInk() => tester.widget<InkResponse>(
      find.descendant(of: primary, matching: find.byType(InkResponse)),
    );
    expect(primaryInk().onTap, isNotNull);

    controller.selection = const TextSelection.collapsed(offset: 1);
    await tester.pump();
    expect(primaryInk().onTap, isNotNull);

    controller.text = ' \n ';
    await tester.pump();
    expect(primaryInk().onTap, isNull);
  });

  testWidgets('the optimize key starts, cancels and undoes a rewrite', (
    tester,
  ) async {
    final controller = TextEditingController(text: '把结果整理一下');
    final focus = FocusNode();
    addTearDown(controller.dispose);
    addTearDown(focus.dispose);
    var optimizes = 0;
    var undos = 0;

    await tester.pumpWidget(
      _composer(
        controller: controller,
        focus: focus,
        running: false,
        onSend: () {},
        onStop: () {},
        canOptimize: true,
        onOptimize: () => optimizes += 1,
        onUndoOptimize: () => undos += 1,
      ),
    );
    await tester.pumpAndSettle();
    expect(find.byIcon(Icons.auto_awesome_outlined), findsOneWidget);
    await tester.tap(find.byIcon(Icons.auto_awesome_outlined));
    expect(optimizes, 1);

    await tester.pumpWidget(
      _composer(
        controller: controller,
        focus: focus,
        running: false,
        onSend: () {},
        onStop: () {},
        optimizing: true,
        onOptimize: () => optimizes += 1,
      ),
    );
    await tester.pump(const Duration(milliseconds: 300));
    expect(find.byKey(const ValueKey('optimize-busy')), findsOneWidget);

    await tester.pumpWidget(
      _composer(
        controller: controller,
        focus: focus,
        running: false,
        onSend: () {},
        onStop: () {},
        optimized: true,
        onUndoOptimize: () => undos += 1,
      ),
    );
    await tester.pumpAndSettle();
    expect(find.byIcon(Icons.undo_rounded), findsOneWidget);
    await tester.tap(find.byIcon(Icons.undo_rounded));
    expect(undos, 1);
  });

  testWidgets('the optimize key tracks draft presence frame-by-frame', (
    tester,
  ) async {
    // Regression: the key was gated on a parent-computed `canOptimize` that
    // folded in draft-non-emptiness. Plain typing only notifies the composer's
    // own controller (the screen does not rebuild per keystroke), so the key
    // stayed hidden until an unrelated session/app event rebuilt the screen.
    // Now draft presence is observed inside the composer via `_hasDraft`.
    final controller = TextEditingController();
    final focus = FocusNode();
    addTearDown(controller.dispose);
    addTearDown(focus.dispose);

    await tester.pumpWidget(
      _composer(
        controller: controller,
        focus: focus,
        running: false,
        onSend: () {},
        onStop: () {},
        // Online, idle, model ready — only text is missing.
        canOptimize: true,
        onOptimize: () {},
        onUndoOptimize: () {},
      ),
    );
    await tester.pumpAndSettle();
    expect(find.byIcon(Icons.auto_awesome_outlined), findsNothing);

    // One frame after typing is enough; no parent-driven event is pumped.
    await tester.enterText(find.byType(TextField), '整理一下');
    await tester.pump();
    expect(find.byIcon(Icons.auto_awesome_outlined), findsOneWidget);

    // Clearing the draft hides it just as promptly.
    controller.clear();
    await tester.pump();
    expect(find.byIcon(Icons.auto_awesome_outlined), findsNothing);

    // Whitespace-only drafts do not count as optimizable.
    await tester.enterText(find.byType(TextField), '   \n ');
    await tester.pump();
    expect(find.byIcon(Icons.auto_awesome_outlined), findsNothing);
  });

  testWidgets('the optimize key stays hidden when the non-text gate is false', (
    tester,
  ) async {
    final controller = TextEditingController(text: 'draft');
    final focus = FocusNode();
    addTearDown(controller.dispose);
    addTearDown(focus.dispose);

    await tester.pumpWidget(
      _composer(
        controller: controller,
        focus: focus,
        running: false,
        onSend: () {},
        onStop: () {},
        // e.g. offline / a turn running: even with text the key is withheld.
        canOptimize: false,
        onOptimize: () {},
        onUndoOptimize: () {},
      ),
    );
    await tester.pumpAndSettle();
    expect(find.byIcon(Icons.auto_awesome_outlined), findsNothing);
  });

  testWidgets('all three dock keys share one visual and touch size', (
    tester,
  ) async {
    final controller = TextEditingController(text: 'draft');
    final focus = FocusNode();
    addTearDown(controller.dispose);
    addTearDown(focus.dispose);

    await tester.pumpWidget(
      _composer(
        controller: controller,
        focus: focus,
        running: false,
        onSend: () {},
        onStop: () {},
        canOptimize: true,
        onOptimize: () {},
      ),
    );
    await tester.pumpAndSettle();

    final hits = <Size>{};
    for (final id in ['composer-add', 'composer-optimize', 'composer-primary']) {
      final key = find.byKey(ValueKey(id));
      expect(key, findsOneWidget, reason: '$id must be present');
      hits.add(tester.getSize(key));
      // The painted circle is the centred child of the padded touch target.
      final circle = find.descendant(
        of: key,
        matching: find.byType(AnimatedContainer),
      );
      expect(
        tester.getSize(circle.first),
        const Size.square(32),
        reason: '$id keeps a 32px visual diameter',
      );
    }
    expect(hits, {const Size.square(44)});
  });

  testWidgets('the composer no longer carries a model selector', (
    tester,
  ) async {
    final controller = TextEditingController();
    final focus = FocusNode();
    addTearDown(controller.dispose);
    addTearDown(focus.dispose);

    await tester.pumpWidget(
      _composer(
        controller: controller,
        focus: focus,
        running: false,
        onSend: () {},
        onStop: () {},
      ),
    );
    await tester.enterText(find.byType(TextField), 'draft');
    await tester.pumpAndSettle();

    expect(find.text('选择模型'), findsNothing);
    expect(find.byIcon(Icons.expand_more_rounded), findsNothing);
  });
}
