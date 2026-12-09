import 'package:xml/xml.dart';

/// 交给 flutter_svg 之前允许的最大源文本长度。
///
/// SVG 的解析在主 isolate 上做；一条聊天消息里塞进几十万字符的矢量图只会拖慢
/// 滚动，所以超过上限直接按原文降级，而不是冒险卡住界面。
const int kMaxSvgSourceChars = 200000;

/// 单张 SVG 允许的元素数量上限（防御畸形/超大文档）。
const int kMaxSvgElements = 5000;

/// 允许的嵌套深度上限。
const int kMaxSvgDepth = 40;

/// 这些元素要么能执行代码，要么能加载外部文档，一律整段剔除。
const Set<String> _forbiddenElements = {
  'script',
  'foreignobject',
  'iframe',
  'embed',
  'object',
  'handler',
  'listener',
  'audio',
  'video',
};

/// `<a>` 在聊天流里没有可导航的去处，只保留其图形、去掉可点击语义。
const Set<String> _linkElements = {'a'};

/// 动画元素可能把事件属性重新写回节点（如 `<set attributeName="onload">`）。
const Set<String> _animationElements = {
  'set',
  'animate',
  'animatemotion',
  'animatetransform',
};

/// 把任意 SVG 源文本净化成可以安全交给 flutter_svg 的字符串。
///
/// 返回 `null` 表示这段内容不该被当成图形渲染（解析失败、不是完整 SVG、
/// 缺少尺寸、净化后没有任何可画元素、或体积超限），调用方应降级为原文本。
///
/// 净化规则（全部是「删除」，不做任何猜测性重写）：
/// * 剔除 `<script>`、`<foreignObject>`、`<iframe>`/`<embed>`/`<object>` 等可
///   承载外部文档或脚本的元素；
/// * 剔除 `on*` 事件属性（含动画写回的事件属性）；
/// * 剔除值为 `javascript:` / `vbscript:` / `data:text/html` 的属性；
/// * `<use>`/`<image>` 只允许 `#fragment` 引用；`<image>` 额外允许位图
///   `data:`，指向 http/file/相对路径的一律删除；
/// * 剔除 `src` 与 `<a>` 的链接属性；
/// * 样式里出现 `@import` 或指向外部的 `url(...)` 时丢弃该样式；
/// * 剔除注释、CDATA 与处理指令（后者可引用外部样式表）。
///
/// 这样传进 flutter_svg 的文档里不再有可执行脚本、事件处理器或外部引用。
String? sanitizeSvg(String source) {
  final raw = source.trim();
  if (raw.isEmpty || raw.length > kMaxSvgSourceChars) return null;

  final start = raw.toLowerCase().indexOf('<svg');
  if (start < 0) return null;
  // `<svg>` 之前只允许 XML 声明 / 注释 / DOCTYPE；有其它可见内容说明这不是
  // 「整段就是一个 SVG」，交给普通文本渲染更安全。
  if (_stripPreamble(raw.substring(0, start)).isNotEmpty) return null;

  final XmlDocument document;
  try {
    document = XmlDocument.parse(raw.substring(start));
  } on XmlException {
    return null;
  } on FormatException {
    return null;
  }

  final root = document.rootElement;
  if (root.name.local.toLowerCase() != 'svg') return null;

  // 根节点自己也要清洗：`<svg onload="…">` 是最常见的注入点，只清子元素会漏掉它。
  _sanitizeAttributes(root, root.name.local.toLowerCase());

  final counter = _ElementCounter();
  _sanitizeChildren(root, 0, counter);
  if (counter.count > kMaxSvgElements) return null;

  // 没有任何可画元素（例如只剩 `<defs>` 被清空）时渲染出来是一块空白，
  // 不如按占位/原文降级。
  if (root.childElements.isEmpty) return null;
  if (!_hasUsableSize(root)) return null;

  try {
    return document.toXmlString();
  } on XmlException {
    return null;
  }
}

/// 去掉 XML 声明、注释、DOCTYPE 后仍剩下的内容。
String _stripPreamble(String preamble) {
  var value = preamble;
  final patterns = <RegExp>[
    RegExp(r'<\?[\s\S]*?\?>'),
    RegExp(r'<!--[\s\S]*?-->'),
    RegExp(r'<!DOCTYPE[^>]*>', caseSensitive: false),
  ];
  for (final pattern in patterns) {
    value = value.replaceAll(pattern, '');
  }
  return value.trim();
}

/// 根节点至少要有 `viewBox` 或者一对可解析的宽高，否则 flutter_svg 画不出尺寸。
bool _hasUsableSize(XmlElement root) {
  final viewBox = root.getAttribute('viewBox');
  if (viewBox != null && viewBox.trim().isNotEmpty) return true;
  final width = _lengthOf(root.getAttribute('width'));
  final height = _lengthOf(root.getAttribute('height'));
  return width != null && height != null;
}

double? _lengthOf(String? raw) {
  if (raw == null) return null;
  final match = RegExp(
    r'^\s*(\d+(?:\.\d+)?)\s*(?:px)?\s*$',
    caseSensitive: false,
  ).firstMatch(raw);
  if (match == null) return null;
  final value = double.tryParse(match.group(1)!);
  if (value == null || value <= 0) return null;
  return value;
}

void _sanitizeChildren(XmlElement element, int depth, _ElementCounter counter) {
  if (depth >= kMaxSvgDepth) {
    element.children.clear();
    return;
  }
  for (final child in element.children.toList(growable: false)) {
    if (child is XmlElement) {
      counter.count += 1;
      if (counter.count > kMaxSvgElements) {
        child.remove();
        continue;
      }
      final name = child.name.local.toLowerCase();
      if (_forbiddenElements.contains(name)) {
        child.remove();
        continue;
      }
      if (name == 'style') {
        if (_hasUnsafeCss(child.innerText)) {
          child.remove();
        }
        continue;
      }
      if (_animationElements.contains(name) &&
          (child.getAttribute('attributeName') ?? '')
              .trim()
              .toLowerCase()
              .startsWith('on')) {
        child.remove();
        continue;
      }
      _sanitizeAttributes(child, name);
      if (_linkElements.contains(name)) {
        child.remove();
        continue;
      }
      if ((name == 'use' || name == 'image') && !_hasHref(child)) {
        child.remove();
        continue;
      }
      _sanitizeChildren(child, depth + 1, counter);
      continue;
    }
    // 注释、CDATA、处理指令都不进入渲染树：CDATA 可以藏脚本，处理指令可以
    // 引用外部样式表。
    if (child is XmlCDATA || child is XmlComment || child is XmlProcessing) {
      child.remove();
    }
  }
}

void _sanitizeAttributes(XmlElement element, String elementName) {
  for (final attribute in element.attributes.toList(growable: false)) {
    final local = attribute.name.local.toLowerCase();
    final value = attribute.value;
    if (RegExp(r'^on[a-z]+$').hasMatch(local)) {
      attribute.remove();
      continue;
    }
    if (_looksLikeScriptUrl(value)) {
      attribute.remove();
      continue;
    }
    if (local == 'href' || local == 'src') {
      if (!_isAllowedReference(elementName, value)) attribute.remove();
      continue;
    }
    if (local == 'style' && _hasUnsafeCss(value)) {
      attribute.remove();
    }
  }
}

bool _hasHref(XmlElement element) {
  return element.attributes.any(
    (attribute) => attribute.name.local.toLowerCase() == 'href',
  );
}

/// 只允许文档内引用；`<image>` 额外允许位图 data URI。
bool _isAllowedReference(String elementName, String value) {
  final target = value.trim();
  if (target.isEmpty) return false;
  if (target.startsWith('#')) return true;
  if (elementName == 'image' &&
      RegExp(
        r'^data:image/(?:png|jpe?g|gif|webp);',
        caseSensitive: false,
      ).hasMatch(target)) {
    return true;
  }
  return false;
}

bool _looksLikeScriptUrl(String value) {
  final normalized = value
      .replaceAll(RegExp(r'[\s\u0000-\u001F]+'), '')
      .toLowerCase();
  return normalized.contains('javascript:') ||
      normalized.contains('vbscript:') ||
      normalized.contains('data:text/html');
}

/// 样式里出现 `@import` 或非 `#fragment` 的 `url(...)` 时视为外部引用。
bool _hasUnsafeCss(String css) {
  final lower = css.toLowerCase();
  if (lower.contains('@import')) return true;
  for (final match in RegExp(
    r'''url\(\s*(['"]?)([^)'"]*)\1\s*\)''',
  ).allMatches(lower)) {
    final target = match.group(2)?.trim() ?? '';
    if (target.isNotEmpty && !target.startsWith('#')) return true;
  }
  return false;
}

class _ElementCounter {
  int count = 0;
}
