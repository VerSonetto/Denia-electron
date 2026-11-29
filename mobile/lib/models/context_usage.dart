import '../core/json.dart';

/// One slice of the context window, as reported by the host's heuristic.
enum ContextPartKey {
  systemPrompt('systemPrompt', '系统提示词'),
  metaUserContext('metaUserContext', '运行时上下文'),
  skills('skills', '技能目录'),
  systemTools('systemTools', '内置工具'),
  mcpTools('mcpTools', 'MCP 工具'),
  messages('messages', '对话消息');

  const ContextPartKey(this.wire, this.label);

  final String wire;
  final String label;

  static ContextPartKey? parse(String? raw) {
    for (final value in ContextPartKey.values) {
      if (value.wire == raw) return value;
    }
    return null;
  }
}

/// One measured or estimated part of the request surface.
class ContextPart {
  const ContextPart({
    required this.key,
    required this.label,
    required this.chars,
    required this.tokens,
  });

  final ContextPartKey key;
  final String label;
  final int chars;
  final int tokens;

  bool get isEmpty => chars <= 0 && tokens <= 0;

  static ContextPart? fromJson(Object? value) {
    final map = asMap(value);
    final key = ContextPartKey.parse(asStringOrNull(map['key']));
    if (key == null) return null;
    return ContextPart(
      key: key,
      label: key.label,
      chars: asInt(map['chars']),
      tokens: asInt(map['tokens']),
    );
  }
}

/// Context occupancy for the composer ring.
///
/// The host reports both a provider-side anchor (`pressureTokens`) and the
/// projected size of the next request (`projectedTokens`); the projection is the
/// number that matters for a reader deciding whether to compact, so it wins when
/// present. Without a window there is nothing to draw a ring against.
class ContextUsage {
  const ContextUsage({
    required this.usedTokens,
    required this.windowTokens,
    this.parts = const [],
    this.measured = false,
  });

  /// Tokens the next request is expected to carry.
  final int usedTokens;

  /// Routing capacity of the current model.
  final int windowTokens;

  /// Per-part split; empty when the host has no breakdown for this session.
  final List<ContextPart> parts;

  /// True when the split sums to the projection, i.e. the numbers agree.
  final bool measured;

  /// Occupancy 0..1, clamped: an over-capacity request still draws a full ring.
  double get ratio {
    if (windowTokens <= 0) return 0;
    final value = usedTokens / windowTokens;
    if (value <= 0) return 0;
    return value >= 1 ? 1 : value;
  }

  int get percent => (ratio * 100).round();

  /// True when the model reports no per-part split (older hosts).
  bool get hasParts => parts.isNotEmpty;

  static ContextUsage? fromJson(Object? value) {
    final root = asMap(value);
    final pressure = asMap(root['pressure']);
    final used = asIntOrNull(pressure['projectedTokens']) ??
        asIntOrNull(pressure['pressureTokens']);
    final window = asIntOrNull(pressure['contextWindow']);
    if (used == null || window == null || window <= 0) return null;

    final breakdown = asMap(root['breakdown']);
    final parts = asMapList(breakdown['parts'])
        .map(ContextPart.fromJson)
        .whereType<ContextPart>()
        .where((part) => !part.isEmpty)
        .toList(growable: false)
      ..sort((left, right) {
        final byTokens = right.tokens.compareTo(left.tokens);
        if (byTokens != 0) return byTokens;
        return left.key.index.compareTo(right.key.index);
      });

    // The split is a heuristic over the same surface; it is only trustworthy as
    // a "measured" figure when its total reproduces the projection.
    final partsTotal = parts.fold<int>(0, (sum, part) => sum + part.tokens);
    return ContextUsage(
      usedTokens: used,
      windowTokens: window,
      parts: parts,
      measured: parts.isNotEmpty && partsTotal == used,
    );
  }
}
