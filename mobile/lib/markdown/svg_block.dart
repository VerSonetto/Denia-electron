import 'package:flutter_svg/flutter_svg.dart';
import 'package:material_ui/material_ui.dart';

import '../../theme.dart';

/// 对话里的一段 SVG 图像。
///
/// 只接受净化后的标记（`sanitizeSvg` 返回非 null）：净化失败的半截标记按传入的
/// [fallback] 降级，绝不把原文交给 flutter_svg —— 它的解析器对畸形输入只会
/// 报错，而"图还没到就先空一块"比显示源码更糟。
///
/// 尺寸：宽度撑满可用宽度并在内部等比缩放，高度设上限。模型常给巨大的
/// `viewBox`，不限高会一张图占满屏幕；也不做交互缩放，聊天流的滚动不该被
/// 一张图劫持。
class SvgImageBox extends StatelessWidget {
  const SvgImageBox({
    super.key,
    required this.markup,
    this.fallback,
    this.maxHeight = 320,
  });

  /// 已净化的 SVG 标记；null 表示按 [fallback] 降级。
  final String? markup;
  final Widget? fallback;
  final double maxHeight;

  @override
  Widget build(BuildContext context) {
    final source = markup;
    if (source == null) {
      return fallback ??
          Text(
            '（图形无法渲染）',
            style: TextStyle(fontSize: 12, color: context.deniaTertiary),
          );
    }
    return Container(
      width: double.infinity,
      margin: const EdgeInsets.only(bottom: 12),
      padding: const EdgeInsets.all(10),
      decoration: BoxDecoration(
        color: context.deniaSurface,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: context.deniaBorderSubtle, width: 0.8),
      ),
      child: ConstrainedBox(
        constraints: BoxConstraints(maxHeight: maxHeight),
        child: Center(
          child: SvgPicture.string(
            source,
            fit: BoxFit.contain,
            alignment: Alignment.center,
            // 未显式着色的图形跟随正文色；填了颜色的元素不受影响。
            colorFilter: null,
            placeholderBuilder: (_) => const SizedBox.shrink(),
          ),
        ),
      ),
    );
  }
}
