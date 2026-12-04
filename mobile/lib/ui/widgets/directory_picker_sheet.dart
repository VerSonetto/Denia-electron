import 'package:material_ui/material_ui.dart';

import '../../core/errors.dart';
import '../../data/api_client.dart';
import '../../models/workspace.dart';
import '../../theme.dart';

/// Browse directories on the connected desktop.
///
/// The phone cannot open the host's native picker (remote sources are denied
/// that route), so this sheet walks `/api/fs/dirs` itself and creates children
/// through `/api/fs/mkdir`. Both requests stay inside the same API surface as
/// the desktop console.
Future<String?> showDirectoryPicker(
  BuildContext context, {
  required DeniaApi api,
  String? initialPath,
}) {
  return showModalBottomSheet<String>(
    context: context,
    isScrollControlled: true,
    useSafeArea: true,
    showDragHandle: true,
    constraints: const BoxConstraints(maxWidth: 680),
    builder: (_) => DirectoryPickerSheet(api: api, initialPath: initialPath),
  );
}

class DirectoryPickerSheet extends StatefulWidget {
  const DirectoryPickerSheet({super.key, required this.api, this.initialPath});

  final DeniaApi api;
  final String? initialPath;

  @override
  State<DirectoryPickerSheet> createState() => _DirectoryPickerSheetState();
}

class _DirectoryPickerSheetState extends State<DirectoryPickerSheet> {
  final TextEditingController _manual = TextEditingController();
  final FocusNode _manualFocus = FocusNode();
  DirectoryListing? _listing;
  bool _loading = true;
  String? _error;
  bool _creating = false;
  String _requestedPath = '';

  @override
  void initState() {
    super.initState();
    _load(widget.initialPath ?? '');
  }

  @override
  void dispose() {
    _manual.dispose();
    _manualFocus.dispose();
    super.dispose();
  }

  Future<void> _load(String path) async {
    setState(() {
      _loading = true;
      _error = null;
      _requestedPath = path;
    });
    try {
      final listing = await widget.api.listDirectories(path: path);
      if (!mounted || _requestedPath != path) return;
      setState(() {
        _listing = listing;
        _loading = false;
        _manual.text = listing.path;
        _manual.selection = TextSelection(
          baseOffset: 0,
          extentOffset: listing.path.length,
        );
      });
    } catch (error) {
      if (!mounted || _requestedPath != path) return;
      setState(() {
        _loading = false;
        _error = describeFailure(error);
      });
    }
  }

  Future<void> _goManual() async {
    final path = _manual.text.trim();
    if (path.isEmpty) return;
    _manualFocus.unfocus();
    await _load(path);
  }

  Future<void> _createFolder() async {
    final listing = _listing;
    if (listing == null || listing.path.isEmpty || _creating) return;
    final name = await showDialog<String>(
      context: context,
      builder: (dialog) => _NewFolderDialog(parent: listing.path),
    );
    if (name == null || !mounted) return;
    setState(() => _creating = true);
    try {
      await widget.api.createDirectory(parent: listing.path, name: name);
      if (!mounted) return;
      await _load(listing.path);
    } catch (error) {
      if (!mounted) return;
      setState(() => _error = describeFailure(error));
    } finally {
      if (mounted) setState(() => _creating = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final listing = _listing;
    final canPick = listing != null && listing.path.isNotEmpty;
    final keyboard = MediaQuery.viewInsetsOf(context).bottom;
    return Padding(
      padding: EdgeInsets.only(bottom: keyboard),
      child: SizedBox(
        height: (MediaQuery.sizeOf(context).height - keyboard) * 0.78,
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
                          '选择电脑目录',
                          style: TextStyle(
                            fontSize: 17,
                            fontWeight: FontWeight.w600,
                          ),
                        ),
                        SizedBox(height: 3),
                        Text(
                          '目录位于已连接的桌面端，不是在手机上。',
                          style: TextStyle(fontSize: 12),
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
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 16),
              child: TextField(
                controller: _manual,
                focusNode: _manualFocus,
                textInputAction: TextInputAction.go,
                onSubmitted: (_) => _goManual(),
                style: monoStyle(context, size: 12.5),
                decoration: InputDecoration(
                  hintText: r'输入电脑路径，例如 D:\projects',
                  prefixIcon: Icon(
                    Icons.computer_rounded,
                    size: 18,
                    color: context.deniaMuted,
                  ),
                  suffixIcon: IconButton(
                    tooltip: '前往',
                    onPressed: _goManual,
                    icon: const Icon(Icons.arrow_forward_rounded, size: 18),
                  ),
                ),
              ),
            ),
            if (_error != null)
              Padding(
                padding: const EdgeInsets.fromLTRB(20, 10, 20, 0),
                child: Text(
                  _error!,
                  style: TextStyle(fontSize: 12, color: context.deniaDanger),
                ),
              ),
            const SizedBox(height: 8),
            Expanded(
              child: _loading
                  ? const Center(
                      child: SizedBox(
                        width: 22,
                        height: 22,
                        child: CircularProgressIndicator(strokeWidth: 2),
                      ),
                    )
                  : listing == null
                  ? Center(
                      child: TextButton(
                        onPressed: () => _load(''),
                        child: const Text('重新加载'),
                      ),
                    )
                  : _DirectoryList(
                      listing: listing,
                      onOpen: (path) => _load(path),
                    ),
            ),
            SafeArea(
              top: false,
              minimum: const EdgeInsets.fromLTRB(16, 8, 16, 12),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  if (canPick) ...[
                    OutlinedButton.icon(
                      onPressed: _creating ? null : _createFolder,
                      icon: _creating
                          ? const SizedBox(
                              width: 14,
                              height: 14,
                              child: CircularProgressIndicator(
                                strokeWidth: 1.8,
                              ),
                            )
                          : const Icon(
                              Icons.create_new_folder_outlined,
                              size: 18,
                            ),
                      label: const Text('新建文件夹'),
                    ),
                    const SizedBox(height: 8),
                  ],
                  FilledButton(
                    onPressed: canPick
                        ? () => Navigator.pop(context, listing.path)
                        : null,
                    child: const Text('选择此目录'),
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

class _DirectoryList extends StatelessWidget {
  const _DirectoryList({required this.listing, required this.onOpen});

  final DirectoryListing listing;
  final ValueChanged<String> onOpen;

  @override
  Widget build(BuildContext context) {
    return ListView(
      padding: const EdgeInsets.fromLTRB(16, 0, 16, 12),
      children: [
        if (listing.parent != null)
          _DirectoryRow(
            icon: Icons.drive_file_move_outline,
            title: '上一级',
            subtitle: listing.parent!,
            onTap: () => onOpen(listing.parent!),
          ),
        if (listing.isRoot)
          Padding(
            padding: const EdgeInsets.fromLTRB(4, 6, 4, 10),
            child: Text(
              '选择磁盘或手动输入路径',
              style: TextStyle(fontSize: 12, color: context.deniaMuted),
            ),
          ),
        if (listing.entries.isEmpty)
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 28),
            child: Center(
              child: Text(
                '这个目录下没有子文件夹',
                style: TextStyle(fontSize: 13, color: context.deniaMuted),
              ),
            ),
          ),
        for (final entry in listing.entries)
          _DirectoryRow(
            icon: Icons.folder_outlined,
            title: entry.name,
            subtitle: entry.path,
            onTap: () => onOpen(entry.path),
          ),
      ],
    );
  }
}

class _DirectoryRow extends StatelessWidget {
  const _DirectoryRow({
    required this.icon,
    required this.title,
    required this.subtitle,
    required this.onTap,
  });

  final IconData icon;
  final String title;
  final String subtitle;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 6),
      child: Material(
        color: context.deniaRaised,
        borderRadius: BorderRadius.circular(14),
        clipBehavior: Clip.antiAlias,
        child: InkWell(
          onTap: onTap,
          child: Container(
            constraints: const BoxConstraints(minHeight: 54),
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 9),
            decoration: BoxDecoration(
              borderRadius: BorderRadius.circular(14),
              border: Border.all(color: context.deniaBorderSubtle, width: 0.8),
            ),
            child: Row(
              children: [
                Icon(icon, size: 19, color: context.deniaText),
                const SizedBox(width: 12),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        title,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: const TextStyle(
                          fontSize: 14,
                          fontWeight: FontWeight.w500,
                        ),
                      ),
                      const SizedBox(height: 2),
                      Text(
                        subtitle,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: monoStyle(
                          context,
                          size: 11,
                          color: context.deniaMuted,
                        ),
                      ),
                    ],
                  ),
                ),
                Icon(
                  Icons.chevron_right_rounded,
                  size: 18,
                  color: context.deniaTertiary,
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class _NewFolderDialog extends StatefulWidget {
  const _NewFolderDialog({required this.parent});

  final String parent;

  @override
  State<_NewFolderDialog> createState() => _NewFolderDialogState();
}

class _NewFolderDialogState extends State<_NewFolderDialog> {
  final TextEditingController _name = TextEditingController();
  String? _error;

  @override
  void dispose() {
    _name.dispose();
    super.dispose();
  }

  void _submit() {
    final name = _name.text.trim();
    if (name.isEmpty) {
      setState(() => _error = '请输入文件夹名称');
      return;
    }
    if (RegExp(r'[\\/:*?"<>|]').hasMatch(name) ||
        name == '.' ||
        name == '..' ||
        name.startsWith(r'$')) {
      setState(() => _error = '名称不能包含 \\ / : * ? " < > |，也不能以 \$ 开头');
      return;
    }
    Navigator.pop(context, name);
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: const Text('新建文件夹'),
      content: Padding(
        padding: EdgeInsets.only(
          bottom: MediaQuery.viewInsetsOf(context).bottom > 0 ? 0 : 8,
        ),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              widget.parent,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: monoStyle(context, size: 11, color: context.deniaMuted),
            ),
            const SizedBox(height: 12),
            TextField(
              controller: _name,
              autofocus: true,
              maxLength: 80,
              textInputAction: TextInputAction.done,
              onSubmitted: (_) => _submit(),
              decoration: InputDecoration(
                hintText: '文件夹名称',
                errorText: _error,
                counterText: '',
              ),
            ),
          ],
        ),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.pop(context),
          child: const Text('取消'),
        ),
        FilledButton(onPressed: _submit, child: const Text('创建')),
      ],
    );
  }
}
