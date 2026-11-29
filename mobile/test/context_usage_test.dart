import 'package:denia_mobile/models/context_usage.dart';
import 'package:flutter_test/flutter_test.dart';

Map<String, Object?> _breakdown({
  int used = 20000,
  int window = 512000,
  List<Map<String, Object?>>? parts,
}) {
  return {
    'breakdown': {
      'systemTokens': 2000,
      'toolsTokens': 1000,
      'messageTokens': 17000,
      if (parts != null) 'parts': parts,
    },
    'pressure': {
      'contextWindow': window,
      'pressureTokens': used - 19,
      'projectedTokens': used,
    },
    'usage': {
      'uncachedInputTokens': 0,
      'outputTokens': 0,
      'cacheReadTokens': 0,
      'cacheWriteTokens': 0,
      'reasoningTokens': 0,
    },
  };
}

void main() {
  group('occupancy', () {
    test('prefers the projection over the provider anchor', () {
      final usage = ContextUsage.fromJson(_breakdown());
      expect(usage, isNotNull);
      // 20000 / 512000 ≈ 3.9% — the projection, not the anchor (19981).
      expect(usage!.usedTokens, 20000);
      expect(usage.windowTokens, 512000);
      expect(usage.percent, 4);
    });

    test('falls back to the anchor when no projection exists', () {
      final json = _breakdown()..['pressure'] = {'contextWindow': 1000, 'pressureTokens': 250};
      expect(ContextUsage.fromJson(json)!.usedTokens, 250);
    });

    test('renders nothing without a window', () {
      final json = _breakdown()..['pressure'] = {'projectedTokens': 500};
      expect(ContextUsage.fromJson(json), isNull);
      expect(ContextUsage.fromJson({}), isNull);
      expect(ContextUsage.fromJson({'pressure': {}}), isNull);
    });

    test('an over-capacity request clamps instead of overdrawing the ring', () {
      final usage = ContextUsage.fromJson(_breakdown(used: 600000))!;
      expect(usage.ratio, 1);
      expect(usage.percent, 100);
    });
  });

  group('parts', () {
    test('drops empty parts and sorts by size', () {
      final usage = ContextUsage.fromJson(
        _breakdown(
          parts: [
            {'key': 'systemPrompt', 'chars': 100, 'tokens': 2000},
            {'key': 'skills', 'chars': 0, 'tokens': 0},
            {'key': 'messages', 'chars': 900, 'tokens': 17000},
            {'key': 'systemTools', 'chars': 90, 'tokens': 1000},
          ],
        ),
      )!;
      expect(usage.parts.map((part) => part.key), [
        ContextPartKey.messages,
        ContextPartKey.systemPrompt,
        ContextPartKey.systemTools,
      ]);
      expect(usage.hasParts, isTrue);
    });

    test('unknown part keys are ignored rather than crashing', () {
      final usage = ContextUsage.fromJson(
        _breakdown(
          parts: [
            {'key': 'fromTheFuture', 'chars': 10, 'tokens': 10},
            {'key': 'messages', 'chars': 900, 'tokens': 17000},
          ],
        ),
      )!;
      expect(usage.parts, hasLength(1));
      expect(usage.parts.single.key, ContextPartKey.messages);
    });

    test('measured only when the split reproduces the projection', () {
      final matching = ContextUsage.fromJson(
        _breakdown(
          used: 20000,
          parts: [
            {'key': 'systemPrompt', 'chars': 1, 'tokens': 2000},
            {'key': 'messages', 'chars': 1, 'tokens': 18000},
          ],
        ),
      )!;
      expect(matching.measured, isTrue);

      final drifting = ContextUsage.fromJson(
        _breakdown(
          used: 20000,
          parts: [
            {'key': 'systemPrompt', 'chars': 1, 'tokens': 2000},
            {'key': 'messages', 'chars': 1, 'tokens': 17000},
          ],
        ),
      )!;
      expect(drifting.measured, isFalse);
    });

    test('legacy hosts without parts still produce a usable reading', () {
      final usage = ContextUsage.fromJson(_breakdown())!;
      expect(usage.hasParts, isFalse);
      expect(usage.percent, 4);
    });
  });

  group('part labels', () {
    test('every key carries a label for the sheet', () {
      for (final key in ContextPartKey.values) {
        expect(key.label.trim(), isNotEmpty);
      }
    });

    test('parsing is exact, not a prefix match', () {
      expect(ContextPartKey.parse('messages'), ContextPartKey.messages);
      expect(ContextPartKey.parse('message'), isNull);
      expect(ContextPartKey.parse(null), isNull);
    });
  });
}
