import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import '../../theme.dart';
import 'denia_logo.dart';

class ChatSuggestion {
  const ChatSuggestion({
    required this.icon,
    required this.label,
    required this.detail,
    required this.prompt,
  });

  final IconData icon;
  final String label;
  final String detail;
  final String prompt;
}

const _suggestions = <ChatSuggestion>[
  ChatSuggestion(
    icon: Icons.account_tree_outlined,
    label: '梳理项目结构',
    detail: '总结目录模块与启动链路',
    prompt: '帮我看看当前项目：先总结目录结构、主要模块和启动方式。',
  ),
  ChatSuggestion(
    icon: Icons.science_outlined,
    label: '运行现有测试',
    detail: '执行测试套件并定位异常',
    prompt: '运行当前项目现有的测试，并告诉我结果和失败原因。',
  ),
  ChatSuggestion(
    icon: Icons.code_rounded,
    label: '拆解核心代码',
    detail: '剖析关键模块与状态流转',
    prompt: '挑当前项目最核心的一段代码，解释它解决的问题和关键流程。',
  ),
  ChatSuggestion(
    icon: Icons.checklist_rounded,
    label: '规划后续任务',
    detail: '结合仓库现状整理待办',
    prompt: '根据当前仓库状态，整理一份接下来可以执行的待办清单。',
  ),
];

/// Calm centered conversation hero evolved from Denia Desktop (`conversation.css`).
/// Selecting a starter chip populates the composer draft for immediate refinement.
class ChatEmptyState extends StatefulWidget {
  const ChatEmptyState({
    super.key,
    required this.onSuggestion,
    this.bottomInset = 168,
  });

  final ValueChanged<String> onSuggestion;

  /// Space reserved for the live composer dock. The dock grows with knowledge
  /// chips, approvals and large fonts, so the empty state takes the measured
  /// height instead of a fixed 168px guess.
  final double bottomInset;

  @override
  State<ChatEmptyState> createState() => _ChatEmptyStateState();
}

class _ChatEmptyStateState extends State<ChatEmptyState>
    with SingleTickerProviderStateMixin {
  late final AnimationController _enter = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 520),
  )..forward();

  @override
  void dispose() {
    _enter.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return LayoutBuilder(
      builder: (context, constraints) {
        return SingleChildScrollView(
          physics: const AlwaysScrollableScrollPhysics(),
          padding: EdgeInsets.fromLTRB(22, 24, 22, widget.bottomInset),
          child: ConstrainedBox(
            constraints: BoxConstraints(
              minHeight: (constraints.maxHeight - widget.bottomInset - 24)
                  .clamp(0, double.infinity),
            ),
            child: Column(
              mainAxisAlignment: MainAxisAlignment.center,
              children: [
                _Reveal(
                  controller: _enter,
                  index: 0,
                  child: const DeniaLogo(size: 46),
                ),
                const SizedBox(height: 18),
                _Reveal(
                  controller: _enter,
                  index: 1,
                  child: const Text(
                    '今天想推进什么工作？',
                    textAlign: TextAlign.center,
                    style: TextStyle(
                      fontSize: 24,
                      fontWeight: FontWeight.w600,
                      letterSpacing: -0.55,
                      height: 1.2,
                    ),
                  ),
                ),
                const SizedBox(height: 8),
                _Reveal(
                  controller: _enter,
                  index: 2,
                  child: ConstrainedBox(
                    constraints: const BoxConstraints(maxWidth: 320),
                    child: Text(
                      '指令将直达桌面端 Denia 代理，思考过程、工具调用与权限确认实时同步。',
                      textAlign: TextAlign.center,
                      style: TextStyle(
                        fontSize: 13.5,
                        height: 1.55,
                        color: context.deniaMuted,
                      ),
                    ),
                  ),
                ),
                const SizedBox(height: 28),
                _Reveal(
                  controller: _enter,
                  index: 3,
                  child: _StarterGrid(
                    suggestions: _suggestions,
                    onTap: (suggestion) {
                      HapticFeedback.lightImpact();
                      widget.onSuggestion(suggestion.prompt);
                    },
                  ),
                ),
              ],
            ),
          ),
        );
      },
    );
  }
}

class _StarterGrid extends StatelessWidget {
  const _StarterGrid({required this.suggestions, required this.onTap});

  final List<ChatSuggestion> suggestions;
  final ValueChanged<ChatSuggestion> onTap;

  @override
  Widget build(BuildContext context) {
    return LayoutBuilder(
      builder: (context, constraints) {
        final width = ((constraints.maxWidth - 10) / 2).clamp(120.0, 360.0);
        return Wrap(
          spacing: 10,
          runSpacing: 10,
          alignment: WrapAlignment.center,
          children: [
            for (final suggestion in suggestions)
              SizedBox(
                width: width,
                child: Material(
                  color: context.deniaSurface.withValues(alpha: 0.86),
                  borderRadius: BorderRadius.circular(18),
                  clipBehavior: Clip.antiAlias,
                  child: InkWell(
                    onTap: () => onTap(suggestion),
                    child: Container(
                      padding: const EdgeInsets.fromLTRB(14, 13, 14, 13),
                      decoration: BoxDecoration(
                        borderRadius: BorderRadius.circular(18),
                        border: Border.all(
                          color: context.deniaBorderSubtle,
                          width: 0.8,
                        ),
                      ),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Icon(
                            suggestion.icon,
                            size: 17,
                            color: context.deniaMuted,
                          ),
                          const SizedBox(height: 10),
                          Text(
                            suggestion.label,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: const TextStyle(
                              fontSize: 13.5,
                              fontWeight: FontWeight.w500,
                              letterSpacing: -0.1,
                            ),
                          ),
                          const SizedBox(height: 3),
                          Text(
                            suggestion.detail,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(
                              fontSize: 11.5,
                              height: 1.35,
                              color: context.deniaTertiary,
                            ),
                          ),
                        ],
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

class _Reveal extends StatelessWidget {
  const _Reveal({
    required this.controller,
    required this.index,
    required this.child,
  });

  final AnimationController controller;
  final int index;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    final start = (index * 0.08).clamp(0.0, 0.55);
    final animation = CurvedAnimation(
      parent: controller,
      curve: Interval(start, 1, curve: Curves.easeOutCubic),
    );
    return FadeTransition(
      opacity: animation,
      child: SlideTransition(
        position: Tween<Offset>(
          begin: const Offset(0, 0.035),
          end: Offset.zero,
        ).animate(animation),
        child: child,
      ),
    );
  }
}
