import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';
import 'package:mobile_scanner/mobile_scanner.dart';

class ScannerScreen extends StatefulWidget {
  const ScannerScreen({super.key});

  @override
  State<ScannerScreen> createState() => _ScannerScreenState();
}

class _ScannerScreenState extends State<ScannerScreen> {
  late final MobileScannerController _controller = MobileScannerController(
    detectionSpeed: DetectionSpeed.noDuplicates,
    formats: const [BarcodeFormat.qrCode],
    facing: CameraFacing.back,
  );

  bool _handled = false;
  bool _torch = false;
  String? _hint;
  DateTime _lastInvalid = DateTime.fromMillisecondsSinceEpoch(0);

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  void _onDetect(BarcodeCapture capture) {
    if (_handled) return;
    for (final barcode in capture.barcodes) {
      final value = barcode.rawValue?.trim();
      if (value == null || value.isEmpty) continue;
      if (!value.startsWith('denia://connect')) {
        if (DateTime.now().difference(_lastInvalid) >
            const Duration(seconds: 2)) {
          _lastInvalid = DateTime.now();
          if (mounted) setState(() => _hint = '这不是 Denia 配对码');
        }
        continue;
      }
      _handled = true;
      _controller.stop();
      HapticFeedback.mediumImpact();
      Navigator.of(context).pop(value);
      return;
    }
  }

  Future<void> _toggleTorch() async {
    try {
      await _controller.toggleTorch();
      if (!mounted) return;
      setState(() => _torch = !_torch);
    } catch (_) {
      if (!mounted) return;
      ScaffoldMessenger.of(context)
          .showSnackBar(const SnackBar(content: Text('这台设备没有可用的闪光灯')));
    }
  }

  @override
  Widget build(BuildContext context) {
    return AnnotatedRegion<SystemUiOverlayStyle>(
      value: SystemUiOverlayStyle.light,
      child: Scaffold(
        backgroundColor: const Color(0xFF090909),
        body: Stack(
          fit: StackFit.expand,
          children: [
            MobileScanner(
              controller: _controller,
              onDetect: _onDetect,
              errorBuilder: (context, error) => _CameraError(error: error),
            ),
            _MonochromeReticleOverlay(
              hint: _hint,
              onClose: () => Navigator.of(context).maybePop(),
              torch: _torch,
              onTorch: _toggleTorch,
            ),
          ],
        ),
      ),
    );
  }
}

class _MonochromeReticleOverlay extends StatefulWidget {
  const _MonochromeReticleOverlay({
    required this.hint,
    required this.onClose,
    required this.torch,
    required this.onTorch,
  });

  final String? hint;
  final VoidCallback onClose;
  final bool torch;
  final Future<void> Function() onTorch;

  @override
  State<_MonochromeReticleOverlay> createState() =>
      _MonochromeReticleOverlayState();
}

class _MonochromeReticleOverlayState extends State<_MonochromeReticleOverlay>
    with SingleTickerProviderStateMixin {
  late final AnimationController _scanLine = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 2400),
  )..repeat(reverse: true);

  @override
  void dispose() {
    _scanLine.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return LayoutBuilder(
      builder: (context, constraints) {
        final boxSize = (constraints.maxWidth * 0.70).clamp(210.0, 290.0);
        final top = (constraints.maxHeight - boxSize) / 2 - 12;
        final left = (constraints.maxWidth - boxSize) / 2;
        final cutout = Rect.fromLTWH(left, top, boxSize, boxSize);

        return Stack(
          fit: StackFit.expand,
          children: [
            AnimatedBuilder(
              animation: _scanLine,
              builder: (context, _) {
                return CustomPaint(
                  painter: _WhiteReticlePainter(
                    cutout: cutout,
                    scanProgress: _scanLine.value,
                  ),
                );
              },
            ),
            Positioned(
              top: 0,
              left: 0,
              right: 0,
              child: SafeArea(
                child: Padding(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 12,
                    vertical: 6,
                  ),
                  child: Row(
                    children: [
                      _CircleOverlayKey(
                        icon: Icons.close_rounded,
                        onTap: widget.onClose,
                      ),
                      const Spacer(),
                      _CircleOverlayKey(
                        icon: widget.torch
                            ? Icons.flashlight_on_rounded
                            : Icons.flashlight_off_rounded,
                        active: widget.torch,
                        onTap: widget.onTorch,
                      ),
                    ],
                  ),
                ),
              ),
            ),
            Positioned(
              top: top - 56,
              left: 24,
              right: 24,
              child: const Text(
                '扫描桌面端的配对二维码',
                textAlign: TextAlign.center,
                style: TextStyle(
                  color: Color(0xFFF5F5F5),
                  fontSize: 15.5,
                  fontWeight: FontWeight.w500,
                ),
              ),
            ),
            Positioned(
              top: top + boxSize + 24,
              left: 28,
              right: 28,
              child: Center(
                child: Container(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 14,
                    vertical: 7,
                  ),
                  decoration: BoxDecoration(
                    color: Colors.black.withValues(alpha: 0.52),
                    borderRadius: BorderRadius.circular(999),
                    border: Border.all(
                      color: Colors.white.withValues(alpha: 0.10),
                    ),
                  ),
                  child: Text(
                    widget.hint ?? '在桌面端「设置 → 远程访问」里生成二维码',
                    textAlign: TextAlign.center,
                    style: TextStyle(
                      color: widget.hint == null
                          ? Colors.white70
                          : const Color(0xFFFFB4B4),
                      fontSize: 12.5,
                      height: 1.4,
                    ),
                  ),
                ),
              ),
            ),
          ],
        );
      },
    );
  }
}

class _CircleOverlayKey extends StatelessWidget {
  const _CircleOverlayKey({
    required this.icon,
    required this.onTap,
    this.active = false,
  });

  final IconData icon;
  final VoidCallback onTap;
  final bool active;

  @override
  Widget build(BuildContext context) {
    return Material(
      color: active ? Colors.white : Colors.black.withValues(alpha: 0.45),
      shape: CircleBorder(
        side: BorderSide(
          color: active
              ? Colors.transparent
              : Colors.white.withValues(alpha: 0.14),
        ),
      ),
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: onTap,
        child: SizedBox(
          width: 40,
          height: 40,
          child: Icon(
            icon,
            size: 19,
            color: active ? const Color(0xFF090909) : Colors.white,
          ),
        ),
      ),
    );
  }
}

class _WhiteReticlePainter extends CustomPainter {
  const _WhiteReticlePainter({
    required this.cutout,
    required this.scanProgress,
  });

  final Rect cutout;
  final double scanProgress;

  @override
  void paint(Canvas canvas, Size size) {
    final full = Offset.zero & size;
    final rrect = RRect.fromRectAndRadius(cutout, const Radius.circular(24));

    final maskPath = Path()
      ..addRect(full)
      ..addRRect(rrect)
      ..fillType = PathFillType.evenOdd;
    canvas.drawPath(maskPath, Paint()..color = const Color(0xAD090909));

    canvas.drawRRect(
      rrect,
      Paint()
        ..style = PaintingStyle.stroke
        ..strokeWidth = 0.8
        ..color = Colors.white.withValues(alpha: 0.18),
    );

    const arm = 28.0;
    const r = 24.0;
    final cornerPaint = Paint()
      ..style = PaintingStyle.stroke
      ..strokeWidth = 2.6
      ..strokeCap = StrokeCap.round
      ..color = Colors.white.withValues(alpha: 0.92);

    final l = cutout.left;
    final t = cutout.top;
    final ri = cutout.right;
    final b = cutout.bottom;

    canvas.drawPath(
      Path()
        ..moveTo(l, t + arm)
        ..lineTo(l, t + r)
        ..arcToPoint(Offset(l + r, t), radius: const Radius.circular(r))
        ..lineTo(l + arm, t),
      cornerPaint,
    );
    canvas.drawPath(
      Path()
        ..moveTo(ri - arm, t)
        ..lineTo(ri - r, t)
        ..arcToPoint(Offset(ri, t + r), radius: const Radius.circular(r))
        ..lineTo(ri, t + arm),
      cornerPaint,
    );
    canvas.drawPath(
      Path()
        ..moveTo(l, b - arm)
        ..lineTo(l, b - r)
        ..arcToPoint(
          Offset(l + r, b),
          radius: const Radius.circular(r),
          clockwise: false,
        )
        ..lineTo(l + arm, b),
      cornerPaint,
    );
    canvas.drawPath(
      Path()
        ..moveTo(ri - arm, b)
        ..lineTo(ri - r, b)
        ..arcToPoint(
          Offset(ri, b - r),
          radius: const Radius.circular(r),
          clockwise: false,
        )
        ..lineTo(ri, b - arm),
      cornerPaint,
    );

    final scanY = t + 22 + (cutout.height - 44) * scanProgress;
    final lineRect = Rect.fromLTWH(l + 18, scanY, cutout.width - 36, 1.5);
    final linePaint = Paint()
      ..shader = LinearGradient(
        colors: [
          Colors.white.withValues(alpha: 0),
          Colors.white.withValues(alpha: 0.72),
          Colors.white.withValues(alpha: 0),
        ],
      ).createShader(lineRect);
    canvas.drawRect(lineRect, linePaint);
  }

  @override
  bool shouldRepaint(_WhiteReticlePainter old) =>
      old.cutout != cutout || old.scanProgress != scanProgress;
}

class _CameraError extends StatelessWidget {
  const _CameraError({required this.error});

  final MobileScannerException error;

  @override
  Widget build(BuildContext context) {
    return ColoredBox(
      color: const Color(0xFF090909),
      child: SafeArea(
        child: Center(
          child: Padding(
            padding: const EdgeInsets.all(32),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                const Icon(
                  Icons.no_photography_outlined,
                  color: Colors.white70,
                  size: 36,
                ),
                const SizedBox(height: 14),
                const Text(
                  '无法打开相机',
                  style: TextStyle(
                    color: Color(0xFFF5F5F5),
                    fontSize: 16,
                    fontWeight: FontWeight.w600,
                  ),
                ),
                const SizedBox(height: 8),
                Text(
                  error.errorCode == MobileScannerErrorCode.permissionDenied
                      ? '请在系统设置里允许 Denia 使用相机，或改用「输入配对码」。'
                      : '相机不可用：${error.errorDetails?.message ?? error.errorCode.name}',
                  textAlign: TextAlign.center,
                  style: const TextStyle(color: Colors.white70, height: 1.5),
                ),
                const SizedBox(height: 20),
                OutlinedButton(
                  onPressed: () => Navigator.of(context).maybePop(),
                  style: OutlinedButton.styleFrom(
                    foregroundColor: Colors.white,
                    side: const BorderSide(color: Colors.white24),
                  ),
                  child: const Text('返回'),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
