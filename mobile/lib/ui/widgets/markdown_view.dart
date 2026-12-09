import 'dart:async';
import 'dart:math';

import 'package:flutter/services.dart';
import 'package:markdown/markdown.dart' as md;
import 'package:material_ui/material_ui.dart';

import '../../markdown/math_span.dart';
import '../../markdown/svg_block.dart';
import '../../markdown/svg_sanitize.dart';
import '../../theme.dart';

/// Monochrome reading-first Markdown renderer evolved from Denia Desktop
/// (`web/src/styles/conversation.css`), with theme-adaptive `--code-block`
/// surfaces (`#0D0D0D` dark / `#FAF9F6` light).
class MarkdownView extends StatefulWidget {
  const MarkdownView(
    this.text, {
    super.key,
    this.compact = false,
    this.streaming = false,
  });

  final String text;
  final bool compact;
  final bool streaming;

  @override
  State<MarkdownView> createState() => _MarkdownViewState();
}

class _MarkdownViewState extends State<MarkdownView> {
  static final Map<String, List<md.Node>> _astCache = <String, List<md.Node>>{};
  static const int _astCacheLimit = 80;
  static const int _astCacheChars = 200000;
  static int _cachedChars = 0;

  late List<md.Node> _nodes;
  String _parsedText = '';
  DateTime _lastParse = DateTime.fromMillisecondsSinceEpoch(0);
  Timer? _pendingParse;
  int _animatedFrom = 0;

  static List<md.Node> _parse(String text, {required bool cache}) {
    if (cache) {
      final hit = _astCache.remove(text);
      if (hit != null) {
        _astCache[text] = hit;
        return hit;
      }
    }
    final document = md.Document(
      extensionSet: md.ExtensionSet.gitHubFlavored,
      encodeHtml: false,
    );
    final nodes = document.parse(text);
    if (cache) _remember(text, nodes);
    return nodes;
  }

  static void _remember(String text, List<md.Node> nodes) {
    if (_astCache.containsKey(text)) return;
    _astCache[text] = nodes;
    _cachedChars += text.length;
    while (_astCache.length > _astCacheLimit || _cachedChars > _astCacheChars) {
      final oldest = _astCache.keys.first;
      final removed = _astCache.remove(oldest);
      if (removed == null) break;
      _cachedChars -= oldest.length;
    }
  }

  @override
  void initState() {
    super.initState();
    _nodes = _parse(widget.text, cache: !widget.streaming);
    _parsedText = widget.text;
    _lastParse = DateTime.now();
    _animatedFrom = widget.streaming ? 0 : _nodes.length;
  }

  @override
  void didUpdateWidget(MarkdownView oldWidget) {
    super.didUpdateWidget(oldWidget);
    final textChanged = oldWidget.text != widget.text;
    final streamEnded = oldWidget.streaming && !widget.streaming;
    if (!textChanged && !streamEnded) return;

    if (!widget.streaming) {
      _pendingParse?.cancel();
      _pendingParse = null;
      if (_parsedText == widget.text) {
        _remember(widget.text, _nodes);
      } else {
        _nodes = _parse(widget.text, cache: true);
        _parsedText = widget.text;
      }
      _lastParse = DateTime.now();
      _animatedFrom = _nodes.length;
      return;
    }

    _scheduleStreamingParse();
  }

  int get _streamParseDelayMs {
    final length = widget.text.length;
    if (length > 16000) return 140;
    if (length > 6000) return 90;
    return 55;
  }

  void _parseStreaming() {
    final before = _nodes.length;
    _nodes = _parse(widget.text, cache: false);
    _parsedText = widget.text;
    _lastParse = DateTime.now();
    _animatedFrom = before < _nodes.length ? before : _nodes.length;
  }

  void _scheduleStreamingParse() {
    final elapsed = DateTime.now().difference(_lastParse).inMilliseconds;
    final wait = _streamParseDelayMs - elapsed;
    if (wait <= 0) {
      _pendingParse?.cancel();
      _pendingParse = null;
      _parseStreaming();
      return;
    }
    _pendingParse ??= Timer(Duration(milliseconds: wait), () {
      _pendingParse = null;
      if (!mounted) return;
      setState(_parseStreaming);
    });
  }

  @override
  void dispose() {
    _pendingParse?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final bodyStyle = TextStyle(
      fontSize: widget.compact ? 13.5 : 15,
      height: widget.compact ? 1.56 : 1.72,
      letterSpacing: -0.05,
      color: context.deniaText,
    );
    final blocks = <Widget>[];
    for (var index = 0; index < _nodes.length; index += 1) {
      final block = _block(
        context,
        _nodes[index],
        bodyStyle,
        first: index == 0,
      );
      blocks.add(
        _BlockReveal(
          key: ValueKey<int>(index),
          animate: index >= _animatedFrom,
          child: block,
        ),
      );
    }
    final content = Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: blocks,
    );
    return widget.streaming ? content : SelectionArea(child: content);
  }

  Widget _block(
    BuildContext context,
    md.Node node,
    TextStyle bodyStyle, {
    bool first = false,
  }) {
    if (node is md.Text) {
      return Padding(
        padding: const EdgeInsets.only(bottom: 8),
        child: _textWithMath(context, node.text, bodyStyle),
      );
    }
    if (node is! md.Element) return const SizedBox.shrink();
    switch (node.tag) {
      case 'p':
        return Padding(
          padding: const EdgeInsets.only(bottom: 11),
          child: _rich(context, node.children ?? const [], bodyStyle),
        );
      case 'html':
        return Padding(
          padding: const EdgeInsets.only(bottom: 11),
          child: _htmlBlock(context, node, bodyStyle),
        );
      case 'h1':
      case 'h2':
      case 'h3':
      case 'h4':
      case 'h5':
      case 'h6':
        final size = switch (node.tag) {
          'h1' => 22.0,
          'h2' => 18.5,
          'h3' => 16.5,
          'h4' => 15.5,
          'h5' => 15.0,
          _ => 14.5,
        };
        final top = first
            ? 0.0
            : switch (node.tag) {
                'h1' => 20.0,
                'h2' => 16.0,
                'h3' => 12.0,
                'h4' => 9.0,
                _ => 7.0,
              };
        return Padding(
          padding: EdgeInsets.only(top: top, bottom: 8),
          child: _rich(
            context,
            node.children ?? const [],
            bodyStyle.copyWith(
              fontSize: size,
              fontWeight: FontWeight.w600,
              height: 1.3,
              letterSpacing: -0.35,
            ),
          ),
        );
      case 'pre':
        // ```svg 与 ```math 围栏是图/公式，不是代码：先交给专用渲染器，
        // 渲染不了再退回代码块。流式期间不渲染 —— 半截标记只会得到空白。
        if (!widget.streaming) {
          final rendered = _diagramFence(context, node);
          if (rendered != null) return rendered;
        }
        return Padding(
          padding: const EdgeInsets.only(bottom: 13),
          child: _CodeBlock(element: node),
        );
      case 'blockquote':
        return _blockquote(context, node, bodyStyle);
      case 'ul':
        return Padding(
          padding: const EdgeInsets.only(bottom: 10),
          child: _list(context, node, bodyStyle, ordered: false),
        );
      case 'ol':
        return Padding(
          padding: const EdgeInsets.only(bottom: 10),
          child: _list(context, node, bodyStyle, ordered: true),
        );
      case 'hr':
        return Padding(
          padding: const EdgeInsets.symmetric(vertical: 18),
          child: Divider(height: 1, color: context.deniaBorderSubtle),
        );
      case 'table':
        return _table(context, node, bodyStyle);
      case 'li':
        return _rich(context, node.children ?? const [], bodyStyle);
      default:
        if (node.children != null && node.children!.isNotEmpty) {
          return Padding(
            padding: const EdgeInsets.only(bottom: 4),
            child: _rich(context, node.children!, bodyStyle),
          );
        }
        return const SizedBox.shrink();
    }
  }

  Widget _blockquote(
    BuildContext context,
    md.Element element,
    TextStyle bodyStyle,
  ) {
    final quoteStyle = bodyStyle.copyWith(color: context.deniaMuted);
    return Container(
      margin: const EdgeInsets.only(bottom: 12),
      padding: const EdgeInsets.fromLTRB(14, 2, 4, 0),
      decoration: BoxDecoration(
        border: Border(
          left: BorderSide(color: context.deniaBorderStrong, width: 2),
        ),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          for (final child in element.children ?? const <md.Node>[])
            _block(context, child, quoteStyle),
        ],
      ),
    );
  }

  Widget _list(
    BuildContext context,
    md.Element element,
    TextStyle bodyStyle, {
    required bool ordered,
  }) {
    final children =
        element.children?.whereType<md.Element>().toList() ??
        const <md.Element>[];
    var number = 1;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        for (final item in children)
          Padding(
            padding: const EdgeInsets.only(bottom: 4.5),
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                SizedBox(
                  width: 24,
                  child: ordered
                      ? Text(
                          '${number++}.',
                          style: monoStyle(
                            context,
                            size: (bodyStyle.fontSize ?? 15) * 0.86,
                            weight: FontWeight.w500,
                            color: context.deniaTertiary,
                          ).copyWith(height: bodyStyle.height),
                        )
                      : Padding(
                          padding: EdgeInsets.only(
                            top: (bodyStyle.fontSize ?? 15) * 0.62,
                            left: 4,
                          ),
                          child: Align(
                            alignment: Alignment.topLeft,
                            child: Container(
                              width: 4.5,
                              height: 4.5,
                              decoration: BoxDecoration(
                                color: context.deniaTertiary,
                                shape: BoxShape.circle,
                              ),
                            ),
                          ),
                        ),
                ),
                Expanded(child: _listItem(context, item, bodyStyle)),
              ],
            ),
          ),
      ],
    );
  }

  Widget _listItem(BuildContext context, md.Element item, TextStyle bodyStyle) {
    final children = item.children ?? const <md.Node>[];
    final inline = <md.Node>[];
    final blocks = <Widget>[];

    void flushInline() {
      if (inline.isEmpty) return;
      blocks.add(
        Padding(
          padding: const EdgeInsets.only(bottom: 3),
          child: _rich(context, List<md.Node>.of(inline), bodyStyle),
        ),
      );
      inline.clear();
    }

    for (final child in children) {
      if (child is md.Element && _isBlockTag(child.tag)) {
        flushInline();
        if (child.tag == 'ul' || child.tag == 'ol') {
          blocks.add(
            Padding(
              padding: EdgeInsets.only(top: blocks.isEmpty ? 0 : 4),
              child: _list(
                context,
                child,
                bodyStyle,
                ordered: child.tag == 'ol',
              ),
            ),
          );
        } else if (child.tag == 'p') {
          blocks.add(
            Padding(
              padding: const EdgeInsets.only(bottom: 3),
              child: _rich(context, child.children ?? const [], bodyStyle),
            ),
          );
        } else {
          blocks.add(_block(context, child, bodyStyle));
        }
      } else {
        inline.add(child);
      }
    }
    flushInline();
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: blocks,
    );
  }

  static bool _isBlockTag(String tag) {
    return const {
      'p',
      'ul',
      'ol',
      'pre',
      'blockquote',
      'table',
      'hr',
      'h1',
      'h2',
      'h3',
      'h4',
      'h5',
      'h6',
    }.contains(tag);
  }

  Widget _table(BuildContext context, md.Element element, TextStyle bodyStyle) {
    final rawRows = <md.Element>[];
    for (final child in element.children ?? const <md.Node>[]) {
      if (child is! md.Element) continue;
      if (child.tag == 'tr') {
        rawRows.add(child);
      } else if (child.tag == 'thead' || child.tag == 'tbody') {
        rawRows.addAll(child.children?.whereType<md.Element>() ?? const []);
      }
    }
    final rows = rawRows
        .map(
          (row) =>
              row.children?.whereType<md.Element>().toList() ??
              const <md.Element>[],
        )
        .toList(growable: false);
    final columns = rows.map((row) => row.length).fold<int>(0, max);
    if (rows.isEmpty || columns == 0) return const SizedBox.shrink();
    return Container(
      margin: const EdgeInsets.only(bottom: 13),
      decoration: BoxDecoration(
        color: context.deniaSurface,
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: context.deniaBorderSubtle, width: 0.8),
      ),
      clipBehavior: Clip.antiAlias,
      child: SingleChildScrollView(
        scrollDirection: Axis.horizontal,
        child: Table(
          defaultColumnWidth: const IntrinsicColumnWidth(),
          defaultVerticalAlignment: TableCellVerticalAlignment.middle,
          border: TableBorder(
            horizontalInside: BorderSide(
              color: context.deniaBorderSubtle,
              width: 0.8,
            ),
            verticalInside: BorderSide(
              color: context.deniaBorderSubtle,
              width: 0.6,
            ),
          ),
          children: [
            for (final row in rows)
              TableRow(
                decoration: row.any((cell) => cell.tag == 'th')
                    ? BoxDecoration(color: context.deniaRaised)
                    : null,
                children: [
                  for (var index = 0; index < columns; index += 1)
                    Padding(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 12,
                        vertical: 8.5,
                      ),
                      child: index < row.length
                          ? _rich(
                              context,
                              row[index].children ?? const [],
                              bodyStyle.copyWith(
                                fontWeight: row[index].tag == 'th'
                                    ? FontWeight.w600
                                    : FontWeight.w400,
                                fontSize: row[index].tag == 'th' ? 12.5 : 13.5,
                                height: 1.45,
                              ),
                            )
                          : const SizedBox.shrink(),
                    ),
                ],
              ),
          ],
        ),
      ),
    );
  }

  Widget _rich(BuildContext context, List<md.Node> nodes, TextStyle base) {
    return Text.rich(
      TextSpan(
        style: base,
        children: [for (final node in nodes) _inline(context, node, base)],
      ),
    );
  }

  /// 纯文本块：含公式时拆成「文字 Widget + 公式 Widget」的流式排列，
  /// 否则保持原来的单行 `Text`（不额外包一层，布局与性能都不变）。
  ///
  /// 行内公式必须用 `WidgetSpan` 才能与文字同排；但一个块里出现块级公式时
  /// 只能整段落排。两种混用时以块级为准：内容顺序与阅读顺序一致，比强行
  /// 塞进一行更可读。
  Widget _textWithMath(BuildContext context, String text, TextStyle style) {
    final spans = findMathSpans(text);
    if (spans.isEmpty) return Text(text, style: style);
    final hasDisplay = spans.any((span) => span.display);
    if (!hasDisplay) return Text.rich(_richWithMath(context, text, style));

    final blocks = <Widget>[];
    var cursor = 0;
    for (final span in spans) {
      if (span.start > cursor) {
        final chunk = text.substring(cursor, span.start);
        if (chunk.trim().isNotEmpty) {
          blocks.add(Text.rich(_richWithMath(context, chunk, style)));
        }
      }
      blocks.add(MathView(tex: span.tex, display: span.display, compact: widget.compact));
      cursor = span.end;
    }
    if (cursor < text.length) {
      final tail = text.substring(cursor);
      if (tail.trim().isNotEmpty) {
        blocks.add(Text.rich(_richWithMath(context, tail, style)));
      }
    }
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: blocks,
    );
  }

  /// 一段文字 + 行内公式的 `Text.rich`。
  InlineSpan _richWithMath(BuildContext context, String text, TextStyle style) {
    final spans = findMathSpans(text);
    if (spans.isEmpty) return TextSpan(text: text, style: style);
    final children = <InlineSpan>[];
    var cursor = 0;
    for (final span in spans) {
      if (span.start > cursor) {
        children.add(TextSpan(text: text.substring(cursor, span.start)));
      }
      children.add(
        WidgetSpan(
          alignment: PlaceholderAlignment.middle,
          child: MathView(tex: span.tex, display: false, compact: widget.compact),
        ),
      );
      cursor = span.end;
    }
    if (cursor < text.length) children.add(TextSpan(text: text.substring(cursor)));
    return TextSpan(style: style, children: children);
  }

  /// 裸 HTML：只有「整段就是一个完整 SVG」才当图，其余仍是字面文本。
  ///
  /// markdown 包把 `<svg>`、其子元素与 `</svg>` 拆成相邻的多个 html 节点，
  /// 单个节点永远不完整。这里把本段的 html 节点拼起来再判断；拼接后仍有
  /// 其它内容说明是混排，按原文展示。
  Widget? _htmlBlock(BuildContext context, md.Element node, TextStyle style) {
    final joined = _siblingHtmlAt(node);
    if (joined == null) return null;
    final markup = sanitizeSvg(joined);
    if (markup == null) return Text(joined, style: style);
    return SvgImageBox(
      markup: markup,
      fallback: Text(joined, style: style),
    );
  }

  /// 当前 html 节点及其后相邻 html 节点拼成的完整 SVG 片段。
  String? _siblingHtmlAt(md.Element node) {
    final nodes = _nodes;
    final index = nodes.indexOf(node);
    if (index < 0) return null;
    final buffer = StringBuffer();
    for (var cursor = index; cursor < nodes.length; cursor += 1) {
      final current = nodes[cursor];
      if (current is! md.Element || current.tag != 'html') break;
      buffer.write(current.textContent);
      final text = buffer.toString();
      if (text.toLowerCase().contains('</svg>')) return text;
    }
    return null;
  }

  /// ```svg / ```math 围栏。
  Widget? _diagramFence(BuildContext context, md.Element pre) {
    md.Element? code;
    for (final child in pre.children ?? const <md.Node>[]) {
      if (child is md.Element && child.tag == 'code') {
        code = child;
        break;
      }
    }
    final language = _fenceLanguage(code);
    if (language == null) return null;
    final source = code?.textContent ?? pre.textContent;
    if (language == 'svg') {
      final markup = sanitizeSvg(source);
      final fallback = Text(
        source.trimRight(),
        style: monoStyle(context, size: 12, color: context.deniaMuted),
      );
      // 清洗失败说明这段内容不该当图：交回代码块（返回 null 让上层处理）。
      if (markup == null) return null;
      return SvgImageBox(markup: markup, fallback: fallback);
    }
    if (language == 'math' || language == 'latex' || language == 'tex') {
      return Padding(
        padding: const EdgeInsets.only(bottom: 12),
        child: MathView(tex: source, display: true, compact: widget.compact),
      );
    }
    return null;
  }

  static String? _fenceLanguage(md.Element? code) {
    final className = code?.attributes['class'];
    if (className == null) return null;
    for (final part in className.split(' ')) {
      if (part.startsWith('language-') && part.length > 9) {
        return part.substring(9).toLowerCase();
      }
    }
    return null;
  }

  InlineSpan _inline(BuildContext context, md.Node node, TextStyle style) {
    if (node is md.Text) {
      // 行内公式只在段落/标题等内联上下文里出现；纯文本节点是它唯一的入口。
      final spans = findMathSpans(node.text);
      if (spans.isEmpty) return TextSpan(text: node.text, style: style);
      final children = <InlineSpan>[];
      var cursor = 0;
      for (final span in spans) {
        if (span.start > cursor) {
          children.add(TextSpan(text: node.text.substring(cursor, span.start)));
        }
        children.add(
          WidgetSpan(
            alignment: PlaceholderAlignment.middle,
            child: MathView(tex: span.tex, display: false, compact: widget.compact),
          ),
        );
        cursor = span.end;
      }
      if (cursor < node.text.length) {
        children.add(TextSpan(text: node.text.substring(cursor)));
      }
      return TextSpan(style: style, children: children);
    }
    if (node is! md.Element) return const TextSpan();
    switch (node.tag) {
      case 'strong':
        return TextSpan(
          style: style.copyWith(fontWeight: FontWeight.w600),
          children: _children(
            context,
            node,
            style.copyWith(fontWeight: FontWeight.w600),
          ),
        );
      case 'em':
        return TextSpan(
          style: style.copyWith(fontStyle: FontStyle.italic),
          children: _children(
            context,
            node,
            style.copyWith(fontStyle: FontStyle.italic),
          ),
        );
      case 'del':
        return TextSpan(
          style: style.copyWith(decoration: TextDecoration.lineThrough),
          children: _children(context, node, style),
        );
      case 'code':
        return TextSpan(
          text: ' ${node.textContent} ',
          style: style.copyWith(
            fontFamily: 'monospace',
            fontFamilyFallback: const [
              'SF Mono',
              'JetBrains Mono',
              'Cascadia Mono',
              'Consolas',
              'Roboto Mono',
            ],
            fontSize: (style.fontSize ?? 15) * 0.86,
            fontWeight: FontWeight.w500,
            backgroundColor: context.deniaRaised,
            color: context.deniaText,
          ),
        );
      case 'a':
        return TextSpan(
          style: style.copyWith(
            decoration: TextDecoration.underline,
            decorationColor: context.deniaTertiary,
            color: context.deniaText,
            fontWeight: FontWeight.w500,
          ),
          children: _children(context, node, style),
        );
      case 'br':
        return const TextSpan(text: '\n');
      case 'img':
        final alt = node.attributes['alt']?.trim();
        return TextSpan(
          text: alt == null || alt.isEmpty ? ' [图片]' : ' [图片：$alt]',
          style: style.copyWith(
            color: context.deniaMuted,
            fontStyle: FontStyle.italic,
          ),
        );
      case 'input':
        final checked = node.attributes.containsKey('checked');
        return TextSpan(text: checked ? '☑ ' : '☐ ');
      default:
        final children = node.children;
        if (children == null) {
          final text = node.textContent;
          return text.isEmpty
              ? const TextSpan()
              : TextSpan(text: text, style: style);
        }
        return TextSpan(
          style: style,
          children: _children(context, node, style),
        );
    }
  }

  List<InlineSpan> _children(
    BuildContext context,
    md.Element node,
    TextStyle style,
  ) {
    final children = node.children;
    if (children == null) return const [];
    return [for (final child in children) _inline(context, child, style)];
  }
}

class _BlockReveal extends StatefulWidget {
  const _BlockReveal({
    super.key,
    required this.animate,
    required this.child,
  });

  final bool animate;
  final Widget child;

  @override
  State<_BlockReveal> createState() => _BlockRevealState();
}

class _BlockRevealState extends State<_BlockReveal>
    with SingleTickerProviderStateMixin {
  late final AnimationController _controller = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 320),
    value: widget.animate ? 0 : 1,
  );
  late final Animation<double> _eased = CurvedAnimation(
    parent: _controller,
    curve: Curves.easeOutCubic,
  );

  @override
  void initState() {
    super.initState();
    if (widget.animate && !_motionDisabled(context)) _controller.forward();
  }

  @override
  void didUpdateWidget(_BlockReveal oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (!oldWidget.animate && widget.animate && !_motionDisabled(context)) {
      _controller.forward(from: 0);
    }
  }

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  bool _motionDisabled(BuildContext context) {
    final dispatcher = WidgetsBinding.instance.platformDispatcher;
    return dispatcher.accessibilityFeatures.disableAnimations;
  }

  @override
  Widget build(BuildContext context) {
    if (!widget.animate) return widget.child;
    return AnimatedBuilder(
      animation: _eased,
      builder: (context, child) {
        final t = _eased.value;
        if (t >= 1) return child!;
        return Opacity(
          opacity: t,
          child: Transform.translate(
            offset: Offset(0, 3 * (1 - t)),
            child: child,
          ),
        );
      },
      child: widget.child,
    );
  }
}

class _CodeBlock extends StatefulWidget {
  const _CodeBlock({required this.element});

  final md.Element element;

  @override
  State<_CodeBlock> createState() => _CodeBlockState();
}

class _CodeBlockState extends State<_CodeBlock> {
  Timer? _copiedTimer;
  bool _copied = false;

  @override
  void dispose() {
    _copiedTimer?.cancel();
    super.dispose();
  }

  md.Element? _findCode() {
    for (final child in widget.element.children ?? const <md.Node>[]) {
      if (child is md.Element && child.tag == 'code') return child;
    }
    return null;
  }

  static String? _languageOf(md.Element? code) {
    final className = code?.attributes['class'];
    if (className == null) return null;
    for (final part in className.split(' ')) {
      if (part.startsWith('language-') && part.length > 9) {
        return part.substring(9);
      }
    }
    return className.isEmpty ? null : className;
  }

  Future<void> _copy(String text) async {
    await Clipboard.setData(ClipboardData(text: text));
    await HapticFeedback.lightImpact();
    if (!mounted) return;
    _copiedTimer?.cancel();
    setState(() => _copied = true);
    _copiedTimer = Timer(const Duration(milliseconds: 1400), () {
      if (mounted) setState(() => _copied = false);
    });
  }

  @override
  Widget build(BuildContext context) {
    final code = _findCode();
    final language = _languageOf(code);
    final source = code?.textContent ?? widget.element.textContent;
    final trimmed = source.replaceFirst(RegExp(r'\n$'), '');

    return Container(
      width: double.infinity,
      decoration: BoxDecoration(
        color: context.deniaCodeBg,
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: context.deniaBorderSubtle, width: 0.8),
      ),
      clipBehavior: Clip.antiAlias,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Container(
            height: 34,
            padding: const EdgeInsets.fromLTRB(13, 0, 6, 0),
            decoration: BoxDecoration(
              color: context.deniaHoverFill,
              border: Border(
                bottom: BorderSide(
                  color: context.deniaBorderSubtle,
                  width: 0.8,
                ),
              ),
            ),
            child: Row(
              children: [
                Expanded(
                  child: Text(
                    language ?? 'code',
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: monoStyle(
                      context,
                      size: 11,
                      weight: FontWeight.w500,
                      color: context.deniaTertiary,
                    ).copyWith(height: 1.2),
                  ),
                ),
                Material(
                  color: Colors.transparent,
                  shape: const StadiumBorder(),
                  clipBehavior: Clip.antiAlias,
                  child: InkWell(
                    onTap: () => _copy(trimmed),
                    customBorder: const StadiumBorder(),
                    child: Padding(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 8,
                        vertical: 4,
                      ),
                      child: Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          AnimatedSwitcher(
                            duration: const Duration(milliseconds: 140),
                            child: Icon(
                              _copied
                                  ? Icons.check_rounded
                                  : Icons.copy_rounded,
                              key: ValueKey(_copied),
                              size: 13,
                              color: _copied
                                  ? context.deniaSuccess
                                  : context.deniaTertiary,
                            ),
                          ),
                          const SizedBox(width: 4),
                          Text(
                            _copied ? '已复制' : '复制',
                            style: TextStyle(
                              fontSize: 11,
                              fontWeight: FontWeight.w500,
                              height: 1.2,
                              color: _copied
                                  ? context.deniaSuccess
                                  : context.deniaTertiary,
                            ),
                          ),
                        ],
                      ),
                    ),
                  ),
                ),
              ],
            ),
          ),
          SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            padding: const EdgeInsets.fromLTRB(14, 12, 14, 13),
            child: Text(
              trimmed,
              style: monoStyle(
                context,
                size: 12.5,
                color: context.deniaText.withValues(alpha: 0.9),
              ).copyWith(height: 1.62),
            ),
          ),
        ],
      ),
    );
  }
}
