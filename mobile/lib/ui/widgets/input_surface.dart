import 'dart:ui' show ImageFilter;

import 'package:material_ui/material_ui.dart';

import '../../theme.dart';

/// Frosted glass `.prompt-panel` surface:
/// - When [frosted] is true (default for floating composer, session dock, and
///   approval cards), applies a real `BackdropFilter` blur (`sigma: 24`),
///   translucent obsidian/porcelain glass tint, top specular edge highlight,
///   and soft floating elevation.
/// - When [frosted] is false (for recessed inline search bars inside sheets),
///   renders a crisp solid surface without an extra blur pass.
class InputSurface extends StatelessWidget {
  const InputSurface({
    super.key,
    required this.child,
    this.radius = 28,
    this.padding = EdgeInsets.zero,
    this.focused = false,
    this.frosted = true,
    this.blurSigma = 24,
    this.fillColor,
    this.borderColor,
    this.elevated = true,
  });

  final Widget child;
  final double radius;
  final EdgeInsetsGeometry padding;
  final bool focused;
  final bool frosted;
  final double blurSigma;
  final Color? fillColor;
  final Color? borderColor;
  final bool elevated;

  @override
  Widget build(BuildContext context) {
    final dark = context.isDark;
    final rim =
        borderColor ??
        (dark
            ? Colors.white.withValues(alpha: focused ? 0.24 : 0.15)
            : Colors.black.withValues(alpha: focused ? 0.12 : 0.08));

    final shadows = elevated
        ? dark
              ? [
                  BoxShadow(
                    color: Colors.black.withValues(alpha: 0.42),
                    blurRadius: 26,
                    offset: const Offset(0, 10),
                  ),
                  BoxShadow(
                    color: Colors.black.withValues(alpha: 0.22),
                    blurRadius: 8,
                    offset: const Offset(0, 2),
                  ),
                ]
              : [
                  BoxShadow(
                    color: Colors.black.withValues(
                      alpha: focused ? 0.075 : 0.05,
                    ),
                    blurRadius: 14,
                    offset: const Offset(0, 4),
                  ),
                  BoxShadow(
                    color: Colors.black.withValues(
                      alpha: focused ? 0.055 : 0.035,
                    ),
                    blurRadius: 32,
                    spreadRadius: 1,
                    offset: const Offset(0, 8),
                  ),
                ]
        : null;

    if (!frosted) {
      final solidFill =
          fillColor ?? (dark ? DeniaTheme.darkInput : DeniaTheme.lightInput);
      return AnimatedContainer(
        duration: const Duration(milliseconds: 180),
        curve: Curves.easeOut,
        padding: padding,
        decoration: BoxDecoration(
          color: solidFill,
          borderRadius: BorderRadius.circular(radius),
          border: Border.all(color: rim, width: 0.8),
          boxShadow: shadows,
        ),
        child: child,
      );
    }

    final glassGradient = fillColor != null
        ? LinearGradient(colors: [fillColor!, fillColor!])
        : dark
        ? LinearGradient(
            begin: Alignment.topCenter,
            end: Alignment.bottomCenter,
            colors: [
              const Color(
                0xFF222226,
              ).withValues(alpha: focused ? 0.72 : 0.62),
              const Color(
                0xFF141416,
              ).withValues(alpha: focused ? 0.80 : 0.70),
            ],
          )
        : LinearGradient(
            begin: Alignment.topCenter,
            end: Alignment.bottomCenter,
            colors: [
              Colors.white.withValues(alpha: focused ? 0.82 : 0.72),
              const Color(
                0xFFF6F5F1,
              ).withValues(alpha: focused ? 0.86 : 0.78),
            ],
          );

    return DecoratedBox(
      decoration: BoxDecoration(
        borderRadius: BorderRadius.circular(radius),
        boxShadow: shadows,
      ),
      child: ClipRRect(
        borderRadius: BorderRadius.circular(radius),
        child: BackdropFilter(
          filter: ImageFilter.blur(sigmaX: blurSigma, sigmaY: blurSigma),
          child: AnimatedContainer(
            duration: const Duration(milliseconds: 180),
            curve: Curves.easeOut,
            decoration: BoxDecoration(
              gradient: glassGradient,
              borderRadius: BorderRadius.circular(radius),
              border: Border.all(color: rim, width: 0.8),
            ),
            child: CustomPaint(
              foregroundPainter: _GlassSpecularPainter(
                radius: radius,
                dark: dark,
                focused: focused,
              ),
              child: Padding(padding: padding, child: child),
            ),
          ),
        ),
      ),
    );
  }
}

/// Subtle top-edge specular highlight along the inside of the glass capsule,
/// giving frosted glass physical depth without adding visual noise.
class _GlassSpecularPainter extends CustomPainter {
  const _GlassSpecularPainter({
    required this.radius,
    required this.dark,
    required this.focused,
  });

  final double radius;
  final bool dark;
  final bool focused;

  @override
  void paint(Canvas canvas, Size size) {
    if (size.isEmpty) return;
    final rect = Offset.zero & size;
    final inset = rect.deflate(0.9);
    if (inset.width <= 0 || inset.height <= 0) return;

    final topAlpha = dark
        ? (focused ? 0.14 : 0.09)
        : (focused ? 0.75 : 0.55);
    final paint = Paint()
      ..style = PaintingStyle.stroke
      ..strokeWidth = 0.75
      ..shader = LinearGradient(
        begin: Alignment.topCenter,
        end: Alignment.bottomCenter,
        colors: [
          Colors.white.withValues(alpha: topAlpha),
          Colors.white.withValues(alpha: 0),
        ],
        stops: const [0.0, 0.42],
      ).createShader(inset);

    canvas.drawRRect(
      RRect.fromRectAndRadius(inset, Radius.circular((radius - 0.9).clamp(0, 999))),
      paint,
    );
  }

  @override
  bool shouldRepaint(_GlassSpecularPainter old) =>
      old.radius != radius || old.dark != dark || old.focused != focused;
}
