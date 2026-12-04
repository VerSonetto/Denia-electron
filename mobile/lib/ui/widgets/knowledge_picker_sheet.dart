import 'dart:async';

import 'package:material_ui/material_ui.dart';

import '../../core/errors.dart';
import '../../models/knowledge.dart';
import '../../theme.dart';

class KnowledgePickerResult {
  const KnowledgePickerResult({required this.selectedIds, this.manage = false});

  final Set<String> selectedIds;
  final bool manage;
}

Future<KnowledgePickerResult?> showKnowledgePicker(
  BuildContext context, {
  required List<KnowledgeBase> bases,
  required Set<String> selectedIds,
  required Future<List<KnowledgeBase>> Function() reload,
}) {
  return showModalBottomSheet<KnowledgePickerResult>(
    context: context,
    showDragHandle: true,
    isScrollControlled: true,
    useSafeArea: true,
    constraints: const BoxConstraints(maxWidth: 640),
    builder: (_) => KnowledgePickerSheet(
      initialBases: bases,
      selectedIds: selectedIds,
      reload: reload,
    ),
  );
}

class KnowledgePickerSheet extends StatefulWidget {
  const KnowledgePickerSheet({
    super.key,
    required this.initialBases,
    required this.selectedIds,
    required this.reload,
  });

  final List<KnowledgeBase> initialBases;
  final Set<String> selectedIds;
  final Future<List<KnowledgeBase>> Function() reload;

  @override
  State<KnowledgePickerSheet> createState() => _KnowledgePickerSheetState();
}

class _KnowledgePickerSheetState extends State<KnowledgePickerSheet> {
  late List<KnowledgeBase> _bases = widget.initialBases;
  late final Set<String> _selected = {
    for (final id in widget.selectedIds)
      if (widget.initialBases.any((base) => base.id == id)) id,
  };
  bool _loading = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    if (_bases.isEmpty) unawaited(_load());
  }

  Future<void> _load() async {
    if (_loading) return;
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final bases = await widget.reload();
      if (!mounted) return;
      setState(() {
        _bases = bases;
        _selected.removeWhere((id) => !bases.any((base) => base.id == id));
      });
    } catch (error) {
      if (!mounted) return;
      setState(() => _error = describeFailure(error));
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  void _manage() {
    Navigator.pop(
      context,
      KnowledgePickerResult(selectedIds: {..._selected}, manage: true),
    );
  }

  void _done() {
    Navigator.pop(context, KnowledgePickerResult(selectedIds: {..._selected}));
  }

  @override
  Widget build(BuildContext context) {
    return SafeArea(
      top: false,
      child: SizedBox(
        height: MediaQuery.sizeOf(context).height * 0.62,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(20, 2, 12, 8),
              child: Row(
                children: [
                  const Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          '选择知识库',
                          style: TextStyle(
                            fontSize: 17,
                            fontWeight: FontWeight.w600,
                          ),
                        ),
                        SizedBox(height: 3),
                        Text(
                          '本轮对话会检索所选知识库；命中的原文片段会作为上下文发送给当前模型。',
                          style: TextStyle(fontSize: 11.5),
                        ),
                      ],
                    ),
                  ),
                  IconButton(
                    tooltip: '关闭',
                    onPressed: () => Navigator.pop(context),
                    icon: const Icon(Icons.close_rounded, size: 20),
                  ),
                ],
              ),
            ),
            Expanded(
              child: _loading
                  ? const Center(
                      child: SizedBox(
                        width: 22,
                        height: 22,
                        child: CircularProgressIndicator(strokeWidth: 2),
                      ),
                    )
                  : _error != null
                  ? Center(
                      child: Padding(
                        padding: const EdgeInsets.all(24),
                        child: Column(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            Text(
                              _error!,
                              textAlign: TextAlign.center,
                              style: TextStyle(
                                fontSize: 12.5,
                                color: context.deniaDanger,
                              ),
                            ),
                            const SizedBox(height: 10),
                            TextButton(
                              onPressed: _load,
                              child: const Text('重试'),
                            ),
                          ],
                        ),
                      ),
                    )
                  : _bases.isEmpty
                  ? Center(
                      child: Padding(
                        padding: const EdgeInsets.all(24),
                        child: Column(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            Icon(
                              Icons.menu_book_outlined,
                              size: 38,
                              color: context.deniaTertiary,
                            ),
                            const SizedBox(height: 10),
                            const Text(
                              '还没有知识库',
                              style: TextStyle(
                                fontSize: 15,
                                fontWeight: FontWeight.w600,
                              ),
                            ),
                            const SizedBox(height: 6),
                            Text(
                              '先创建知识库并导入 Markdown 或网页。',
                              textAlign: TextAlign.center,
                              style: TextStyle(
                                fontSize: 12.5,
                                height: 1.5,
                                color: context.deniaMuted,
                              ),
                            ),
                            const SizedBox(height: 14),
                            FilledButton(
                              onPressed: _manage,
                              child: const Text('去创建'),
                            ),
                          ],
                        ),
                      ),
                    )
                  : ListView(
                      padding: const EdgeInsets.fromLTRB(12, 0, 12, 8),
                      children: [
                        for (final base in _bases)
                          Padding(
                            padding: const EdgeInsets.only(bottom: 6),
                            child: Material(
                              color: context.deniaRaised,
                              borderRadius: BorderRadius.circular(14),
                              clipBehavior: Clip.antiAlias,
                              child: CheckboxListTile(
                                value: _selected.contains(base.id),
                                onChanged: (checked) {
                                  setState(() {
                                    if (checked == true) {
                                      _selected.add(base.id);
                                    } else {
                                      _selected.remove(base.id);
                                    }
                                  });
                                },
                                controlAffinity:
                                    ListTileControlAffinity.leading,
                                contentPadding: const EdgeInsets.symmetric(
                                  horizontal: 10,
                                  vertical: 2,
                                ),
                                title: Text(
                                  base.name,
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                  style: const TextStyle(
                                    fontSize: 14,
                                    fontWeight: FontWeight.w500,
                                  ),
                                ),
                                subtitle: Text(
                                  '${base.documentCount} 篇文档 · ${base.chunkCount} 个片段',
                                  style: TextStyle(
                                    fontSize: 11,
                                    color: context.deniaMuted,
                                  ),
                                ),
                              ),
                            ),
                          ),
                      ],
                    ),
            ),
            SafeArea(
              top: false,
              minimum: const EdgeInsets.fromLTRB(16, 6, 16, 12),
              child: Row(
                children: [
                  Expanded(
                    child: TextButton.icon(
                      onPressed: _manage,
                      icon: const Icon(Icons.settings_outlined, size: 17),
                      label: const Text(
                        '管理知识库',
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                      ),
                    ),
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: FilledButton(
                      onPressed: _done,
                      child: Text(
                        _selected.isEmpty
                            ? '不使用知识库'
                            : '使用 ${_selected.length} 个',
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}
