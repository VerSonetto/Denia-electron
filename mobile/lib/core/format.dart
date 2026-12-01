String relativeTime(DateTime? time) {
  if (time == null) return '';
  final now = DateTime.now();
  final diff = now.difference(time.toLocal());
  if (diff.isNegative || diff.inMinutes < 1) return '刚刚';
  if (diff.inMinutes < 60) return '${diff.inMinutes} 分钟前';
  if (diff.inHours < 24) return '${diff.inHours} 小时前';
  if (diff.inDays < 7) return '${diff.inDays} 天前';
  final local = time.toLocal();
  if (local.year == now.year) return '${local.month} 月 ${local.day} 日';
  return '${local.year}/${local.month}/${local.day}';
}

String compactNumber(num? value) {
  if (value == null) return '';
  final number = value.toDouble();
  if (number >= 1000000) return '${(number / 1000000).toStringAsFixed(1)}m';
  if (number >= 1000) {
    return '${(number / 1000).toStringAsFixed(number >= 10000 ? 0 : 1)}k';
  }
  return number.toStringAsFixed(0);
}

/// Token count for size readings: below 1K verbatim, then K / M, keeping one
/// decimal below 100 of the scaled unit and whole numbers above it.
String formatTokens(int value) {
  String scaled(double candidate) {
    if (candidate >= 100) return candidate.round().toString();
    final tenths = (candidate * 10).round();
    return tenths % 10 == 0
        ? '${tenths ~/ 10}'
        : (tenths / 10).toStringAsFixed(1);
  }

  if (value < 1000) return value.toString();
  if (value < 1000000) {
    final text = scaled(value / 1000);
    // 999.5k and up would round to "1000k"; the next unit reads better.
    return text == '1000' ? '1M' : '${text}k';
  }
  return '${scaled(value / 1000000)}M';
}

String collapseWhitespace(String text, {int max = 90}) {
  final collapsed = text.replaceAll(RegExp(r'\s+'), ' ').trim();
  if (collapsed.length <= max) return collapsed;
  return '${collapsed.substring(0, max)}…';
}

String shortCallId(String id) => id.length <= 8 ? id : id.substring(0, 8);
