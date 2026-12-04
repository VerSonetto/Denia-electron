import 'dart:async';

import 'package:file_selector/file_selector.dart';
import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import '../core/errors.dart';
import '../data/api_client.dart';
import '../models/knowledge.dart';
import '../state/app_controller.dart';
import '../theme.dart';
import 'widgets/denia_logo.dart';

/// Knowledge bases live on the desktop; the phone creates, imports and reads
/// them through the same `/api/knowledge` routes as the web console.
class KnowledgeScreen extends StatefulWidget {
  const KnowledgeScreen({super.key, required this.app});

  final AppController app;

  @override
  State<KnowledgeScreen> createState() => _KnowledgeScreenState();
}

class _KnowledgeScreenState extends State<KnowledgeScreen> {
  final TextEditingController _webUrl = TextEditingController();
  List<KnowledgeBase> _bases = const [];
  List<KnowledgeDocumentSummary> _documents = const [];
  String? _selectedId;
  String? _error;
  String? _busy;
  bool _loading = true;
  bool _docsLoading = false;
  int _loadGeneration = 0;
  int _docsGeneration = 0;
  KnowledgeScope _webScope = KnowledgeScope.auto;
  Timer? _poll;
  Timer? _appRefreshTimer;
  int _revision = -1;

  KnowledgeBase? get _selected {
    final id = _selectedId;
    if (id == null) return null;
    for (final base in _bases) {
      if (base.id == id) return base;
    }
    return null;
  }

  DeniaApi get _api => widget.app.api;

  @override
  void initState() {
    super.initState();
    widget.app.addListener(_onAppChanged);
    _revision = widget.app.knowledgeRevision;
    unawaited(_loadBases());
  }

  @override
  void dispose() {
    widget.app.removeListener(_onAppChanged);
    _poll?.cancel();
    _appRefreshTimer?.cancel();
    _webUrl.dispose();
    super.dispose();
  }

  void _onAppChanged() {
    if (!mounted || widget.app.knowledgeRevision == _revision) return;
    _revision = widget.app.knowledgeRevision;
    _appRefreshTimer?.cancel();
    _appRefreshTimer = Timer(const Duration(milliseconds: 300), () {
      if (mounted) unawaited(_loadBases(silent: true));
    });
  }

  Future<void> _loadBases({bool silent = false}) async {
    final generation = ++_loadGeneration;
    if (!silent) setState(() => _loading = true);
    try {
      final bases = await _api.listKnowledgeBases();
      if (!mounted || generation != _loadGeneration) return;
      _revision = widget.app.knowledgeRevision;
      final selectedId =
          _selectedId != null && bases.any((base) => base.id == _selectedId)
          ? _selectedId
          : (bases.isEmpty ? null : bases.first.id);
      final changed = selectedId != _selectedId;
      setState(() {
        _bases = bases;
        _selectedId = selectedId;
        _loading = false;
        _error = null;
      });
      _syncPoll(bases);
      if (changed) {
        await _loadDocuments(silent: true);
      } else if (silent) {
        // A source finishing changes the document list without changing the
        // selected id; refresh it quietly on the same cadence as the bases.
        await _loadDocuments(silent: true);
      }
    } catch (error) {
      if (!mounted || generation != _loadGeneration) return;
      setState(() {
        _loading = false;
        _error = describeFailure(error);
      });
    } finally {
      if (mounted && generation == _loadGeneration) _syncPoll(_bases);
    }
  }

  void _syncPoll(List<KnowledgeBase> bases) {
    final importing = bases.any((base) => base.importing);
    if (!importing) {
      _poll?.cancel();
      _poll = null;
      return;
    }
    if (_poll != null) return;
    _poll = Timer.periodic(const Duration(milliseconds: 1500), (_) {
      if (mounted) unawaited(_loadBases(silent: true));
    });
  }

  Future<void> _loadDocuments({bool silent = false}) async {
    final base = _selected;
    final generation = ++_docsGeneration;
    if (base == null) {
      if (mounted) {
        setState(() {
          _documents = const [];
          _docsLoading = false;
        });
      }
      return;
    }
    if (!silent) setState(() => _docsLoading = true);
    try {
      final documents = await _api.listKnowledgeDocuments(base.id);
      if (!mounted || generation != _docsGeneration || _selectedId != base.id) {
        return;
      }
      setState(() {
        _documents = documents;
        _docsLoading = false;
      });
    } catch (error) {
      if (!mounted || generation != _docsGeneration) return;
      setState(() {
        _docsLoading = false;
        _error = describeFailure(error);
      });
    }
  }

  Future<void> _selectBase(String id) async {
    if (id == _selectedId) return;
    setState(() {
      _selectedId = id;
      _documents = const [];
      _docsLoading = true;
    });
    await _loadDocuments();
  }

  Future<void> _createBase() async {
    final name = await _askText(
      context,
      title: '新建知识库',
      hint: '知识库名称',
      confirm: '创建',
    );
    if (name == null || !mounted) return;
    setState(() => _busy = '正在创建…');
    try {
      final base = await _api.createKnowledgeBase(name);
      if (!mounted) return;
      setState(() => _selectedId = base.id);
      await _loadBases(silent: true);
      if (mounted) _showMessage('知识库已创建');
    } catch (error) {
      if (mounted) _showMessage(describeFailure(error), error: true);
    } finally {
      if (mounted) setState(() => _busy = null);
    }
  }

  Future<void> _renameBase() async {
    final base = _selected;
    if (base == null) return;
    final name = await _askText(
      context,
      title: '重命名知识库',
      initial: base.name,
      hint: '知识库名称',
      confirm: '保存',
    );
    if (name == null || !mounted) return;
    setState(() => _busy = '正在保存…');
    try {
      await _api.renameKnowledgeBase(base.id, name);
      await _loadBases(silent: true);
    } catch (error) {
      if (mounted) _showMessage(describeFailure(error), error: true);
    } finally {
      if (mounted) setState(() => _busy = null);
    }
  }

  Future<void> _deleteBase() async {
    final base = _selected;
    if (base == null) return;
    final confirmed = await _confirm(
      context,
      title: '删除「${base.name}」？',
      message: '知识库中的来源、文档和检索索引都会被删除，且无法恢复。',
    );
    if (confirmed != true || !mounted) return;
    setState(() => _busy = '正在删除…');
    try {
      await _api.deleteKnowledgeBase(base.id);
      if (!mounted) return;
      setState(() {
        _selectedId = null;
        _documents = const [];
      });
      await _loadBases(silent: true);
      if (mounted) _showMessage('知识库已删除');
    } catch (error) {
      if (mounted) _showMessage(describeFailure(error), error: true);
    } finally {
      if (mounted) setState(() => _busy = null);
    }
  }

  Future<void> _importMarkdown() async {
    final base = _selected;
    if (base == null || _busy != null) return;
    List<XFile> files;
    try {
      files = await openFiles(
        acceptedTypeGroups: const [
          XTypeGroup(
            label: 'Markdown',
            extensions: ['md', 'markdown', 'mdx'],
            mimeTypes: ['text/markdown', 'text/plain'],
          ),
        ],
      );
    } catch (error) {
      if (mounted) {
        _showMessage('无法打开文件选择器：${describeFailure(error)}', error: true);
      }
      return;
    }
    if (files.isEmpty || !mounted) return;

    final loaded = <KnowledgeMarkdownFile>[];
    try {
      if (files.length > kKnowledgeMaxFiles) {
        throw const FormatException('一次最多导入 100 个 Markdown 文件');
      }
      var total = 0;
      for (final file in files) {
        final length = await file.length();
        if (length > kKnowledgeFileBytes) {
          throw FormatException('文件超过 2 MB：${file.name}');
        }
        total += length;
        if (total > kKnowledgeTotalBytes) {
          throw const FormatException('本次导入合计超过 20 MB');
        }
        final text = await file.readAsString();
        loaded.add(KnowledgeMarkdownFile(name: file.name, text: text));
      }
      final batches = planKnowledgeImportBatches(loaded);
      var imported = 0;
      var failed = 0;
      final errors = <String>[];
      for (var index = 0; index < batches.length; index += 1) {
        if (!mounted) return;
        setState(() {
          _busy = '正在导入 ${index + 1}/${batches.length}…';
        });
        try {
          await _api.importKnowledgeMarkdown(base.id, batches[index].files);
          imported += batches[index].files.length;
        } catch (error) {
          failed += batches[index].files.length;
          errors.add(describeFailure(error));
        }
      }
      if (!mounted) return;
      await _loadBases(silent: true);
      if (!mounted) return;
      if (errors.isEmpty) {
        _showMessage('已开始导入 $imported 个文件');
      } else {
        _showMessage(
          '已提交 $imported 个文件，$failed 个失败：${errors.first}',
          error: true,
        );
      }
    } catch (error) {
      if (mounted) _showMessage(describeFailure(error), error: true);
    } finally {
      if (mounted) setState(() => _busy = null);
    }
  }

  Future<void> _importWeb() async {
    final base = _selected;
    if (base == null || _busy != null) return;
    final raw = _webUrl.text.trim();
    final uri = Uri.tryParse(raw);
    if (uri == null ||
        (uri.scheme != 'http' && uri.scheme != 'https') ||
        uri.host.isEmpty) {
      _showMessage('请输入完整的 http(s) 地址', error: true);
      return;
    }
    setState(() => _busy = '正在提交网页…');
    try {
      await _api.importKnowledgeWeb(base.id, raw, scope: _webScope);
      if (!mounted) return;
      _webUrl.clear();
      await _loadBases(silent: true);
      if (mounted) _showMessage('已开始抓取网页');
    } catch (error) {
      if (mounted) _showMessage(describeFailure(error), error: true);
    } finally {
      if (mounted) setState(() => _busy = null);
    }
  }

  Future<void> _sourceAction(KnowledgeSource source, String action) async {
    final base = _selected;
    if (base == null || _busy != null) return;
    if (action == 'delete') {
      final confirmed = await _confirm(
        context,
        title: '删除来源「${source.title}」？',
        message: '该来源产生的文档会从知识库中移除，其他来源不受影响。',
      );
      if (confirmed != true || !mounted) return;
    }
    setState(() {
      _busy = action == 'delete'
          ? '正在删除来源…'
          : action == 'retry'
          ? '正在重试…'
          : '正在取消…';
    });
    try {
      switch (action) {
        case 'retry':
          await _api.retryKnowledgeSource(base.id, source.id);
          break;
        case 'cancel':
          await _api.cancelKnowledgeSource(base.id, source.id);
          break;
        case 'delete':
          await _api.deleteKnowledgeSource(base.id, source.id);
          break;
      }
      if (!mounted) return;
      await _loadBases(silent: true);
    } catch (error) {
      if (mounted) _showMessage(describeFailure(error), error: true);
    } finally {
      if (mounted) setState(() => _busy = null);
    }
  }

  void _openDocument(KnowledgeDocumentSummary document) {
    final base = _selected;
    if (base == null) return;
    final DeniaApi api;
    try {
      api = _api;
    } catch (error) {
      _showMessage(describeFailure(error), error: true);
      return;
    }
    Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (_) => KnowledgeDocumentPage(
          api: api,
          baseId: base.id,
          document: document,
        ),
      ),
    );
  }

  void _showMessage(String message, {bool error = false}) {
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text(message),
        backgroundColor: error ? context.deniaDanger : null,
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    return AnnotatedRegion<SystemUiOverlayStyle>(
      value: context.deniaSystemUi,
      child: Scaffold(
        backgroundColor: Colors.transparent,
        body: DeniaBackdrop(
          child: SafeArea(
            bottom: false,
            child: Column(
              children: [
                _KnowledgeHeader(
                  busy: _busy != null,
                  onBack: () => Navigator.of(context).maybePop(),
                  onCreate: _busy == null ? _createBase : null,
                  onRefresh: () => _loadBases(silent: true),
                ),
                if (_error != null)
                  Padding(
                    padding: const EdgeInsets.fromLTRB(16, 8, 16, 0),
                    child: Material(
                      color: context.deniaDanger.withValues(alpha: 0.1),
                      borderRadius: BorderRadius.circular(12),
                      child: Padding(
                        padding: const EdgeInsets.fromLTRB(12, 8, 8, 8),
                        child: Row(
                          children: [
                            Expanded(
                              child: Text(
                                _error!,
                                style: TextStyle(
                                  fontSize: 12.5,
                                  color: context.deniaDanger,
                                ),
                              ),
                            ),
                            IconButton(
                              tooltip: '关闭',
                              onPressed: () => setState(() => _error = null),
                              icon: const Icon(Icons.close_rounded, size: 17),
                            ),
                          ],
                        ),
                      ),
                    ),
                  ),
                Expanded(child: _buildBody()),
              ],
            ),
          ),
        ),
      ),
    );
  }

  Widget _buildBody() {
    if (_loading) {
      return Center(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const DeniaInkMark(size: 26),
            const SizedBox(height: 12),
            Text(
              '正在同步知识库…',
              style: TextStyle(fontSize: 13, color: context.deniaMuted),
            ),
          ],
        ),
      );
    }
    if (_bases.isEmpty) {
      return Center(
        child: Padding(
          padding: const EdgeInsets.all(28),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(
                Icons.menu_book_outlined,
                size: 44,
                color: context.deniaTertiary,
              ),
              const SizedBox(height: 14),
              const Text(
                '还没有知识库',
                style: TextStyle(fontSize: 17, fontWeight: FontWeight.w600),
              ),
              const SizedBox(height: 8),
              Text(
                '在电脑上保存 Markdown 文档或抓取网页，之后在对话里选用。',
                textAlign: TextAlign.center,
                style: TextStyle(
                  fontSize: 13,
                  height: 1.6,
                  color: context.deniaMuted,
                ),
              ),
              const SizedBox(height: 18),
              FilledButton.icon(
                onPressed: _busy == null ? _createBase : null,
                icon: const Icon(Icons.add_rounded, size: 18),
                label: const Text('创建知识库'),
              ),
            ],
          ),
        ),
      );
    }

    final selected = _selected;
    return RefreshIndicator(
      onRefresh: () => _loadBases(silent: true),
      color: context.deniaText,
      backgroundColor: context.deniaLayer2,
      child: ListView(
        physics: const AlwaysScrollableScrollPhysics(),
        keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
        padding: EdgeInsets.fromLTRB(
          0,
          4,
          0,
          32 + MediaQuery.viewPaddingOf(context).bottom,
        ),
        children: [
          SizedBox(
            height:
                MediaQuery.textScalerOf(context).scale(44).clamp(44.0, 58.0) +
                4,
            child: ListView.separated(
              scrollDirection: Axis.horizontal,
              padding: const EdgeInsets.symmetric(horizontal: 16),
              itemCount: _bases.length,
              separatorBuilder: (_, _) => const SizedBox(width: 7),
              itemBuilder: (context, index) {
                final base = _bases[index];
                return _KnowledgeBaseChip(
                  base: base,
                  selected: base.id == _selectedId,
                  onTap: () => _selectBase(base.id),
                );
              },
            ),
          ),
          if (selected != null) ...[
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 18, 8, 0),
              child: Row(
                children: [
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          selected.name,
                          maxLines: 2,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(
                            fontSize: 22,
                            height: 1.2,
                            fontWeight: FontWeight.w600,
                            letterSpacing: -0.4,
                          ),
                        ),
                        const SizedBox(height: 4),
                        Text(
                          '${selected.documentCount} 篇文档 · ${selected.chunkCount} 个片段',
                          style: TextStyle(
                            fontSize: 12,
                            color: context.deniaMuted,
                          ),
                        ),
                      ],
                    ),
                  ),
                  PopupMenuButton<String>(
                    tooltip: '知识库操作',
                    enabled: _busy == null,
                    onSelected: (value) {
                      if (value == 'rename') unawaited(_renameBase());
                      if (value == 'delete') unawaited(_deleteBase());
                    },
                    itemBuilder: (_) => const [
                      PopupMenuItem(value: 'rename', child: Text('重命名')),
                      PopupMenuItem(value: 'delete', child: Text('删除知识库')),
                    ],
                  ),
                ],
              ),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 16, 16, 0),
              child: _ImportCard(
                icon: Icons.description_outlined,
                title: '导入 Markdown',
                hint: '从手机选择 .md / .markdown / .mdx 文件，上传到电脑索引。',
                child: FilledButton.icon(
                  onPressed: _busy == null ? _importMarkdown : null,
                  icon: const Icon(Icons.upload_file_rounded, size: 18),
                  label: Text(
                    _busy?.startsWith('正在导入') == true ? _busy! : '选择文件',
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                  ),
                ),
              ),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 10, 16, 0),
              child: _ImportCard(
                icon: Icons.public_rounded,
                title: '导入网页',
                hint: '抓取同一站点下的文档页面；跨域链接会留在原站点。',
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    TextField(
                      controller: _webUrl,
                      keyboardType: TextInputType.url,
                      textInputAction: TextInputAction.go,
                      onSubmitted: (_) => _importWeb(),
                      decoration: const InputDecoration(
                        hintText: 'https://example.com/docs',
                        isDense: true,
                      ),
                    ),
                    const SizedBox(height: 8),
                    Row(
                      children: [
                        Expanded(
                          child: Container(
                            height: 42,
                            padding: const EdgeInsets.symmetric(horizontal: 12),
                            decoration: BoxDecoration(
                              color: context.deniaLayer2,
                              borderRadius: BorderRadius.circular(12),
                              border: Border.all(
                                color: context.deniaBorderSubtle,
                                width: 0.8,
                              ),
                            ),
                            child: DropdownButtonHideUnderline(
                              child: DropdownButton<KnowledgeScope>(
                                value: _webScope,
                                isExpanded: true,
                                isDense: true,
                                dropdownColor: context.deniaLayer2,
                                items: [
                                  for (final scope in KnowledgeScope.values)
                                    DropdownMenuItem(
                                      value: scope,
                                      child: Text(
                                        scope.label,
                                        style: const TextStyle(fontSize: 12.5),
                                      ),
                                    ),
                                ],
                                onChanged: _busy == null
                                    ? (scope) {
                                        if (scope != null) {
                                          setState(() => _webScope = scope);
                                        }
                                      }
                                    : null,
                              ),
                            ),
                          ),
                        ),
                        const SizedBox(width: 8),
                        FilledButton(
                          onPressed: _busy == null ? _importWeb : null,
                          child: Text(_busy == '正在提交网页…' ? '提交中…' : '开始导入'),
                        ),
                      ],
                    ),
                  ],
                ),
              ),
            ),
            _SectionHeader(
              title: '来源',
              count: selected.sources.length,
              top: 22,
            ),
            if (selected.sources.isEmpty)
              Padding(
                padding: const EdgeInsets.fromLTRB(18, 4, 18, 0),
                child: Text(
                  '还没有来源。导入 Markdown 或网页后会在这里显示进度。',
                  style: TextStyle(
                    fontSize: 12.5,
                    height: 1.6,
                    color: context.deniaMuted,
                  ),
                ),
              )
            else
              for (final source in selected.sources)
                _SourceTile(
                  source: source,
                  busy: _busy != null,
                  onAction: (action) => _sourceAction(source, action),
                ),
            _SectionHeader(title: '文档', count: selected.documentCount, top: 20),
            if (_docsLoading)
              const Padding(
                padding: EdgeInsets.symmetric(vertical: 18),
                child: Center(
                  child: SizedBox(
                    width: 18,
                    height: 18,
                    child: CircularProgressIndicator(strokeWidth: 2),
                  ),
                ),
              )
            else if (_documents.isEmpty)
              Padding(
                padding: const EdgeInsets.fromLTRB(18, 4, 18, 0),
                child: Text(
                  '索引完成后，可以在这里按章节阅读原文。',
                  style: TextStyle(
                    fontSize: 12.5,
                    height: 1.6,
                    color: context.deniaMuted,
                  ),
                ),
              )
            else
              for (final document in _documents)
                _DocumentTile(
                  document: document,
                  onTap: () => _openDocument(document),
                ),
          ],
        ],
      ),
    );
  }
}

class _KnowledgeHeader extends StatelessWidget {
  const _KnowledgeHeader({
    required this.busy,
    required this.onBack,
    required this.onCreate,
    required this.onRefresh,
  });

  final bool busy;
  final VoidCallback onBack;
  final VoidCallback? onCreate;
  final VoidCallback onRefresh;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(8, 6, 8, 6),
      child: Row(
        children: [
          _HeaderKey(
            tooltip: '返回',
            onTap: onBack,
            icon: Icons.arrow_back_rounded,
          ),
          const SizedBox(width: 8),
          const Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  '知识库',
                  style: TextStyle(
                    fontSize: 20,
                    fontWeight: FontWeight.w600,
                    letterSpacing: -0.3,
                  ),
                ),
                SizedBox(height: 2),
                Text('内容保存在电脑上，导入后可在对话中选用', style: TextStyle(fontSize: 11.5)),
              ],
            ),
          ),
          _HeaderKey(
            tooltip: '刷新',
            onTap: busy ? null : onRefresh,
            icon: Icons.refresh_rounded,
          ),
          const SizedBox(width: 4),
          _HeaderKey(
            tooltip: '新建知识库',
            onTap: onCreate,
            icon: Icons.add_rounded,
          ),
        ],
      ),
    );
  }
}

class _HeaderKey extends StatelessWidget {
  const _HeaderKey({
    required this.tooltip,
    required this.onTap,
    required this.icon,
  });

  final String tooltip;
  final VoidCallback? onTap;
  final IconData icon;

  @override
  Widget build(BuildContext context) {
    return Tooltip(
      message: tooltip,
      child: SizedBox(
        width: 44,
        height: 44,
        child: Material(
          color: context.deniaHoverFill,
          shape: const CircleBorder(),
          clipBehavior: Clip.antiAlias,
          child: InkWell(
            onTap: onTap,
            customBorder: const CircleBorder(),
            child: Icon(icon, size: 20, color: context.deniaText),
          ),
        ),
      ),
    );
  }
}

class _KnowledgeBaseChip extends StatelessWidget {
  const _KnowledgeBaseChip({
    required this.base,
    required this.selected,
    required this.onTap,
  });

  final KnowledgeBase base;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return Material(
      color: selected ? context.deniaText : context.deniaHoverFill,
      shape: const StadiumBorder(),
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: onTap,
        customBorder: const StadiumBorder(),
        child: Container(
          height: MediaQuery.textScalerOf(context).scale(44).clamp(44.0, 58.0),
          padding: const EdgeInsets.symmetric(horizontal: 14),
          decoration: ShapeDecoration(
            shape: StadiumBorder(
              side: BorderSide(
                color: selected ? context.deniaText : context.deniaBorderSubtle,
                width: 0.8,
              ),
            ),
          ),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(
                Icons.menu_book_outlined,
                size: 15,
                color: selected ? context.deniaBg : context.deniaMuted,
              ),
              const SizedBox(width: 7),
              Text(
                base.name,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(
                  fontSize: 13,
                  fontWeight: selected ? FontWeight.w600 : FontWeight.w500,
                  color: selected ? context.deniaBg : context.deniaText,
                ),
              ),
              if (base.importing) ...[
                const SizedBox(width: 7),
                SizedBox(
                  width: 11,
                  height: 11,
                  child: CircularProgressIndicator(
                    strokeWidth: 1.6,
                    color: selected ? context.deniaBg : context.deniaText,
                  ),
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }
}

class _ImportCard extends StatelessWidget {
  const _ImportCard({
    required this.icon,
    required this.title,
    required this.hint,
    required this.child,
  });

  final IconData icon;
  final String title;
  final String hint;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: context.deniaLayer2,
        borderRadius: BorderRadius.circular(18),
        border: Border.all(color: context.deniaBorderSubtle, width: 0.8),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Icon(icon, size: 18, color: context.deniaText),
              const SizedBox(width: 8),
              Text(
                title,
                style: const TextStyle(
                  fontSize: 14,
                  fontWeight: FontWeight.w600,
                ),
              ),
            ],
          ),
          const SizedBox(height: 6),
          Text(
            hint,
            style: TextStyle(
              fontSize: 12,
              height: 1.5,
              color: context.deniaMuted,
            ),
          ),
          const SizedBox(height: 12),
          child,
        ],
      ),
    );
  }
}

class _SectionHeader extends StatelessWidget {
  const _SectionHeader({
    required this.title,
    required this.count,
    required this.top,
  });

  final String title;
  final int count;
  final double top;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: EdgeInsets.fromLTRB(18, top, 18, 6),
      child: Row(
        children: [
          Text(
            title,
            style: const TextStyle(fontSize: 15, fontWeight: FontWeight.w600),
          ),
          const SizedBox(width: 7),
          Text(
            '$count',
            style: monoStyle(context, size: 11.5, color: context.deniaTertiary),
          ),
        ],
      ),
    );
  }
}

class _SourceTile extends StatelessWidget {
  const _SourceTile({
    required this.source,
    required this.busy,
    required this.onAction,
  });

  final KnowledgeSource source;
  final bool busy;
  final ValueChanged<String> onAction;

  @override
  Widget build(BuildContext context) {
    final tone = switch (source.status) {
      KnowledgeSourceStatus.ready => context.deniaSuccess,
      KnowledgeSourceStatus.partial => context.deniaWarning,
      KnowledgeSourceStatus.error => context.deniaDanger,
      KnowledgeSourceStatus.importing => context.deniaText,
    };
    return Container(
      margin: const EdgeInsets.fromLTRB(16, 0, 16, 8),
      padding: const EdgeInsets.fromLTRB(12, 10, 4, 10),
      decoration: BoxDecoration(
        color: context.deniaRaised,
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: context.deniaBorderSubtle, width: 0.8),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Icon(
                source.isWeb
                    ? Icons.public_rounded
                    : Icons.description_outlined,
                size: 17,
                color: context.deniaMuted,
              ),
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  source.title,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: const TextStyle(
                    fontSize: 13.5,
                    fontWeight: FontWeight.w600,
                  ),
                ),
              ),
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 2),
                decoration: BoxDecoration(
                  color: tone.withValues(alpha: 0.11),
                  borderRadius: BorderRadius.circular(999),
                ),
                child: Text(
                  source.status.label,
                  style: TextStyle(
                    fontSize: 10.5,
                    fontWeight: FontWeight.w500,
                    color: tone,
                  ),
                ),
              ),
              PopupMenuButton<String>(
                tooltip: '来源操作',
                enabled: !busy,
                onSelected: onAction,
                itemBuilder: (_) => [
                  if (source.importing)
                    const PopupMenuItem(value: 'cancel', child: Text('取消导入'))
                  else if (source.canRetry)
                    const PopupMenuItem(value: 'retry', child: Text('重试')),
                  const PopupMenuItem(value: 'delete', child: Text('删除来源')),
                ],
              ),
            ],
          ),
          const SizedBox(height: 3),
          Text(
            source.location,
            maxLines: 2,
            overflow: TextOverflow.ellipsis,
            style: monoStyle(context, size: 10.5, color: context.deniaTertiary),
          ),
          const SizedBox(height: 7),
          Row(
            children: [
              Text(
                '${source.pagesIndexed}/${source.pagesDiscovered} 页',
                style: TextStyle(fontSize: 11, color: context.deniaMuted),
              ),
              const SizedBox(width: 10),
              Text(
                '${source.chunks} 个片段',
                style: TextStyle(fontSize: 11, color: context.deniaMuted),
              ),
            ],
          ),
          if (source.importing) ...[
            const SizedBox(height: 7),
            ClipRRect(
              borderRadius: BorderRadius.circular(999),
              child: LinearProgressIndicator(
                value: source.progress,
                minHeight: 4,
                backgroundColor: context.deniaHoverFill,
                color: context.deniaText,
              ),
            ),
          ],
          if (source.error != null && source.error!.trim().isNotEmpty) ...[
            const SizedBox(height: 7),
            Text(
              source.error!,
              style: TextStyle(
                fontSize: 11.5,
                height: 1.45,
                color: source.status == KnowledgeSourceStatus.partial
                    ? context.deniaWarning
                    : context.deniaDanger,
              ),
            ),
          ],
        ],
      ),
    );
  }
}

class _DocumentTile extends StatelessWidget {
  const _DocumentTile({required this.document, required this.onTap});

  final KnowledgeDocumentSummary document;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 0, 16, 6),
      child: Material(
        color: context.deniaRaised,
        borderRadius: BorderRadius.circular(14),
        clipBehavior: Clip.antiAlias,
        child: InkWell(
          onTap: onTap,
          child: Container(
            constraints: const BoxConstraints(minHeight: 56),
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 9),
            decoration: BoxDecoration(
              borderRadius: BorderRadius.circular(14),
              border: Border.all(color: context.deniaBorderSubtle, width: 0.8),
            ),
            child: Row(
              children: [
                Icon(
                  Icons.article_outlined,
                  size: 18,
                  color: context.deniaMuted,
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        document.title,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: const TextStyle(
                          fontSize: 13.5,
                          fontWeight: FontWeight.w500,
                        ),
                      ),
                      const SizedBox(height: 2),
                      Text(
                        '${document.sections} 节 · ${document.charCount} 字符',
                        style: TextStyle(
                          fontSize: 11,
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

class KnowledgeDocumentPage extends StatefulWidget {
  const KnowledgeDocumentPage({
    super.key,
    required this.api,
    required this.baseId,
    required this.document,
  });

  final DeniaApi api;
  final String baseId;
  final KnowledgeDocumentSummary document;

  @override
  State<KnowledgeDocumentPage> createState() => _KnowledgeDocumentPageState();
}

class _KnowledgeDocumentPageState extends State<KnowledgeDocumentPage> {
  KnowledgeDocumentPreview? _preview;
  String _heading = '';
  String _text = '';
  String? _error;
  bool _loading = true;
  bool _sectionLoading = false;
  String? _sectionId;
  int? _nextCursor;
  bool _done = true;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final preview = await widget.api.getKnowledgeDocument(
        widget.baseId,
        widget.document.id,
      );
      if (!mounted) return;
      setState(() {
        _preview = preview;
        _heading = preview.document.title;
        _text = preview.text;
        _loading = false;
        _error = null;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _loading = false;
        _error = describeFailure(error);
      });
    }
  }

  Future<void> _openSection(KnowledgeSectionSummary section) async {
    if (_sectionLoading) return;
    setState(() => _sectionLoading = true);
    try {
      final page = await widget.api.readKnowledgeSection(
        widget.baseId,
        widget.document.id,
        sectionId: section.id,
      );
      if (!mounted) return;
      setState(() {
        _heading = page.heading.isEmpty ? section.title : page.heading;
        _text = page.text;
        _sectionId = section.id;
        _nextCursor = page.nextCursor;
        _done = page.done;
      });
    } catch (error) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(describeFailure(error))));
      }
    } finally {
      if (mounted) setState(() => _sectionLoading = false);
    }
  }

  Future<void> _loadMore() async {
    final sectionId = _sectionId;
    final cursor = _nextCursor;
    if (sectionId == null || cursor == null || _sectionLoading || _done) {
      return;
    }
    setState(() => _sectionLoading = true);
    try {
      final page = await widget.api.readKnowledgeSection(
        widget.baseId,
        widget.document.id,
        sectionId: sectionId,
        cursor: cursor,
      );
      if (!mounted) return;
      setState(() {
        _text = '$_text\n\n${page.text}';
        _nextCursor = page.nextCursor;
        _done = page.done;
      });
    } catch (error) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(describeFailure(error))));
      }
    } finally {
      if (mounted) setState(() => _sectionLoading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final preview = _preview;
    return AnnotatedRegion<SystemUiOverlayStyle>(
      value: context.deniaSystemUi,
      child: Scaffold(
        backgroundColor: Colors.transparent,
        body: DeniaBackdrop(
          child: SafeArea(
            bottom: false,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Padding(
                  padding: const EdgeInsets.fromLTRB(8, 6, 16, 6),
                  child: Row(
                    children: [
                      _HeaderKey(
                        tooltip: '返回',
                        onTap: () => Navigator.of(context).maybePop(),
                        icon: Icons.arrow_back_rounded,
                      ),
                      const SizedBox(width: 8),
                      Expanded(
                        child: Text(
                          _heading.isEmpty ? widget.document.title : _heading,
                          maxLines: 2,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(
                            fontSize: 17,
                            fontWeight: FontWeight.w600,
                          ),
                        ),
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
                                    fontSize: 13,
                                    color: context.deniaDanger,
                                  ),
                                ),
                                const SizedBox(height: 12),
                                FilledButton(
                                  onPressed: () {
                                    setState(() {
                                      _loading = true;
                                      _error = null;
                                    });
                                    _load();
                                  },
                                  child: const Text('重试'),
                                ),
                              ],
                            ),
                          ),
                        )
                      : ListView(
                          padding: EdgeInsets.fromLTRB(
                            18,
                            4,
                            18,
                            36 + MediaQuery.viewPaddingOf(context).bottom,
                          ),
                          children: [
                            if (preview != null)
                              Text(
                                preview.source.isEmpty
                                    ? widget.document.source
                                    : preview.source,
                                style: monoStyle(
                                  context,
                                  size: 10.5,
                                  color: context.deniaTertiary,
                                ),
                              ),
                            if (preview != null &&
                                preview.document.sections.any(
                                  (section) => section.title.trim().isNotEmpty,
                                )) ...[
                              const SizedBox(height: 12),
                              SizedBox(
                                height:
                                    MediaQuery.textScalerOf(context)
                                        .scale(44)
                                        .clamp(44.0, 58.0) +
                                    2,
                                child: ListView.separated(
                                  scrollDirection: Axis.horizontal,
                                  itemCount: preview.document.sections.length,
                                  separatorBuilder: (_, _) =>
                                      const SizedBox(width: 6),
                                  itemBuilder: (context, index) {
                                    final section =
                                        preview.document.sections[index];
                                    if (section.title.trim().isEmpty) {
                                      return const SizedBox.shrink();
                                    }
                                    return OutlinedButton(
                                      onPressed: _sectionLoading
                                          ? null
                                          : () => _openSection(section),
                                      style: OutlinedButton.styleFrom(
                                        padding: const EdgeInsets.symmetric(
                                          horizontal: 12,
                                        ),
                                        minimumSize: const Size(0, 44),
                                        shape: const StadiumBorder(),
                                      ),
                                      child: Text(
                                        section.title,
                                        maxLines: 1,
                                        overflow: TextOverflow.ellipsis,
                                        style: const TextStyle(fontSize: 12),
                                      ),
                                    );
                                  },
                                ),
                              ),
                            ],
                            if (_sectionLoading) ...[
                              const SizedBox(height: 10),
                              const LinearProgressIndicator(minHeight: 2),
                            ],
                            const SizedBox(height: 16),
                            SelectableText(
                              _text,
                              style: const TextStyle(
                                fontSize: 14.5,
                                height: 1.72,
                              ),
                            ),
                            if (!_done) ...[
                              const SizedBox(height: 14),
                              OutlinedButton.icon(
                                onPressed: _sectionLoading ? null : _loadMore,
                                icon: const Icon(
                                  Icons.expand_more_rounded,
                                  size: 18,
                                ),
                                label: const Text('继续阅读'),
                              ),
                            ],
                            if (preview != null && preview.truncated) ...[
                              const SizedBox(height: 18),
                              Text(
                                '预览只显示前 20,000 个字符。选择上文章节可以读取该节的完整原文。',
                                style: TextStyle(
                                  fontSize: 12,
                                  height: 1.5,
                                  color: context.deniaMuted,
                                ),
                              ),
                            ],
                          ],
                        ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

Future<String?> _askText(
  BuildContext context, {
  required String title,
  required String hint,
  required String confirm,
  String? initial,
}) async {
  final controller = TextEditingController(text: initial ?? '');
  try {
    final value = await showDialog<String>(
      context: context,
      builder: (dialog) => AlertDialog(
        title: Text(title),
        content: TextField(
          controller: controller,
          autofocus: true,
          maxLength: 80,
          textInputAction: TextInputAction.done,
          onSubmitted: (_) {
            final name = controller.text.trim();
            if (name.isNotEmpty) Navigator.pop(dialog, name);
          },
          decoration: InputDecoration(hintText: hint, counterText: ''),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(dialog),
            child: const Text('取消'),
          ),
          FilledButton(
            onPressed: () {
              final name = controller.text.trim();
              if (name.isNotEmpty) Navigator.pop(dialog, name);
            },
            child: Text(confirm),
          ),
        ],
      ),
    );
    return value;
  } finally {
    controller.dispose();
  }
}

Future<bool?> _confirm(
  BuildContext context, {
  required String title,
  required String message,
}) {
  return showDialog<bool>(
    context: context,
    builder: (dialog) => AlertDialog(
      title: Text(title),
      content: Text(message),
      actions: [
        TextButton(
          onPressed: () => Navigator.pop(dialog, false),
          child: const Text('取消'),
        ),
        FilledButton(
          onPressed: () => Navigator.pop(dialog, true),
          style: FilledButton.styleFrom(
            backgroundColor: context.deniaDanger,
            foregroundColor: context.isDark ? DeniaTheme.darkBg : Colors.white,
          ),
          child: const Text('确认'),
        ),
      ],
    ),
  );
}
