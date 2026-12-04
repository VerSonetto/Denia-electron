import 'package:material_ui/material_ui.dart';

import '../../core/errors.dart';
import '../../models/session.dart';
import '../../state/app_controller.dart';
import '../../theme.dart';
import 'directory_picker_sheet.dart';

/// Create a workspace on the connected desktop.
///
/// A project may own several directories; leaving the list empty asks the host
/// to make a managed folder, which keeps "new workspace" usable without
/// browsing the whole desktop.
Future<ProjectRecord?> showProjectCreator(
  BuildContext context,
  AppController app,
) {
  return showModalBottomSheet<ProjectRecord>(
    context: context,
    isScrollControlled: true,
    useSafeArea: true,
    showDragHandle: true,
    constraints: const BoxConstraints(maxWidth: 680),
    builder: (_) => ProjectCreatorSheet(app: app),
  );
}

class ProjectCreatorSheet extends StatefulWidget {
  const ProjectCreatorSheet({super.key, required this.app});

  final AppController app;

  @override
  State<ProjectCreatorSheet> createState() => _ProjectCreatorSheetState();
}

class _ProjectCreatorSheetState extends State<ProjectCreatorSheet> {
  final TextEditingController _name = TextEditingController();
  final List<String> _dirs = [];
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _name.dispose();
    super.dispose();
  }

  Future<void> _addDirectory() async {
    FocusScope.of(context).unfocus();
    try {
      final api = widget.app.api;
      final path = await showDirectoryPicker(
        context,
        api: api,
        initialPath: _dirs.isEmpty ? null : _dirs.last,
      );
      if (path == null || path.trim().isEmpty || !mounted) return;
      if (_dirs.contains(path)) return;
      setState(() {
        _dirs.add(path);
        _error = null;
      });
    } catch (error) {
      if (mounted) setState(() => _error = describeFailure(error));
    }
  }

  Future<void> _create() async {
    if (_busy) return;
    final title = _name.text.trim();
    if (title.isEmpty) {
      setState(() => _error = '请填写工作区名称');
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final project = await widget.app.createProject(
        title: title,
        dirs: List.unmodifiable(_dirs),
      );
      if (mounted) Navigator.pop(context, project);
    } catch (error) {
      if (!mounted) return;
      setState(() => _error = describeFailure(error));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final managedRoot = widget.app.managedRoot;
    final fallbackName = _name.text.trim().isEmpty
        ? '工作区名称'
        : _name.text.trim();
    final keyboard = MediaQuery.viewInsetsOf(context).bottom;
    final separator = managedRoot != null && managedRoot.contains(r'\')
        ? r'\'
        : '/';
    final managedParent = managedRoot == null
        ? null
        : managedRoot.endsWith(r'\') || managedRoot.endsWith('/')
        ? managedRoot
        : '$managedRoot$separator';
    return Padding(
      padding: EdgeInsets.only(bottom: keyboard),
      child: SizedBox(
        height: (MediaQuery.sizeOf(context).height - keyboard) * 0.84,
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
                          '新建工作区',
                          style: TextStyle(
                            fontSize: 17,
                            fontWeight: FontWeight.w600,
                          ),
                        ),
                        SizedBox(height: 3),
                        Text('工作区目录位于已连接的电脑上。', style: TextStyle(fontSize: 12)),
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
              child: ListView(
                keyboardDismissBehavior:
                    ScrollViewKeyboardDismissBehavior.onDrag,
                padding: const EdgeInsets.fromLTRB(16, 0, 16, 12),
                children: [
                  TextField(
                    controller: _name,
                    autofocus: true,
                    maxLength: 80,
                    textInputAction: TextInputAction.done,
                    onChanged: (_) => setState(() {}),
                    onSubmitted: (_) => _create(),
                    decoration: const InputDecoration(
                      labelText: '工作区名称',
                      hintText: '例如：网站重构',
                      counterText: '',
                    ),
                  ),
                  const SizedBox(height: 16),
                  Row(
                    children: [
                      const Expanded(
                        child: Text(
                          '工作目录',
                          style: TextStyle(
                            fontSize: 13,
                            fontWeight: FontWeight.w600,
                          ),
                        ),
                      ),
                      if (_dirs.isNotEmpty)
                        Text(
                          '${_dirs.length} 个',
                          style: TextStyle(
                            fontSize: 12,
                            color: context.deniaMuted,
                          ),
                        ),
                    ],
                  ),
                  const SizedBox(height: 8),
                  if (_dirs.isEmpty)
                    Container(
                      padding: const EdgeInsets.all(14),
                      decoration: BoxDecoration(
                        color: context.deniaLayer2,
                        borderRadius: BorderRadius.circular(16),
                        border: Border.all(
                          color: context.deniaBorderSubtle,
                          width: 0.8,
                        ),
                      ),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            '未选择目录时，会在电脑的项目根目录下创建托管文件夹。',
                            style: TextStyle(
                              fontSize: 12.5,
                              height: 1.5,
                              color: context.deniaMuted,
                            ),
                          ),
                          if (managedParent != null) ...[
                            const SizedBox(height: 8),
                            Text(
                              '$managedParent$fallbackName',
                              maxLines: 2,
                              overflow: TextOverflow.ellipsis,
                              style: monoStyle(
                                context,
                                size: 11,
                                color: context.deniaTertiary,
                              ),
                            ),
                          ],
                        ],
                      ),
                    )
                  else
                    for (final dir in _dirs)
                      Container(
                        margin: const EdgeInsets.only(bottom: 8),
                        padding: const EdgeInsets.fromLTRB(12, 8, 6, 8),
                        decoration: BoxDecoration(
                          color: context.deniaRaised,
                          borderRadius: BorderRadius.circular(14),
                          border: Border.all(
                            color: context.deniaBorderSubtle,
                            width: 0.8,
                          ),
                        ),
                        child: Row(
                          children: [
                            Icon(
                              Icons.folder_outlined,
                              size: 18,
                              color: context.deniaText,
                            ),
                            const SizedBox(width: 10),
                            Expanded(
                              child: Text(
                                dir,
                                maxLines: 2,
                                overflow: TextOverflow.ellipsis,
                                style: monoStyle(context, size: 11.5),
                              ),
                            ),
                            IconButton(
                              tooltip: '移除目录',
                              onPressed: _busy
                                  ? null
                                  : () => setState(() => _dirs.remove(dir)),
                              icon: const Icon(Icons.close_rounded, size: 17),
                            ),
                          ],
                        ),
                      ),
                  const SizedBox(height: 4),
                  OutlinedButton.icon(
                    onPressed: _busy ? null : _addDirectory,
                    icon: const Icon(Icons.add_rounded, size: 18),
                    label: const Text('选择电脑目录'),
                  ),
                  if (_error != null) ...[
                    const SizedBox(height: 12),
                    Text(
                      _error!,
                      style: TextStyle(
                        fontSize: 12.5,
                        height: 1.5,
                        color: context.deniaDanger,
                      ),
                    ),
                  ],
                ],
              ),
            ),
            SafeArea(
              top: false,
              minimum: const EdgeInsets.fromLTRB(16, 8, 16, 12),
              child: Row(
                children: [
                  Expanded(
                    child: OutlinedButton(
                      onPressed: _busy ? null : () => Navigator.pop(context),
                      child: const Text('取消'),
                    ),
                  ),
                  const SizedBox(width: 10),
                  Expanded(
                    flex: 2,
                    child: FilledButton(
                      onPressed: _busy ? null : _create,
                      child: _busy
                          ? const SizedBox(
                              width: 18,
                              height: 18,
                              child: CircularProgressIndicator(strokeWidth: 2),
                            )
                          : const Text('创建工作区'),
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
