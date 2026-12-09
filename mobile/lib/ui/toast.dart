import 'dart:async';

import 'package:material_ui/material_ui.dart';

import '../theme.dart';

/// 顶部浮层提示。
///
/// 为什么不用 `SnackBar`：它的位置由 `Scaffold` 决定，只能是底部（floating
/// 也是贴底），而底部正是输入框、发送键与回底按钮所在的位置 —— 键盘一弹，
/// 提示要么压住输入区，要么被键盘顶到半空。这里改成自管 `Overlay`：
///
/// * 锚定在**状态栏下方、标题栏之下**，键盘与输入区都碰不到它；
/// * 同一时刻只保留一条（新的直接替换旧的），不会堆叠成一堵墙；
/// * 显示 2.4 秒后淡出，出现/消失都走同一个 `OverlayEntry`，不占页面布局，
///   也不推动对话流。
class DeniaToast {
  DeniaToast._();

  static OverlayEntry? _entry;
  static Timer? _timer;

  /// 顶部安全区 + 标题栏高度，避免压住返回键与会话标题。
  static const double _topOffset = 8;
  static const double _barClearance = 56;

  /// 显示一条提示。
  /// @param context 任意有 `Overlay` 的上下文（页面 `context` 即可）。
  /// @param message 文案。
  /// @param error 为 true 时用错误色底，其余用中性深底。
  static void show(BuildContext context, String message, {bool error = false}) {
    final overlay = Overlay.maybeOf(context, rootOverlay: true);
    if (overlay == null) return;
    dismiss();
    final media = MediaQuery.maybeOf(context);
    final topInset = media?.viewPadding.top ?? 0;
    final top = topInset + _topOffset + _barClearance;
    final horizontal = media == null ? 16.0 : 16.0;
    final entry = OverlayEntry(
      builder: (context) => Positioned(
        top: top,
        left: horizontal,
        right: horizontal,
        child: IgnorePointer(
          child: _ToastCard(message: message, error: error),
        ),
      ),
    );
    _entry = entry;
    overlay.insert(entry);
    _timer = Timer(const Duration(milliseconds: 2400), dismiss);
  }

  /// 关闭当前提示（若有）。
  static void dismiss() {
    _timer?.cancel();
    _timer = null;
    final entry = _entry;
    _entry = null;
    if (entry == null) return;
    if (entry.mounted) entry.remove();
  }
}

class _ToastCard extends StatefulWidget {
  const _ToastCard({required this.message, required this.error});

  final String message;
  final bool error;

  @override
  State<_ToastCard> createState() => _ToastCardState();
}

class _ToastCardState extends State<_ToastCard>
    with SingleTickerProviderStateMixin {
  late final AnimationController _controller = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 180),
  )..forward();
  late final Animation<double> _fade = CurvedAnimation(
    parent: _controller,
    curve: Curves.easeOutCubic,
  );

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final surface = context.isDark
        ? const Color(0xFF1F1F22)
        : const Color(0xFF171717);
    return FadeTransition(
      opacity: _fade,
      child: SlideTransition(
        position: Tween<Offset>(
          begin: const Offset(0, -0.12),
          end: Offset.zero,
        ).animate(_fade),
        child: Center(
          child: Material(
            color: widget.error ? context.deniaDanger : surface,
            elevation: 0,
            borderRadius: BorderRadius.circular(999),
            clipBehavior: Clip.antiAlias,
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
              decoration: BoxDecoration(
                borderRadius: BorderRadius.circular(999),
                border: Border.all(
                  color: Colors.white.withValues(alpha: 0.08),
                  width: 0.8,
                ),
              ),
              child: Text(
                widget.message,
                maxLines: 3,
                overflow: TextOverflow.ellipsis,
                textAlign: TextAlign.center,
                style: TextStyle(
                  color: widget.error ? Colors.white : const Color(0xFFF5F5F5),
                  fontSize: 13,
                  fontWeight: FontWeight.w500,
                  height: 1.35,
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// 便捷入口：`showToast(context, '…')`。
void showToast(BuildContext context, String message, {bool error = false}) {
  DeniaToast.show(context, message, error: error);
}
