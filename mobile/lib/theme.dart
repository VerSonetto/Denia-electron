import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

/// Denia Mobile — Native Monochrome Fluid System.
///
/// Directly inherits Denia Desktop's foundation tokens (`foundation.css`):
/// `#090909` pure obsidian / `#FDFCF9` porcelain ground, `#FFFFFF` / `#0A0A0A`
/// solid monochrome primary, ultra-low-alpha hairlines (`6%`–`10%`), three-step
/// font weights (`400` / `500` / `600`), and functional color reserved strictly
/// for status, context triad, and reasoning-effort rank meters.
class DeniaTheme {
  // —— Dark (`foundation.css :root`) ——
  static const Color darkBg = Color(0xFF090909);
  static const Color darkBgDeep = Color(0xFF090909);
  static const Color darkLayer1 = Color(0xFF111111);
  static const Color darkLayer2 = Color(0xFF161616);
  static const Color darkLayer3 = Color(0xFF1C1C1C);
  static const Color darkBubble = Color(0xFF1A1A1A);
  static const Color darkCode = Color(0xFF0D0D0D);
  static const Color darkBorderL1 = Color(0x0FFFFFFF); // 6%
  static const Color darkBorderL2 = Color(0x1AFFFFFF); // 10%
  static const Color darkBorderL3 = Color(0x29FFFFFF); // 16%
  static const Color darkText = Color(0xFFF5F5F5);
  static const Color darkSecondary = Color(0xFFA3A3A3);
  static const Color darkTertiary = Color(0xFF737373);
  static const Color darkCaption = Color(0xFF525252);

  // —— Light (`foundation.css [data-theme='light']`) ——
  static const Color lightBg = Color(0xFFFDFCF9);
  static const Color lightBgDeep = Color(0xFFF6F5F2);
  static const Color lightLayer1 = Color(0xFFFFFFFF);
  static const Color lightLayer2 = Color(0xFFFAF9F6);
  static const Color lightLayer3 = Color(0xFFF3F2EE);
  static const Color lightBubble = Color(0xFFF3F2EE);
  static const Color lightCode = Color(0xFFFAF9F6);
  static const Color lightBorderL1 = Color(0x0F000000); // 6%
  static const Color lightBorderL2 = Color(0x1A000000); // 10%
  static const Color lightBorderL3 = Color(0x24000000); // 14%
  static const Color lightText = Color(0xFF0A0A0A);
  static const Color lightSecondary = Color(0xFF525252);
  static const Color lightTertiary = Color(0xFF737373);
  static const Color lightCaption = Color(0xFFA3A3A3);

  // —— Composer & Control Surfaces ——
  static const Color darkInput = Color(0xFF131314);
  static const Color darkInputSelector = Color(0xFF1E1E20);
  static const Color lightInput = Color(0xFFFFFFFF);
  static const Color lightInputSelector = Color(0xFFF3F2EE);

  // —— Hero Ambient Glow (`conversation.css:370`) ——
  static const Color heroGlow = Color(0xFF6187D8);

  static ThemeData dark() {
    final scheme =
        ColorScheme.fromSeed(
          seedColor: Colors.white,
          brightness: Brightness.dark,
        ).copyWith(
          primary: Colors.white,
          onPrimary: darkBg,
          secondary: darkSecondary,
          onSecondary: darkBg,
          surface: darkLayer1,
          onSurface: darkText,
          surfaceContainerHighest: darkLayer3,
          outline: darkBorderL3,
          outlineVariant: darkBorderL2,
          error: const Color(0xFFFF9C9C),
          onError: darkBg,
        );
    return _base(scheme, darkBg, darkLayer1, darkLayer2, darkBorderL2);
  }

  static ThemeData light() {
    final scheme =
        ColorScheme.fromSeed(
          seedColor: Colors.black,
          brightness: Brightness.light,
        ).copyWith(
          primary: lightText,
          onPrimary: Colors.white,
          secondary: lightSecondary,
          onSecondary: Colors.white,
          surface: lightLayer1,
          onSurface: lightText,
          surfaceContainerHighest: lightLayer3,
          outline: lightBorderL3,
          outlineVariant: lightBorderL2,
          error: const Color(0xFFB93A3A),
          onError: Colors.white,
        );
    return _base(scheme, lightBg, lightLayer1, lightLayer2, lightBorderL2);
  }

  static ThemeData _base(
    ColorScheme scheme,
    Color background,
    Color surface,
    Color modalSurface,
    Color border,
  ) {
    final base = ThemeData(
      useMaterial3: true,
      colorScheme: scheme,
      scaffoldBackgroundColor: background,
      canvasColor: background,
      splashFactory: InkSparkle.splashFactory,
    );
    return base.copyWith(
      textTheme: base.textTheme.apply(
        bodyColor: scheme.onSurface,
        displayColor: scheme.onSurface,
      ),
      dividerColor: border,
      appBarTheme: AppBarTheme(
        backgroundColor: background,
        foregroundColor: scheme.onSurface,
        elevation: 0,
        scrolledUnderElevation: 0,
        centerTitle: false,
        surfaceTintColor: Colors.transparent,
        titleTextStyle: TextStyle(
          color: scheme.onSurface,
          fontSize: 17,
          fontWeight: FontWeight.w600,
          letterSpacing: -0.2,
        ),
      ),
      cardTheme: CardThemeData(
        color: surface,
        elevation: 0,
        margin: EdgeInsets.zero,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(18),
          side: BorderSide(color: border, width: 0.8),
        ),
      ),
      dialogTheme: DialogThemeData(
        backgroundColor: modalSurface,
        surfaceTintColor: Colors.transparent,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(20),
          side: BorderSide(color: border, width: 0.8),
        ),
      ),
      bottomSheetTheme: BottomSheetThemeData(
        backgroundColor: modalSurface,
        surfaceTintColor: Colors.transparent,
        modalBackgroundColor: modalSurface,
        dragHandleColor: scheme.onSurface.withValues(alpha: 0.2),
        dragHandleSize: const Size(36, 4),
        shape: RoundedRectangleBorder(
          borderRadius: const BorderRadius.vertical(top: Radius.circular(24)),
          side: BorderSide(color: border, width: 0.8),
        ),
      ),
      snackBarTheme: SnackBarThemeData(
        backgroundColor: scheme.brightness == Brightness.dark
            ? const Color(0xFF1F1F22)
            : const Color(0xFF171717),
        contentTextStyle: const TextStyle(
          color: Color(0xFFF5F5F5),
          fontSize: 13,
          fontWeight: FontWeight.w500,
        ),
        behavior: SnackBarBehavior.floating,
        elevation: 0,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(999),
          side: BorderSide(color: Colors.white.withValues(alpha: 0.08)),
        ),
      ),
      inputDecorationTheme: InputDecorationTheme(
        filled: true,
        fillColor: scheme.brightness == Brightness.dark
            ? darkLayer2
            : lightLayer3,
        contentPadding: const EdgeInsets.symmetric(
          horizontal: 15,
          vertical: 13,
        ),
        border: OutlineInputBorder(
          borderRadius: BorderRadius.circular(14),
          borderSide: BorderSide(color: border, width: 0.8),
        ),
        enabledBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(14),
          borderSide: BorderSide(color: border, width: 0.8),
        ),
        focusedBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(14),
          borderSide: BorderSide(
            color: scheme.onSurface.withValues(alpha: 0.36),
            width: 1,
          ),
        ),
        labelStyle: TextStyle(
          fontSize: 13,
          color: scheme.onSurface.withValues(alpha: 0.58),
        ),
        helperStyle: TextStyle(
          fontSize: 11.5,
          color: scheme.onSurface.withValues(alpha: 0.42),
        ),
        hintStyle: TextStyle(color: scheme.onSurface.withValues(alpha: 0.36)),
      ),
      filledButtonTheme: FilledButtonThemeData(
        style: FilledButton.styleFrom(
          backgroundColor: scheme.primary,
          foregroundColor: scheme.onPrimary,
          disabledBackgroundColor: scheme.onSurface.withValues(alpha: 0.08),
          disabledForegroundColor: scheme.onSurface.withValues(alpha: 0.32),
          minimumSize: const Size(0, 46),
          elevation: 0,
          textStyle: const TextStyle(
            fontSize: 14.5,
            fontWeight: FontWeight.w600,
            letterSpacing: -0.1,
          ),
          shape: const StadiumBorder(),
        ),
      ),
      outlinedButtonTheme: OutlinedButtonThemeData(
        style: OutlinedButton.styleFrom(
          foregroundColor: scheme.onSurface,
          backgroundColor: Colors.transparent,
          minimumSize: const Size(0, 44),
          side: BorderSide(color: border, width: 0.8),
          textStyle: const TextStyle(
            fontSize: 14,
            fontWeight: FontWeight.w500,
            letterSpacing: -0.1,
          ),
          shape: const StadiumBorder(),
        ),
      ),
      textButtonTheme: TextButtonThemeData(
        style: TextButton.styleFrom(
          foregroundColor: scheme.onSurface,
          textStyle: const TextStyle(
            fontSize: 13,
            fontWeight: FontWeight.w500,
          ),
          shape: const StadiumBorder(),
        ),
      ),
      progressIndicatorTheme: ProgressIndicatorThemeData(
        color: scheme.onSurface,
      ),
      listTileTheme: ListTileThemeData(
        iconColor: scheme.onSurface.withValues(alpha: 0.68),
        textColor: scheme.onSurface,
      ),
    );
  }
}

extension DeniaContextColors on BuildContext {
  bool get isDark => Theme.of(this).brightness == Brightness.dark;
  ColorScheme get scheme => Theme.of(this).colorScheme;
  Color get deniaBg => Theme.of(this).scaffoldBackgroundColor;
  Color get deniaBgDeep =>
      isDark ? DeniaTheme.darkBgDeep : DeniaTheme.lightBgDeep;
  Color get deniaSurface =>
      isDark ? DeniaTheme.darkLayer1 : DeniaTheme.lightLayer1;
  Color get deniaLayer2 =>
      isDark ? DeniaTheme.darkLayer2 : DeniaTheme.lightLayer2;
  Color get deniaRaised =>
      isDark ? DeniaTheme.darkLayer3 : DeniaTheme.lightLayer3;
  Color get deniaBubble =>
      isDark ? DeniaTheme.darkBubble : DeniaTheme.lightBubble;
  Color get deniaCodeBg => isDark ? DeniaTheme.darkCode : DeniaTheme.lightCode;

  Color get deniaBorderSubtle =>
      isDark ? DeniaTheme.darkBorderL1 : DeniaTheme.lightBorderL1;
  Color get deniaBorder =>
      isDark ? DeniaTheme.darkBorderL2 : DeniaTheme.lightBorderL2;
  Color get deniaBorderStrong =>
      isDark ? DeniaTheme.darkBorderL3 : DeniaTheme.lightBorderL3;

  Color get deniaText => scheme.onSurface;
  Color get deniaMuted =>
      isDark ? DeniaTheme.darkSecondary : DeniaTheme.lightSecondary;
  Color get deniaTertiary =>
      isDark ? DeniaTheme.darkTertiary : DeniaTheme.lightTertiary;
  Color get deniaFaint =>
      isDark ? DeniaTheme.darkCaption : DeniaTheme.lightCaption;

  Color get deniaHoverFill => isDark
      ? Colors.white.withValues(alpha: 0.055)
      : Colors.black.withValues(alpha: 0.045);
  Color get deniaActiveFill => isDark
      ? Colors.white.withValues(alpha: 0.09)
      : Colors.black.withValues(alpha: 0.075);

  Color get deniaDanger =>
      isDark ? const Color(0xFFFF9C9C) : const Color(0xFFB93A3A);
  Color get deniaWarning =>
      isDark ? const Color(0xFFE8C07A) : const Color(0xFF9A6A15);
  Color get deniaSuccess =>
      isDark ? const Color(0xFF8FD49A) : const Color(0xFF1F7A33);

  LinearGradient get deniaPageGradient => LinearGradient(
    begin: Alignment.topCenter,
    end: Alignment.bottomCenter,
    colors: isDark
        ? const [DeniaTheme.darkBg, DeniaTheme.darkBgDeep]
        : const [DeniaTheme.lightBg, DeniaTheme.lightBgDeep],
  );

  SystemUiOverlayStyle get deniaSystemUi =>
      (isDark ? SystemUiOverlayStyle.light : SystemUiOverlayStyle.dark)
          .copyWith(
            statusBarColor: Colors.transparent,
            systemNavigationBarColor: deniaBg,
            systemNavigationBarDividerColor: Colors.transparent,
            systemNavigationBarIconBrightness: isDark
                ? Brightness.light
                : Brightness.dark,
          );
}

/// Quiet monochrome ground with optional desktop-style `#6187D8` soft hero
/// ellipse (`conversation.css:366`). Zero grid lines, zero visual clutter.
class DeniaBackdrop extends StatelessWidget {
  const DeniaBackdrop({
    super.key,
    required this.child,
    this.heroGlow = false,
  });

  final Widget child;
  final bool heroGlow;

  @override
  Widget build(BuildContext context) {
    if (!heroGlow) {
      return ColoredBox(color: context.deniaBg, child: child);
    }
    final glowAlpha = context.isDark ? 0.085 : 0.065;
    return ColoredBox(
      color: context.deniaBg,
      child: Stack(
        fit: StackFit.expand,
        children: [
          Positioned.fill(
            child: IgnorePointer(
              child: DecoratedBox(
                decoration: BoxDecoration(
                  gradient: RadialGradient(
                    center: const Alignment(0, -0.18),
                    radius: 0.78,
                    colors: [
                      DeniaTheme.heroGlow.withValues(alpha: glowAlpha),
                      DeniaTheme.heroGlow.withValues(alpha: 0),
                    ],
                  ),
                ),
              ),
            ),
          ),
          child,
        ],
      ),
    );
  }
}

TextStyle monoStyle(
  BuildContext context, {
  double size = 12.5,
  Color? color,
  FontWeight weight = FontWeight.w400,
  double letterSpacing = 0,
}) {
  return TextStyle(
    fontFamily: 'monospace',
    fontFamilyFallback: const [
      'SF Mono',
      'JetBrains Mono',
      'Cascadia Mono',
      'Consolas',
      'Roboto Mono',
    ],
    fontSize: size,
    fontWeight: weight,
    letterSpacing: letterSpacing,
    height: 1.6,
    fontFeatures: const [FontFeature.tabularFigures()],
    color: color ?? context.deniaText.withValues(alpha: 0.88),
  );
}

/// Reasoning-effort rank colors directly from `composer.css:692-697`.
///
/// Renders the signature `3px × 13px` vertical effort meter bar next to model
/// selectors so effort is legible at a glance without adding text clutter.
class DeniaEffortMeter extends StatelessWidget {
  const DeniaEffortMeter({super.key, this.effort, this.height = 13});

  final String? effort;
  final double height;

  static int rankOf(String? id) {
    return switch (id) {
      null || '' || 'off' => 0,
      'low' => 1,
      'medium' => 2,
      'high' => 3,
      'xhigh' => 4,
      'max' => 5,
      _ => 2,
    };
  }

  @override
  Widget build(BuildContext context) {
    final rank = rankOf(effort);
    if (rank == 5) {
      return Container(
        width: 3,
        height: height,
        decoration: BoxDecoration(
          borderRadius: BorderRadius.circular(2),
          gradient: const LinearGradient(
            begin: Alignment.topCenter,
            end: Alignment.bottomCenter,
            colors: [Color(0xFF8B5CF6), Color(0xFFD946EF)],
          ),
        ),
      );
    }
    final color = switch (rank) {
      1 => const Color(0xFF4D9DFD),
      2 => const Color(0xFF2FB8A6),
      3 => const Color(0xFFE0A527),
      4 => const Color(0xFFEB7F36),
      _ => context.deniaTertiary,
    };
    return Container(
      width: 3,
      height: height,
      decoration: BoxDecoration(
        color: color,
        borderRadius: BorderRadius.circular(2),
      ),
    );
  }
}
