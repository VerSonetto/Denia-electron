import 'package:denia_mobile/ui/reveal_pumps.dart';
import 'package:denia_mobile/ui/stream_follow.dart';
import 'package:denia_mobile/ui/stream_reveal.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  group('paragraph reveal', () {
    test('reveals up to the paragraph boundary past the threshold', () {
      final text = '${'a' * kParagraphChars}\n\n下一段';
      expect(
        paragraphTarget(text, 0),
        kParagraphChars + 2,
        reason: '达标后的空行边界是整个揭示点',
      );
    });

    test('waits when there is no boundary yet', () {
      expect(paragraphTarget('a' * kParagraphChars, 0), 0);
      expect(paragraphTarget('', 0), 0);
    });

    test('does not reveal inside an unfinished fence', () {
      final fenceStart = kParagraphChars + 2;
      final fenced =
          '${'a' * kParagraphChars}\n\n```dart\nvoid main() {\n';
      expect(
        paragraphTarget(fenced, 0),
        fenceStart,
        reason: '未闭合围栏之前的内容才是安全的',
      );
    });

    test('reveals past a closed fence', () {
      // A balanced fence must not hold the reveal back: the target lands on the
      // paragraph boundary after the fence body, i.e. right at 'tail'.
      final fenced =
          '```dart\nprint(1);\n```\n\n${'a' * kParagraphChars}\n\ntail';
      expect(paragraphTarget(fenced, 0), fenced.indexOf('tail'));
    });

    test('does not reveal inside an unfinished table', () {
      final text = '${'a' * kParagraphChars}\n\n| a | b |\n| - | - |\n';
      expect(paragraphTarget(text, 0), kParagraphChars + 2);
    });

    test('flush drains the whole source', () {
      expect(paragraphTarget('a' * 10, 0, flush: true), 10);
    });
  });

  group('revealPrefix', () {
    test('never splits a surrogate pair', () {
      const text = 'ok🙂rest';
      final cut = revealPrefix(text, 3);
      expect(cut, 'ok🙂');
      expect(cut.runes.length, 3);
    });

    test('clamps to the source length', () {
      expect(revealPrefix('abc', 99), 'abc');
      expect(revealPrefix('abc', 0), '');
    });
  });

  group('paragraph pump', () {
    test('never runs ahead of its own source', () {
      final pump = ParagraphRevealPump();
      pump.update('', streaming: true, draining: false);
      expect(pump.visible, '');
      expect(pump.pending, isFalse);
    });

    test('settled text renders whole on the first update', () {
      final pump = ParagraphRevealPump();
      final text = 'a' * 900;
      pump.update(text, streaming: false, draining: true);
      expect(pump.visible, text);
      expect(pump.pending, isFalse);
    });

    test('a non-extension restarts from the top', () {
      final pump = ParagraphRevealPump();
      pump.update('old answer', streaming: true, draining: false);
      pump.update('a brand new answer', streaming: true, draining: false);
      expect(pump.visible.length, lessThan('a brand new answer'.length));
    });

    test('advances only once the interval has elapsed', () {
      final pump = ParagraphRevealPump();
      final text = '${'a' * kParagraphChars}\n\ntail';
      pump.update(text, streaming: true, draining: false);
      expect(pump.visible, '');
      expect(
        pump.tick(kRevealIntervalMs / 2, streaming: true, draining: false),
        isFalse,
        reason: '半个间隔内不推进',
      );
      expect(
        pump.tick(kRevealIntervalMs, streaming: true, draining: false),
        isTrue,
      );
      expect(pump.visible.length, kParagraphChars + 2);
    });
  });

  group('character pump', () {
    test('settled text renders whole', () {
      final pump = CharacterRevealPump();
      pump.update('reasoning', streaming: false, draining: true);
      expect(pump.visible, 'reasoning');
      expect(pump.pending, isFalse);
    });

    test('ticks forward without ever overshooting', () {
      final pump = CharacterRevealPump();
      pump.update('x' * 400, streaming: true, draining: false);
      for (var step = 0; step < 40; step += 1) {
        pump.tick(16, streaming: true, draining: false);
        expect(pump.visible.length, lessThanOrEqualTo(400));
      }
      expect(pump.visible.length, greaterThan(0));
    });

    test('slowdown from backpressure lengthens the reveal', () {
      int runWith(double scale) {
        final pump = CharacterRevealPump();
        pump.update('y' * 200, streaming: true, draining: false);
        pump.scale = scale;
        for (var step = 0; step < 12; step += 1) {
          pump.tick(16, streaming: true, draining: false);
        }
        return pump.visible.length;
      }

      expect(runWith(kBackpressureMinScale), lessThan(runWith(1)));
    });

    test('finishing the source stops reporting a speed', () {
      final pump = CharacterRevealPump();
      pump.update('abc', streaming: true, draining: false);
      for (var step = 0; step < 100 && pump.pending; step += 1) {
        pump.tick(16, streaming: true, draining: false);
      }
      expect(pump.visible, 'abc');
      pump.tick(16, streaming: true, draining: false);
      expect(pump.speedCps, 0);
    });
  });

  group('character reveal step', () {
    test('bigger backlog reveals faster', () {
      final small = queueRevealStep(backlog: 20, dtMs: 16, debt: 0);
      final large = queueRevealStep(backlog: 900, dtMs: 16, debt: 0);
      expect(large.speedCps, greaterThan(small.speedCps));
      expect(large.chars, greaterThan(small.chars));
    });

    test('an empty backlog reveals nothing', () {
      final step = queueRevealStep(backlog: 0, dtMs: 16, debt: 0.9);
      expect(step.chars, 0);
    });

    test('the fractional debt carries across frames', () {
      final first = queueRevealStep(backlog: 900, dtMs: 1, debt: 0);
      final second = queueRevealStep(
        backlog: 900,
        dtMs: 1,
        debt: first.debt,
      );
      expect(first.debt, greaterThan(0));
      expect(second.chars + first.chars, greaterThanOrEqualTo(1));
    });

    test('drain rate stays inside its window', () {
      expect(drainCpsFor(0), 0);
      expect(drainCpsFor(5), greaterThanOrEqualTo(kDrainMinCps));
      expect(drainCpsFor(100000), lessThanOrEqualTo(kDrainMaxCps));
    });
  });

  group('spring step', () {
    test('advances part of the lag, never all of it, on a large gap', () {
      final step = springStep(dtMs: 16, lagPx: 400);
      expect(step.advancePx, greaterThan(0));
      expect(step.advancePx, lessThan(400));
    });

    test('lands the last few pixels in one go', () {
      expect(springStep(dtMs: 16, lagPx: 1.5).advancePx, 1.5);
    });

    test('does not spring back when the content shrinks', () {
      final step = springStep(dtMs: 16, lagPx: 0, velocityPxPerSec: 900);
      expect(step.advancePx, 0);
      expect(step.velocityPxPerSec, 0);
    });

    test('a long stall is capped instead of teleporting', () {
      final stalled = springStep(dtMs: 300, lagPx: 600);
      final normal = springStep(dtMs: 32, lagPx: 600);
      expect(stalled.advancePx, closeTo(normal.advancePx, 0.001));
    });
  });

  group('reserve', () {
    test('idle content keeps no reserve', () {
      expect(growthReserveFor(0), 0);
      expect(growthReserveFor(kReserveIdlePxPerSec - 1), 0);
    });

    test('fast growth opens the reserve without exceeding its ceiling', () {
      expect(growthReserveFor(kReserveFullPxPerSec), kReserveMaxPx);
      expect(growthReserveFor(100000), kReserveMaxPx);
    });
  });

  group('backpressure', () {
    test('no slowdown while the viewport keeps up', () {
      expect(revealScaleFor(0, kReserveMaxPx + kLineHeightPx), 1);
    });

    test('full slowdown when the lag fills the capacity', () {
      expect(
        revealScaleFor(kReserveMaxPx + kLineHeightPx, kReserveMaxPx + kLineHeightPx),
        kBackpressureMinScale,
      );
    });

    test('is monotonic between the thresholds', () {
      const capacity = 100.0;
      var previous = 1.0;
      for (var lag = 0.0; lag <= capacity; lag += 5) {
        final scale = revealScaleFor(lag, capacity);
        expect(scale, lessThanOrEqualTo(previous + 1e-9));
        previous = scale;
      }
    });
  });

  group('last line summary', () {
    test('takes the newest non-empty line', () {
      expect(lastStreamingLine('first\n\nsecond\n'), 'second');
      expect(lastStreamingLine(''), '');
    });
  });
}
