import 'package:denia_mobile/markdown/math_span.dart';
import 'package:denia_mobile/markdown/svg_sanitize.dart';
import 'package:denia_mobile/ui/widgets/markdown_view.dart';
import 'package:flutter_math_fork/flutter_math.dart';
import 'package:flutter_svg/flutter_svg.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

/// 公式与 SVG 的渲染契约。
///
/// 这两块的风险方向一致:**不该渲染的渲染了** 比"没渲染出来"更难收场，所以
/// 断言分三类：识别（哪些是公式/图）、降级（不完整或无效时原样显示）、
/// 安全（脚本与外部引用不进渲染器）。
void main() {
  group('findMathSpans', () {
    test('inline \$...\$ and \\(...\\) are recognised', () {
      final spans = findMathSpans(r'质能方程 $E=mc^2$ 与 \(a+b\)');
      expect(spans.length, 2);
      expect(spans[0].tex, 'E=mc^2');
      expect(spans[0].display, isFalse);
      expect(spans[1].tex, 'a+b');
      expect(spans[1].display, isFalse);
    });

    test('block \$\$...\$\$ and \\[...\\] are display math', () {
      final spans = findMathSpans(r'$$\int_0^1 x\,dx$$ 然后 \[y=1\]');
      expect(spans.length, 2);
      expect(spans[0].tex, r'\int_0^1 x\,dx');
      expect(spans[0].display, isTrue);
      expect(spans[1].display, isTrue);
    });

    test('an unclosed formula stays plain text', () {
      expect(findMathSpans(r'流式到一半 $E=mc').isEmpty, isTrue);
      expect(findMathSpans(r'流式到一半 $$x+y').isEmpty, isTrue);
    });

    test('an escaped dollar is not a delimiter', () {
      expect(findMathSpans(r'价格 \$5 与 \$6').isEmpty, isTrue);
    });

    test('an empty or blank formula is not math', () {
      expect(findMathSpans(r'$$ $$').isEmpty, isTrue);
      expect(findMathSpans(r'覆盖 \$ 符号').isEmpty, isTrue);
    });

    test('span offsets cover exactly the delimiters and content', () {
      const text = r'a $x$ b';
      final span = findMathSpans(text).single;
      expect(text.substring(span.start, span.end), r'$x$');
    });
  });

  group('sanitizeSvg', () {
    const safe =
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">'
        '<rect width="10" height="10" fill="#fff"/></svg>';

    test('a plain drawing is accepted', () {
      final markup = sanitizeSvg(safe);
      expect(markup, isNotNull);
      expect(markup, contains('rect'));
    });

    test('script, event handlers and foreign objects never survive', () {
      final markup = sanitizeSvg(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 4" onload="alert(1)">'
        '<script>alert(2)</script>'
        '<foreignObject><div>x</div></foreignObject>'
        '<rect width="4" height="4" onclick="alert(3)"/></svg>',
      );
      expect(markup, isNotNull);
      expect(markup!.toLowerCase(), isNot(contains('script')));
      expect(markup.toLowerCase(), isNot(contains('onload')));
      expect(markup.toLowerCase(), isNot(contains('onclick')));
      expect(markup.toLowerCase(), isNot(contains('foreignobject')));
    });

    test('external references are dropped, in-document ones kept', () {
      final markup = sanitizeSvg(
        '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 4 4">'
        '<defs><linearGradient id="g"><stop offset="0"/></linearGradient></defs>'
        '<use href="#g"/>'
        '<use xlink:href="https://evil.example/x.svg#a"/>'
        '<rect width="4" height="4" fill="url(#g)"/></svg>',
      );
      expect(markup, isNotNull);
      expect(markup, isNot(contains('evil.example')));
      expect(markup, contains('#g'));
    });

    test('javascript: attribute values are removed', () {
      final markup = sanitizeSvg(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 4">'
        '<rect width="4" height="4" fill="javascript:alert(1)"/></svg>',
      );
      expect(markup, isNotNull);
      expect(markup!.toLowerCase(), isNot(contains('javascript')));
    });

    test('incomplete or non-SVG input returns null', () {
      expect(sanitizeSvg('<svg><rect'), isNull);
      expect(sanitizeSvg('<div>x</div>'), isNull);
      expect(sanitizeSvg('   '), isNull);
      // 没有尺寸信息时画不出比例，交给文本降级。
      expect(sanitizeSvg('<svg><rect/></svg>'), isNull);
    });

    test('oversized input returns null instead of stalling the frame', () {
      final huge = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1">'
          '<!--${'x' * (kMaxSvgSourceChars + 10)}--></svg>';
      expect(sanitizeSvg(huge), isNull);
    });
  });

  group('MarkdownView', () {
    Future<void> pumpMarkdown(
      WidgetTester tester,
      String text, {
      bool streaming = false,
    }) async {
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: SingleChildScrollView(
              child: MarkdownView(text, streaming: streaming),
            ),
          ),
        ),
      );
      await tester.pump();
    }

    testWidgets('inline math renders through flutter_math', (tester) async {
      await pumpMarkdown(tester, r'质能方程 $E=mc^2$ 成立');
      expect(find.byType(Math), findsOneWidget);
      expect(find.textContaining(r'$E=mc^2$'), findsNothing);
    });

    testWidgets('a math fence renders as display math, not a code block',
        (tester) async {
      await pumpMarkdown(tester, '```math\n\\int_0^1 x\\,dx\n```');
      expect(find.byType(Math), findsOneWidget);
    });

    testWidgets('an unclosed formula keeps the literal text mid-stream',
        (tester) async {
      await pumpMarkdown(tester, r'正在输出 $E=mc', streaming: true);
      expect(find.byType(Math), findsNothing);
      expect(find.textContaining(r'$E=mc'), findsOneWidget);
    });

    testWidgets('an invalid formula degrades to its source text',
        (tester) async {
      await pumpMarkdown(tester, r'坏公式 $\frac{1}{$ 试试');
      // 闭合的 `$...$` 内容非法:要么渲染成 Math 的错误回退，要么保留原文，
      // 两者都不能抛异常让整条消息消失。
      expect(tester.takeException(), isNull);
      expect(find.byType(MarkdownView), findsOneWidget);
    });

    testWidgets('a dollar inside a code fence is not treated as math',
        (tester) async {
      await pumpMarkdown(tester, '```bash\necho \$HOME\n```');
      expect(find.byType(Math), findsNothing);
    });

    testWidgets('an svg fence renders as an image after sanitising',
        (tester) async {
      await pumpMarkdown(
        tester,
        '```svg\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">'
        '<circle cx="5" cy="5" r="4"/></svg>\n```',
      );
      expect(find.byType(SvgPicture), findsOneWidget);
    });

    testWidgets('a scripted svg renders without its script', (tester) async {
      await pumpMarkdown(
        tester,
        '```svg\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 4">'
        '<script>alert(1)</script><rect width="4" height="4"/></svg>\n```',
      );
      expect(find.byType(SvgPicture), findsOneWidget);
      final picture = tester.widget<SvgPicture>(find.byType(SvgPicture));
      // 传进渲染器的是净化后的标记，不含脚本。
      expect(picture.bytesLoader, isA<SvgStringLoader>());
      final source = (picture.bytesLoader as SvgStringLoader);
      expect(source.toString().toLowerCase(), isNot(contains('script')));
    });

    testWidgets('a broken svg fence falls back to a code block', (tester) async {
      await pumpMarkdown(tester, '```svg\n<svg><rect\n```');
      expect(find.byType(SvgPicture), findsNothing);
      expect(tester.takeException(), isNull);
    });

    testWidgets('plain messages are unaffected', (tester) async {
      await pumpMarkdown(tester, '# 标题\n\n正文 **加粗** 与 `代码`');
      expect(find.text('标题'), findsOneWidget);
      expect(find.textContaining('加粗'), findsOneWidget);
      expect(find.byType(Math), findsNothing);
      expect(find.byType(SvgPicture), findsNothing);
    });
  });
}
