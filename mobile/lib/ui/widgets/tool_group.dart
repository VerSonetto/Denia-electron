import 'package:material_ui/material_ui.dart';

import '../../models/transcript.dart';
import '../../theme.dart';
import 'tool_card.dart';

/// Consecutive tool executions bundled into a quiet collapsible trace group.
class ToolGroupView extends StatefulWidget {
  const ToolGroupView({super.key, required this.tools});

  final List<ToolItem> tools;

  @override
  State<ToolGroupView> createState() => _ToolGroupViewState();
}

class _ToolGroupViewState extends State<ToolGroupView> {
  late bool _expanded;
  bool _touched = false;

  bool get _running => widget.tools.any((tool) => tool.isRunning);

  @override
  void initState() {
    super.initState();
    _expanded = _running;
  }

  @override
  void didUpdateWidget(ToolGroupView oldWidget) {
    super.didUpdateWidget(oldWidget);
    final wasRunning = oldWidget.tools.any((tool) => tool.isRunning);
    if (_running && !wasRunning) {
      _expanded = true;
      return;
    }
    if (!_running && wasRunning && !_touched) {
      _expanded = false;
    }
  }

  void _toggle() {
    setState(() {
      _touched = true;
      _expanded = !_expanded;
    });
  }

  @override
  Widget build(BuildContext context) {
    final names = widget.tools.map((tool) => tool.name).toList(growable: false);
    final summary = names.length <= 3
        ? names.join(' · ')
        : '${names.take(3).join(' · ')} +${names.length - 3}';
    final error = widget.tools.any((tool) => tool.result?.isError == true);

    return Padding(
      padding: const EdgeInsets.only(bottom: 7),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Material(
            color: context.deniaHoverFill,
            borderRadius: BorderRadius.circular(12),
            clipBehavior: Clip.antiAlias,
            child: InkWell(
              onTap: _toggle,
              borderRadius: BorderRadius.circular(12),
              child: Container(
                padding: const EdgeInsets.symmetric(
                  horizontal: 11,
                  vertical: 7.5,
                ),
                decoration: BoxDecoration(
                  borderRadius: BorderRadius.circular(12),
                  border: Border.all(
                    color: error
                        ? context.deniaDanger.withValues(alpha: 0.28)
                        : _running
                        ? context.deniaBorderStrong
                        : context.deniaBorderSubtle,
                    width: 0.8,
                  ),
                ),
                child: Row(
                  children: [
                    Icon(
                      Icons.layers_outlined,
                      size: 14.5,
                      color: error
                          ? context.deniaDanger
                          : _running
                          ? context.deniaText
                          : context.deniaTertiary,
                    ),
                    const SizedBox(width: 7),
                    Text(
                      '${widget.tools.length} 个工具调用',
                      style: TextStyle(
                        fontSize: 12.5,
                        fontWeight: FontWeight.w500,
                        height: 1.2,
                        color: context.deniaMuted,
                      ),
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: Text(
                        summary,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: monoStyle(
                          context,
                          size: 11,
                          color: context.deniaTertiary,
                        ).copyWith(height: 1.25),
                      ),
                    ),
                    const SizedBox(width: 8),
                    if (_running)
                      SizedBox(
                        width: 11,
                        height: 11,
                        child: CircularProgressIndicator(
                          strokeWidth: 1.5,
                          color: context.deniaText,
                        ),
                      )
                    else if (error)
                      Icon(
                        Icons.error_outline_rounded,
                        size: 14,
                        color: context.deniaDanger,
                      )
                    else
                      Icon(
                        Icons.check_rounded,
                        size: 13.5,
                        color: context.deniaTertiary,
                      ),
                    const SizedBox(width: 3),
                    AnimatedRotation(
                      turns: _expanded ? 0.5 : 0,
                      duration: const Duration(milliseconds: 180),
                      curve: Curves.easeOut,
                      child: Icon(
                        Icons.keyboard_arrow_down_rounded,
                        size: 15,
                        color: context.deniaTertiary,
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ),
          AnimatedSize(
            duration: const Duration(milliseconds: 200),
            curve: Curves.easeOut,
            alignment: Alignment.topLeft,
            child: _expanded
                ? Padding(
                    padding: const EdgeInsets.only(left: 10, top: 5, bottom: 2),
                    child: Container(
                      width: double.infinity,
                      decoration: BoxDecoration(
                        border: Border(
                          left: BorderSide(
                            color: _running
                                ? context.deniaBorderStrong
                                : context.deniaBorder,
                            width: 1.5,
                          ),
                        ),
                      ),
                      padding: const EdgeInsets.only(left: 8),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          for (final tool in widget.tools)
                            ToolCard(
                              key: ValueKey('tool:${tool.callId}'),
                              item: tool,
                            ),
                        ],
                      ),
                    ),
                  )
                : const SizedBox(width: double.infinity),
          ),
        ],
      ),
    );
  }
}
