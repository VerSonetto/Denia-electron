import 'package:flutter_math_fork/flutter_math.dart';
import 'package:material_ui/material_ui.dart';

import '../../theme.dart';

/// 一段被识别为 TeX 的文本：定界符位置 + 内容 + 是否块级。
class MathSpan {
  const MathSpan({
    required this.start,
    required this.end,
    required this.tex,
    required this.display,
  });

  /// 起始定界符在原文中的下标。
  final int start;
  /// 结束定界符之后一位的下标（半开区间）。
  final int end;
  final String tex;
  final bool display;
}

/// 找出文本里的行内 `$…$` / `\(…\)` 与块级 `$$…$$` / `\[…\]`。
///
/// 只认**已闭合**的公式：流式输出里 `$` 之后还没等到配对的定界符时，这一段
/// 原样当普通文本显示，既不闪错误也不吞掉后续文字。代码块与行内代码由调用方
/// 先行剔除（见 `MarkdownView` 的代码分支），这里不重复做上下文判断。
List<MathSpan> findMathSpans(String text) {
  final spans = <MathSpan>[];
  var index = 0;
  while (index < text.length) {
    final char = text[index];
    if (char == r'\' && index + 1 < text.length) {
      final next = text[index + 1];
      if (next == '(' || next == '[') {
        final close = next == '(' ? r'\)' : r'\]';
        final end = text.indexOf(close, index + 2);
        if (end < 0) break;
        spans.add(
          MathSpan(
            start: index,
            end: end + close.length,
            tex: text.substring(index + 2, end),
            display: next == '[',
          ),
        );
        index = end + close.length;
        continue;
      }
      // 其它转义（`\$`）整段跳过，避免把转义的美元符号当定界符。
      index += 2;
      continue;
    }
    if (char == r'$') {
      final display = index + 1 < text.length && text[index + 1] == r'$';
      final open = display ? index + 2 : index + 1;
      final close = display ? r'$$' : r'$';
      final end = _closingDollar(text, open, display);
      if (end >= 0) {
        final tex = text.substring(open, end).trim();
        // 空公式与「只有空白」的公式不当公式：`$ $` 在正文里很常见。
        if (tex.isNotEmpty) {
          spans.add(
            MathSpan(
              start: index,
              end: end + close.length,
              tex: tex,
              display: display,
            ),
          );
          index = end + close.length;
          continue;
        }
      }
      // 未闭合：从这里往后都不再有可靠定界符，直接结束。
      break;
    }
    index += 1;
  }
  return spans;
}

/// 从 [from] 起找配对的行内/块级 `$`，跳过 `\$` 转义。
int _closingDollar(String text, int from, bool display) {
  var index = from;
  while (index < text.length) {
    if (text[index] == r'\' && index + 1 < text.length) {
      index += 2;
      continue;
    }
    if (text[index] == r'$') {
      if (!display) return index;
      if (index + 1 < text.length && text[index + 1] == r'$') return index;
      index += 1;
      continue;
    }
    index += 1;
  }
  return -1;
}

/// 渲染一行/一块 TeX。
///
/// 解析失败时退回原始定界符文本：公式写错不该让整条消息消失，也不该只留一个
/// 红框——用户要能看到自己发了什么。
class MathView extends StatelessWidget {
  const MathView({
    super.key,
    required this.tex,
    required this.display,
    this.compact = false,
  });

  final String tex;
  final bool display;
  final bool compact;

  @override
  Widget build(BuildContext context) {
    final fallback = Text(
      display ? '\$\$$tex\$\$' : r'$' + tex + r'$',
      style: monoStyle(
        context,
        size: compact ? 12 : 13,
        color: context.deniaMuted,
      ),
    );
    try {
      final widget = Math.tex(
        tex,
        mathStyle: display ? MathStyle.display : MathStyle.text,
        textStyle: TextStyle(
          fontSize: compact ? 14 : 16,
          color: context.deniaText,
        ),
        onErrorFallback: (_) => fallback,
      );
      if (!display) return widget;
      return Padding(
        padding: const EdgeInsets.symmetric(vertical: 6),
        child: SingleChildScrollView(
          scrollDirection: Axis.horizontal,
          child: widget,
        ),
      );
    } catch (_) {
      return fallback;
    }
  }
}
