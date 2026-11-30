import 'package:material_ui/material_ui.dart';

import '../../theme.dart';

/// Authentic Denia three-stroke broken-foot 'D' glyph (`web/src/components/deniaGlyph.ts`).
///
/// Stroke 0: Bowl ('M218 128H257C340 128 ...')
/// Stroke 1: Upper vertical stem ('M139 128H178V307L124 329...')
/// Stroke 2: Diagonal-cut broken foot ('M124 352L178 330V372...')
///
/// Can render either inside a quiet monochrome app badge ([framed] = true) or
/// as a pure frameless vector mark ([framed] = false, matching desktop hero).
class DeniaLogo extends StatelessWidget {
  const DeniaLogo({
    super.key,
    this.size = 40,
    this.radius,
    this.framed = false,
    this.color,
  });

  final double size;
  final double? radius;
  final bool framed;
  final Color? color;

  @override
  Widget build(BuildContext context) {
    if (!framed) {
      return SizedBox(
        width: size,
        height: size,
        child: CustomPaint(
          painter: _DeniaGlyphPainter(
            color: color ?? context.deniaText,
          ),
        ),
      );
    }
    final corner = radius ?? size * 0.28;
    return Container(
      width: size,
      height: size,
      decoration: BoxDecoration(
        color: context.deniaText,
        borderRadius: BorderRadius.circular(corner),
      ),
      padding: EdgeInsets.all(size * 0.16),
      child: CustomPaint(
        painter: _DeniaGlyphPainter(
          color: color ?? context.deniaBg,
        ),
      ),
    );
  }
}

/// Animated Denia work mark (`WorkIndicator.tsx`):
/// Paints a 28% ghost of the 3-stroke 'D' glyph underneath, then sequentially
/// inks [stem → bowl → broken foot], pauses, and fades on a 2.8s cycle.
class DeniaInkMark extends StatefulWidget {
  const DeniaInkMark({super.key, this.size = 18, this.color});

  final double size;
  final Color? color;

  @override
  State<DeniaInkMark> createState() => _DeniaInkMarkState();
}

class _DeniaInkMarkState extends State<DeniaInkMark>
    with SingleTickerProviderStateMixin {
  late final AnimationController _controller = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 2800),
  )..repeat();

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  static double _strokeAlpha(double t, int order) {
    final shift = (t - order * 0.045) % 1.0;
    final p = shift < 0 ? shift + 1.0 : shift;
    if (p < 0.04) return 0;
    if (p < 0.18) return ((p - 0.04) / 0.14).clamp(0.0, 1.0);
    if (p < 0.62) return 1.0;
    if (p < 0.78) return (1.0 - (p - 0.62) / 0.16).clamp(0.0, 1.0);
    return 0;
  }

  @override
  Widget build(BuildContext context) {
    final ink = widget.color ?? context.deniaText;
    return AnimatedBuilder(
      animation: _controller,
      builder: (context, _) {
        final t = _controller.value;
        return SizedBox(
          width: widget.size,
          height: widget.size,
          child: CustomPaint(
            painter: _DeniaGlyphPainter(
              color: ink.withValues(alpha: 0.26),
              inkColor: ink,
              // INK_ORDER = [1 (stem), 0 (bowl), 2 (foot)]
              bowlAlpha: _strokeAlpha(t, 1),
              stemAlpha: _strokeAlpha(t, 0),
              footAlpha: _strokeAlpha(t, 2),
            ),
          ),
        );
      },
    );
  }
}

class _DeniaGlyphPainter extends CustomPainter {
  const _DeniaGlyphPainter({
    required this.color,
    this.inkColor,
    this.bowlAlpha = 0,
    this.stemAlpha = 0,
    this.footAlpha = 0,
  });

  final Color color;
  final Color? inkColor;
  final double bowlAlpha;
  final double stemAlpha;
  final double footAlpha;

  // Normalized from the 512x512 coordinate space of `deniaGlyph.ts`
  // Bounding box of glyph: X in [124, 387] (width 263), Y in [128, 384] (height 256)
  // Center is ~(255.5, 256), span ~264.
  static Path _bowlPath() {
    return Path()
      ..moveTo(218, 128)
      ..lineTo(257, 128)
      ..cubicTo(340, 128, 387, 178, 387, 256)
      ..cubicTo(387, 334, 340, 384, 257, 384)
      ..lineTo(204, 384)
      ..lineTo(226, 330)
      ..lineTo(255, 330)
      ..cubicTo(307, 330, 333, 304, 333, 256)
      ..cubicTo(333, 208, 307, 182, 255, 182)
      ..lineTo(196, 182)
      ..close();
  }

  static Path _stemPath() {
    return Path()
      ..moveTo(139, 128)
      ..lineTo(178, 128)
      ..lineTo(178, 307)
      ..lineTo(124, 329)
      ..lineTo(124, 143)
      ..quadraticBezierTo(124, 128, 139, 128)
      ..close();
  }

  static Path _footPath() {
    return Path()
      ..moveTo(124, 352)
      ..lineTo(178, 330)
      ..lineTo(178, 372)
      ..quadraticBezierTo(178, 384, 166, 384)
      ..lineTo(136, 384)
      ..quadraticBezierTo(124, 384, 124, 372)
      ..close();
  }

  @override
  void paint(Canvas canvas, Size size) {
    final bowl = _bowlPath();
    final stem = _stemPath();
    final foot = _footPath();

    final scale = size.shortestSide / 284.0;
    canvas.save();
    canvas.translate(size.width / 2, size.height / 2);
    canvas.scale(scale, scale);
    canvas.translate(-255.5, -256.0);

    final basePaint = Paint()
      ..color = color
      ..style = PaintingStyle.fill
      ..isAntiAlias = true;
    canvas.drawPath(bowl, basePaint);
    canvas.drawPath(stem, basePaint);
    canvas.drawPath(foot, basePaint);

    final ink = inkColor;
    if (ink != null) {
      if (stemAlpha > 0) {
        canvas.drawPath(
          stem,
          Paint()..color = ink.withValues(alpha: stemAlpha),
        );
      }
      if (bowlAlpha > 0) {
        canvas.drawPath(
          bowl,
          Paint()..color = ink.withValues(alpha: bowlAlpha),
        );
      }
      if (footAlpha > 0) {
        canvas.drawPath(
          foot,
          Paint()..color = ink.withValues(alpha: footAlpha),
        );
      }
    }
    canvas.restore();
  }

  @override
  bool shouldRepaint(_DeniaGlyphPainter old) =>
      old.color != color ||
      old.inkColor != inkColor ||
      old.bowlAlpha != bowlAlpha ||
      old.stemAlpha != stemAlpha ||
      old.footAlpha != footAlpha;
}
