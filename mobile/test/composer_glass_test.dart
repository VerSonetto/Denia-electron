import 'dart:ui' show ImageByteFormat;

import 'package:denia_mobile/theme.dart';
import 'package:denia_mobile/ui/widgets/composer_glass.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

const _sampleKey = ValueKey('glass-sample');
const _sampleWidth = 320;
const _foreground = Color(0xFF287BEB);

typedef _Pixels = Color Function(int x, int y);

Future<_Pixels> _paintGlass(
  WidgetTester tester, {
  required ThemeData theme,
  bool focused = false,
  bool highContrast = false,
  bool messageBehindGlass = false,
}) async {
  await tester.pumpWidget(
    MaterialApp(
      theme: theme,
      home: Builder(
        builder: (context) => MediaQuery(
          data: MediaQuery.of(context).copyWith(highContrast: highContrast),
          child: Center(
            child: RepaintBoundary(
              key: _sampleKey,
              child: SizedBox(
                width: _sampleWidth.toDouble(),
                height: 128,
                child: Stack(
                  children: [
                    const Row(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        Expanded(child: ColoredBox(color: Colors.black)),
                        Expanded(child: ColoredBox(color: Colors.white)),
                      ],
                    ),
                    if (messageBehindGlass)
                      Positioned(
                        left: theme.brightness == Brightness.dark ? 52 : 220,
                        top: 61,
                        width: 46,
                        height: 6,
                        child: ColoredBox(color: theme.colorScheme.onSurface),
                      ),
                    Positioned.fill(
                      left: 16,
                      right: 16,
                      top: 28,
                      bottom: 28,
                      child: ComposerGlass(
                        focused: focused,
                        child: const Align(
                          alignment: Alignment.centerLeft,
                          child: SizedBox.square(
                            dimension: 12,
                            child: ColoredBox(color: _foreground),
                          ),
                        ),
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    ),
  );
  await tester.pumpAndSettle();

  return (await tester.runAsync<_Pixels>(() async {
    final boundary = tester.renderObject<RenderRepaintBoundary>(
      find.byKey(_sampleKey),
    );
    final image = await boundary.toImage();
    try {
      final bytes = (await image.toByteData(format: ImageByteFormat.rawRgba))!;
      return (x, y) {
        final i = (y * _sampleWidth + x) * 4;
        return Color.fromARGB(
          bytes.getUint8(i + 3),
          bytes.getUint8(i),
          bytes.getUint8(i + 1),
          bytes.getUint8(i + 2),
        );
      };
    } finally {
      image.dispose();
    }
  }))!;
}

void main() {
  for (final dark in [false, true]) {
    final theme = dark ? DeniaTheme.dark() : DeniaTheme.light();
    final name = dark ? 'dark' : 'light';

    testWidgets('$name glass softens the backdrop only within the frame', (
      tester,
    ) async {
      final sample = await _paintGlass(tester, theme: theme);
      double backdropSpread(_Pixels pixels) =>
          pixels(255, 64).r - pixels(65, 64).r;
      final spread = backdropSpread(sample);
      final seam = sample(165, 64).r - sample(155, 64).r;

      expect(spread, inInclusiveRange(0.34, 0.51));
      expect(seam, allOf(greaterThan(0.02), lessThan(spread / 2)));
      expect(sample(155, 5), Colors.black);
      expect(sample(165, 5), Colors.white);
      expect(sample(17, 29).r, lessThan(0.03));
      expect(sample(65, 41), sample(65, 87));
      expect(sample(29, 64), _foreground);

      final focused = await _paintGlass(tester, theme: theme, focused: true);
      expect(backdropSpread(focused), lessThan(spread));
      expect(focused(29, 64), _foreground);
    });

    testWidgets('$name glass shows the shadow of a passing line', (
      tester,
    ) async {
      final idle = await _paintGlass(tester, theme: theme);
      final passing = await _paintGlass(
        tester,
        theme: theme,
        messageBehindGlass: true,
      );
      final x = dark ? 75 : 243;
      final center = (passing(x, 64).r - idle(x, 64).r).abs();
      final fringe = (passing(x, 72).r - idle(x, 72).r).abs();

      expect(center, inInclusiveRange(0.07, 0.23));
      expect(fringe, allOf(greaterThan(0.025), lessThan(center)));
    });

    testWidgets('$name glass casts a soft shadow below its outline', (
      tester,
    ) async {
      final sample = await _paintGlass(tester, theme: theme);
      final below = 1 - sample(255, 102).r;
      final above = 1 - sample(255, 25).r;
      final away = 1 - sample(255, 116).r;

      expect(below, inInclusiveRange(0.025, 0.16));
      expect(above, lessThan(below));
      expect(away, lessThan(below / 3));
    });

    testWidgets('$name high-contrast glass uses a solid surface', (
      tester,
    ) async {
      final sample = await _paintGlass(
        tester,
        theme: theme,
        highContrast: true,
      );
      final surface = dark ? DeniaTheme.darkInput : DeniaTheme.lightInput;

      expect(
        tester.widget<BackdropFilter>(find.byType(BackdropFilter)).enabled,
        isFalse,
      );
      expect(sample(65, 64), surface);
      expect(sample(255, 64), surface);
    });
  }
}
