import 'dart:async';
import 'dart:ui' as ui;

import 'package:flutter/rendering.dart';
import 'package:material_ui/material_ui.dart';

import '../../theme.dart';

/// Keeps the dock quiet over a flat background and diffuses passing messages.
class ComposerGlass extends StatelessWidget {
  const ComposerGlass({super.key, required this.focused, required this.child});

  static const _radius = BorderRadius.all(Radius.circular(28));
  static final _blur = ui.ImageFilter.blur(
    sigmaX: 8,
    sigmaY: 8,
    tileMode: TileMode.clamp,
  );

  final bool focused;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    final dark = context.isDark;
    final highContrast = MediaQuery.highContrastOf(context);
    final tint = dark ? DeniaTheme.darkInput : DeniaTheme.lightInput;
    final rim = highContrast
        ? context.deniaText.withValues(alpha: focused ? 0.72 : 0.55)
        : focused
        ? (dark ? context.deniaBorderStrong : context.deniaBorder)
        : (dark ? context.deniaBorder : context.deniaBorderSubtle);

    return _ComposerEdgeShadow(
      enabled: !highContrast,
      dark: dark,
      pixelRatio: MediaQuery.devicePixelRatioOf(context),
      child: ClipRRect(
        borderRadius: _radius,
        child: BackdropFilter(
          enabled: !highContrast,
          filter: _blur,
          child: AnimatedContainer(
            duration: MediaQuery.disableAnimationsOf(context)
                ? Duration.zero
                : const Duration(milliseconds: 180),
            curve: Curves.easeOutCubic,
            padding: const EdgeInsets.all(7),
            decoration: BoxDecoration(
              color: highContrast
                  ? tint
                  : tint.withValues(alpha: focused ? 0.62 : 0.54),
              borderRadius: _radius,
              border: Border.all(color: rim, width: 0.8),
            ),
            child: child,
          ),
        ),
      ),
    );
  }
}

class _ComposerEdgeShadow extends SingleChildRenderObjectWidget {
  const _ComposerEdgeShadow({
    required this.enabled,
    required this.dark,
    required this.pixelRatio,
    required super.child,
  });

  final bool enabled;
  final bool dark;
  final double pixelRatio;

  @override
  _RenderComposerEdgeShadow createRenderObject(BuildContext context) =>
      _RenderComposerEdgeShadow(enabled, dark, pixelRatio);

  @override
  void updateRenderObject(
    BuildContext context,
    _RenderComposerEdgeShadow renderObject,
  ) => renderObject.update(enabled, dark, pixelRatio);
}

typedef _ShadowKey = ({Size size, Offset phase, double ratio});
typedef _ShadowRaster = ({_ShadowKey key, ui.Image image, Offset origin});

class _RenderComposerEdgeShadow extends RenderProxyBox {
  _RenderComposerEdgeShadow(this._enabled, this._dark, this._pixelRatio);

  static const _sigma = 5.0;
  static const _outset = 4 * _sigma;
  static const _settleDelay = Duration(milliseconds: 160);
  static const _maxCachedHeight = 64.0;
  static const _maxPixels = 1024 * 1024;
  static const _lightShade = LinearGradient(
    begin: Alignment.topCenter,
    end: Alignment.bottomCenter,
    colors: [Color(0x100E1016), Color(0x290E1016)],
  );
  static const _darkShade = LinearGradient(
    begin: Alignment.topCenter,
    end: Alignment.bottomCenter,
    colors: [Color(0x18000000), Color(0x56000000)],
  );

  bool _enabled;
  bool _dark;
  double _pixelRatio;
  _ShadowKey? _requested;
  _ShadowRaster? _raster;
  Timer? _timer;
  int _generation = 0;
  final _imagePaint = Paint();

  void update(bool enabled, bool dark, double pixelRatio) {
    if (_enabled == enabled && _dark == dark && _pixelRatio == pixelRatio) {
      return;
    }
    _enabled = enabled;
    _dark = dark;
    _pixelRatio = pixelRatio;
    _clear();
    markNeedsPaint();
  }

  @override
  Rect get paintBounds =>
      _enabled ? super.paintBounds.inflate(_outset) : super.paintBounds;

  @override
  void paint(PaintingContext context, Offset offset) {
    super.paint(context, offset);
    if (!_enabled || size.isEmpty) return;

    // Only the compact dock is cached. Larger, reshaping drafts keep the live shadow.
    final key = size.height <= _maxCachedHeight ? _cacheKey() : null;
    final raster = _raster;
    if (_requested != key) {
      _requested = key;
      _timer?.cancel();
      final generation = ++_generation;
      if (key != null && raster?.key != key) {
        // Use the original painter while the composer morphs or the IME moves it.
        _timer = Timer(
          _settleDelay,
          () => unawaited(_rasterize(key, generation)),
        );
      }
    }

    final canvas = context.canvas;
    if (raster != null && key == raster.key) {
      final pixels = Size(
        raster.image.width.toDouble(),
        raster.image.height.toDouble(),
      );
      canvas.drawImageRect(
        raster.image,
        Offset.zero & pixels,
        (offset + raster.origin) & (pixels / _pixelRatio),
        _imagePaint,
      );
    } else {
      canvas.save();
      canvas.translate(offset.dx, offset.dy);
      _draw(canvas, Offset.zero & size);
      canvas.restore();
    }
  }

  _ShadowKey? _cacheKey() {
    // Preserve the physical-pixel alignment of the live shadow at fractional DPR.
    final origin = MatrixUtils.getAsTranslation(getTransformTo(null));
    if (origin == null) return null;
    final physical = origin * _pixelRatio;
    if (!physical.isFinite) return null;
    return (
      size: size,
      ratio: _pixelRatio,
      phase: Offset(physical.dx % 1, physical.dy % 1),
    );
  }

  void _draw(Canvas canvas, Rect bounds) {
    // Keep the shadow outside the glass so it never muddies the moving text.
    canvas.drawRRect(
      ComposerGlass._radius.toRRect(bounds),
      Paint()
        ..shader = (_dark ? _darkShade : _lightShade).createShader(bounds)
        ..maskFilter = const MaskFilter.blur(BlurStyle.outer, _sigma),
    );
  }

  Future<void> _rasterize(_ShadowKey key, int generation) async {
    final ratio = key.ratio;
    final pad = _outset * ratio;
    final left = (key.phase.dx - pad).floor();
    final top = (key.phase.dy - pad).floor();
    final width = (key.phase.dx + key.size.width * ratio + pad).ceil() - left;
    final height = (key.phase.dy + key.size.height * ratio + pad).ceil() - top;
    if (width > 4096 || height > 4096 || width * height > _maxPixels) return;

    final recorder = ui.PictureRecorder();
    final canvas = Canvas(recorder)
      ..translate(key.phase.dx - left, key.phase.dy - top)
      ..scale(ratio);
    _draw(canvas, Offset.zero & key.size);
    final picture = recorder.endRecording();
    final ui.Image image;
    try {
      image = await picture.toImage(width, height);
    } on Exception {
      // A snapshot can fail with no GPU surface; continue drawing the live shadow.
      return;
    } finally {
      picture.dispose();
    }
    if (!attached || generation != _generation) {
      image.dispose();
      return;
    }
    _raster?.image.dispose();
    _raster = (
      key: key,
      image: image,
      origin: Offset(
        (left - key.phase.dx) / ratio,
        (top - key.phase.dy) / ratio,
      ),
    );
    markNeedsPaint();
  }

  void _clear() {
    ++_generation;
    _timer?.cancel();
    _timer = null;
    _requested = null;
    _raster?.image.dispose();
    _raster = null;
  }

  @override
  void detach() {
    _clear();
    super.detach();
  }
}
