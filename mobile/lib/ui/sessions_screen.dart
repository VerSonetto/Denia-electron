import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import '../core/constants.dart';
import '../core/format.dart';
import '../models/server.dart';
import '../models/session.dart';
import '../state/app_controller.dart';
import '../theme.dart';
import 'chat_screen.dart';
import 'knowledge_screen.dart';
import 'pairing_screen.dart';
import 'widgets/denia_logo.dart';
import 'widgets/input_surface.dart';
import 'widgets/project_creator_sheet.dart';

const _newWorkspaceToken = '__new_workspace__';

class SessionsScreen extends StatefulWidget {
  const SessionsScreen({super.key, required this.app});

  final AppController app;

  @override
  State<SessionsScreen> createState() => _SessionsScreenState();
}

class _SessionsScreenState extends State<SessionsScreen> {
  final TextEditingController _searchController = TextEditingController();
  final FocusNode _searchFocus = FocusNode();
  bool _creating = false;
  bool _searchOpen = false;
  String _query = '';
  String? _projectFilter;

  @override
  void dispose() {
    _searchController.dispose();
    _searchFocus.dispose();
    super.dispose();
  }

  ProjectRecord? get _selectedProject {
    final id = _projectFilter;
    if (id == null) return null;
    for (final project in widget.app.projects) {
      if (project.id == id) return project;
    }
    return null;
  }

  static bool _inProject(SessionSummary session, ProjectRecord project) {
    return session.projectId == project.id ||
        project.sessionIds.contains(session.id);
  }

  ProjectRecord? _projectFor(
    SessionSummary session,
    List<ProjectRecord> projects,
  ) {
    for (final project in projects) {
      if (_inProject(session, project)) return project;
    }
    return null;
  }

  String? _modelLabel(SessionSummary session) {
    final selection = session.lastSelection;
    if (selection == null) return null;
    return widget.app.catalog?.labelOf(selection) ?? selection.model;
  }

  bool _matchesQuery(SessionSummary session, List<ProjectRecord> projects) {
    final q = _query.trim().toLowerCase();
    if (q.isEmpty) return true;
    final project = _projectFor(session, projects)?.title ?? session.cwdName;
    final model = _modelLabel(session) ?? '';
    return session.displayTitle.toLowerCase().contains(q) ||
        (session.excerpt ?? '').toLowerCase().contains(q) ||
        project.toLowerCase().contains(q) ||
        model.toLowerCase().contains(q);
  }

  static String _dayBucket(DateTime time) {
    final now = DateTime.now();
    final today = DateTime(now.year, now.month, now.day);
    final day = DateTime(time.year, time.month, time.day);
    final days = today.difference(day).inDays;
    if (days <= 0) return '今天';
    if (days == 1) return '昨天';
    if (days < 7) return '过去 7 天';
    return '更早';
  }

  void _toggleSearch() {
    HapticFeedback.selectionClick();
    setState(() {
      _searchOpen = !_searchOpen;
      if (!_searchOpen) {
        _searchController.clear();
        _query = '';
        _searchFocus.unfocus();
      }
    });
    if (_searchOpen) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) _searchFocus.requestFocus();
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    return AnimatedBuilder(
      animation: widget.app,
      builder: (context, _) {
        final projects = widget.app.projects;
        final sessions = [...widget.app.sessions]
          ..sort((a, b) => b.sortTime.compareTo(a.sortTime));
        final selected = _selectedProject;
        final byProject = selected == null
            ? sessions
            : sessions
                  .where((session) => _inProject(session, selected))
                  .toList(growable: false);
        final filtered = _query.trim().isEmpty
            ? byProject
            : byProject
                  .where((session) => _matchesQuery(session, projects))
                  .toList(growable: false);

        final projectCounts = <String, int>{};
        for (final session in sessions) {
          final project = _projectFor(session, projects);
          if (project == null) continue;
          projectCounts[project.id] = (projectCounts[project.id] ?? 0) + 1;
        }
        final runningCount = filtered
            .where((s) => widget.app.isRunning(s.id))
            .length;
        final targetProjectTitle =
            selected?.title ?? widget.app.defaultProject?.title ?? '默认工作区';

        return AnnotatedRegion<SystemUiOverlayStyle>(
          value: context.deniaSystemUi,
          child: Scaffold(
            backgroundColor: Colors.transparent,
            body: DeniaBackdrop(
              heroGlow: sessions.isEmpty,
              child: Stack(
                children: [
                  SafeArea(
                    bottom: false,
                    child: RefreshIndicator(
                      onRefresh: widget.app.refreshSessions,
                      color: context.deniaText,
                      backgroundColor: context.deniaLayer2,
                      child: CustomScrollView(
                        physics: const AlwaysScrollableScrollPhysics(),
                        keyboardDismissBehavior:
                            ScrollViewKeyboardDismissBehavior.onDrag,
                        slivers: [
                          SliverToBoxAdapter(
                            child: _SessionsTopBar(
                              serverLabel: widget.app.activeServer?.label,
                              connected: widget.app.online,
                              usingRelay: widget.app.usingRelay,
                              busy: widget.app.sessionsLoading,
                              searchOpen: _searchOpen,
                              onToggleSearch: _toggleSearch,
                              onRefresh: widget.app.refreshSessions,
                              onSettings: () => _showSettings(context),
                            ),
                          ),
                          SliverToBoxAdapter(
                            child: _SessionsTitleRow(
                              count: filtered.length,
                              runningCount: runningCount,
                              project: selected,
                            ),
                          ),
                          SliverToBoxAdapter(
                            child: AnimatedSize(
                              duration: const Duration(milliseconds: 200),
                              curve: Curves.easeOutCubic,
                              alignment: Alignment.topCenter,
                              child: _searchOpen
                                  ? Padding(
                                      padding: const EdgeInsets.fromLTRB(
                                        16,
                                        12,
                                        16,
                                        0,
                                      ),
                                      child: InputSurface(
                                        radius: 999,
                                        frosted: false,
                                        elevated: false,
                                        focused: _searchFocus.hasFocus,
                                        fillColor: context.deniaLayer2,
                                        child: TextField(
                                          controller: _searchController,
                                          focusNode: _searchFocus,
                                          onChanged: (value) =>
                                              setState(() => _query = value),
                                          style: const TextStyle(fontSize: 14),
                                          cursorColor: context.deniaText,
                                          decoration: InputDecoration(
                                            isDense: true,
                                            filled: false,
                                            border: InputBorder.none,
                                            enabledBorder: InputBorder.none,
                                            focusedBorder: InputBorder.none,
                                            hintText: '搜索会话标题、内容、项目或模型…',
                                            prefixIcon: Icon(
                                              Icons.search_rounded,
                                              size: 18,
                                              color: context.deniaTertiary,
                                            ),
                                            prefixIconConstraints:
                                                const BoxConstraints(
                                                  minWidth: 42,
                                                  minHeight: 40,
                                                ),
                                            suffixIcon: _query.isEmpty
                                                ? null
                                                : IconButton(
                                                    tooltip: '清除',
                                                    onPressed: () {
                                                      _searchController.clear();
                                                      setState(
                                                        () => _query = '',
                                                      );
                                                    },
                                                    icon: Icon(
                                                      Icons.close_rounded,
                                                      size: 17,
                                                      color: context.deniaMuted,
                                                    ),
                                                  ),
                                            contentPadding:
                                                const EdgeInsets.fromLTRB(
                                                  0,
                                                  10,
                                                  12,
                                                  10,
                                                ),
                                          ),
                                        ),
                                      ),
                                    )
                                  : const SizedBox.shrink(),
                            ),
                          ),
                          if (projects.length > 1)
                            SliverToBoxAdapter(
                              child: _ProjectIndexBar(
                                projects: projects,
                                counts: projectCounts,
                                allCount: sessions.length,
                                selectedId: selected?.id,
                                onSelect: (id) {
                                  if (id == selected?.id) return;
                                  HapticFeedback.selectionClick();
                                  setState(() => _projectFilter = id);
                                },
                              ),
                            ),
                          if (widget.app.lastError != null)
                            SliverToBoxAdapter(
                              child: Padding(
                                padding: const EdgeInsets.fromLTRB(
                                  16,
                                  12,
                                  16,
                                  0,
                                ),
                                child: _ErrorStrip(
                                  message: widget.app.lastError!,
                                  onRetry: () {
                                    widget.app.clearLastError();
                                    widget.app.refreshSessions();
                                  },
                                  onClose: widget.app.clearLastError,
                                ),
                              ),
                            ),
                          ..._buildFeed(context, filtered, projects, selected),
                          const SliverToBoxAdapter(
                            child: SizedBox(height: 112),
                          ),
                        ],
                      ),
                    ),
                  ),
                  Positioned(
                    left: 0,
                    right: 0,
                    bottom: 0,
                    child: _BottomSessionDock(
                      creating: _creating,
                      projectTitle: targetProjectTitle,
                      canPickProject: true,
                      onPickProject: _pickProjectAndCreate,
                      onCreate: () => _newSession(projectId: selected?.id),
                    ),
                  ),
                ],
              ),
            ),
          ),
        );
      },
    );
  }

  List<Widget> _buildFeed(
    BuildContext context,
    List<SessionSummary> sessions,
    List<ProjectRecord> projects,
    ProjectRecord? selected,
  ) {
    if (widget.app.sessionsLoading && widget.app.sessions.isEmpty) {
      return [
        SliverFillRemaining(
          hasScrollBody: false,
          child: Padding(
            padding: const EdgeInsets.only(bottom: 88),
            child: Center(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  const DeniaInkMark(size: 28),
                  const SizedBox(height: 14),
                  Text(
                    '正在同步桌面会话…',
                    style: TextStyle(fontSize: 13, color: context.deniaMuted),
                  ),
                ],
              ),
            ),
          ),
        ),
      ];
    }
    if (sessions.isEmpty) {
      return [
        SliverFillRemaining(
          hasScrollBody: false,
          child: _HomeEmpty(
            project: selected,
            hasQuery: _query.trim().isNotEmpty,
            onClearQuery: () {
              _searchController.clear();
              setState(() => _query = '');
            },
            onCreate: () => _newSession(projectId: selected?.id),
          ),
        ),
      ];
    }

    final buckets = <String, List<SessionSummary>>{};
    for (final session in sessions) {
      buckets.putIfAbsent(_dayBucket(session.sortTime), () => []).add(session);
    }
    final rows = <_FeedRow>[];
    for (final entry in buckets.entries) {
      rows.add(_DayFeedRow(label: entry.key));
      for (final session in entry.value) {
        final project = _projectFor(session, projects);
        rows.add(
          _SessionFeedRow(
            session: session,
            running: widget.app.isRunning(session.id),
            projectLabel:
                project?.title ??
                (session.cwdName.isEmpty ? '默认工作区' : session.cwdName),
            modelLabel: _modelLabel(session),
          ),
        );
      }
    }
    return [
      SliverPadding(
        padding: const EdgeInsets.only(top: 6),
        sliver: SliverList(
          delegate: SliverChildBuilderDelegate(
            (context, index) {
              final row = rows[index];
              if (row is _DayFeedRow) {
                return _DayHeader(label: row.label);
              }
              final sessionRow = row as _SessionFeedRow;
              return _SessionCard(
                key: ValueKey('home-session-${sessionRow.session.id}'),
                session: sessionRow.session,
                running: sessionRow.running,
                projectLabel: sessionRow.projectLabel,
                modelLabel: sessionRow.modelLabel,
                onTap: () => _openChat(context, sessionRow.session),
                onActions: () =>
                    _showSessionActions(context, sessionRow.session),
              );
            },
            childCount: rows.length,
            addAutomaticKeepAlives: false,
          ),
        ),
      ),
    ];
  }

  Future<void> _openChat(BuildContext context, SessionSummary session) async {
    await Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (_) => ChatScreen(app: widget.app, summary: session),
      ),
    );
    await widget.app.refreshSessions();
  }

  Future<void> _pickProjectAndCreate() async {
    if (_creating) return;
    final picked = await _askProject(context);
    if (picked == null || !mounted) return;
    if (picked == _newWorkspaceToken) {
      final project = await _createWorkspace();
      if (project == null || !mounted) return;
      await _createInProject(project.id);
      return;
    }
    await _createInProject(picked);
  }

  Future<ProjectRecord?> _createWorkspace() async {
    final project = await showProjectCreator(context, widget.app);
    if (project == null || !mounted) return null;
    HapticFeedback.selectionClick();
    setState(() => _projectFilter = project.id);
    return project;
  }

  Future<String?> _askProject(BuildContext context) {
    final projects = widget.app.projects;
    return showModalBottomSheet<String>(
      context: context,
      showDragHandle: true,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (sheet) => SafeArea(
        child: Padding(
          padding: const EdgeInsets.only(bottom: 16),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              _SheetTitleBar(
                title: '选择工作区',
                subtitle: '新会话将在所选项目目录中启动，也可以新建工作区',
                onClose: () => Navigator.pop(sheet),
              ),
              Flexible(
                child: ListView.separated(
                  shrinkWrap: true,
                  padding: const EdgeInsets.symmetric(horizontal: 16),
                  itemCount: projects.length,
                  separatorBuilder: (_, _) => const SizedBox(height: 6),
                  itemBuilder: (context, index) {
                    final project = projects[index];
                    return Material(
                      color: context.deniaRaised,
                      borderRadius: BorderRadius.circular(16),
                      clipBehavior: Clip.antiAlias,
                      child: InkWell(
                        onTap: () => Navigator.pop(sheet, project.id),
                        child: Container(
                          padding: const EdgeInsets.symmetric(
                            horizontal: 14,
                            vertical: 12,
                          ),
                          decoration: BoxDecoration(
                            borderRadius: BorderRadius.circular(16),
                            border: Border.all(
                              color: context.deniaBorderSubtle,
                              width: 0.8,
                            ),
                          ),
                          child: Row(
                            children: [
                              Icon(
                                project.isDefault
                                    ? Icons.home_work_outlined
                                    : Icons.folder_outlined,
                                size: 19,
                                color: context.deniaText,
                              ),
                              const SizedBox(width: 12),
                              Expanded(
                                child: Column(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: [
                                    Text(
                                      project.title,
                                      style: const TextStyle(
                                        fontSize: 14,
                                        fontWeight: FontWeight.w600,
                                      ),
                                    ),
                                    const SizedBox(height: 2),
                                    Text(
                                      project.dirs.isEmpty
                                          ? '桌面默认目录'
                                          : project.dirs.first,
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
                    );
                  },
                ),
              ),
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 8, 16, 0),
                child: OutlinedButton.icon(
                  onPressed: () => Navigator.pop(sheet, _newWorkspaceToken),
                  icon: const Icon(Icons.create_new_folder_outlined, size: 18),
                  label: const Text('新建工作区'),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }

  Future<void> _newSession({String? projectId}) async {
    if (_creating) return;
    final projects = widget.app.projects;
    if (projectId == null && projects.length > 1) {
      final picked = await _askProject(context);
      if (picked == null || !mounted) return;
      if (picked == _newWorkspaceToken) {
        final project = await _createWorkspace();
        if (project == null) return;
        projectId = project.id;
      } else {
        projectId = picked;
      }
    } else {
      projectId ??= widget.app.defaultProject?.id;
    }
    await _createInProject(projectId);
  }

  Future<void> _createInProject(String? projectId) async {
    if (_creating) return;
    HapticFeedback.lightImpact();
    setState(() => _creating = true);
    final session = await widget.app.createSession(projectId: projectId);
    if (!mounted) return;
    setState(() => _creating = false);
    if (session == null) {
      final message = widget.app.lastError ?? '新建会话失败';
      ScaffoldMessenger.of(context)
          .showSnackBar(SnackBar(content: Text(message)));
      return;
    }
    await _openChat(context, session);
  }

  Future<void> _showSessionActions(
    BuildContext context,
    SessionSummary session,
  ) async {
    final action = await showModalBottomSheet<String>(
      context: context,
      showDragHandle: true,
      builder: (sheet) => SafeArea(
        child: Padding(
          padding: const EdgeInsets.only(bottom: 16),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              _SheetTitleBar(
                title: session.displayTitle,
                subtitle: 'ID · ${session.shortId}',
                onClose: () => Navigator.pop(sheet),
              ),
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: 16),
                child: Column(
                  children: [
                    _SheetActionTile(
                      icon: Icons.copy_rounded,
                      title: '复制会话 ID',
                      subtitle: session.id,
                      monoSubtitle: true,
                      onTap: () => Navigator.pop(sheet, 'copy'),
                    ),
                    const SizedBox(height: 8),
                    _SheetActionTile(
                      icon: Icons.delete_outline_rounded,
                      title: '删除会话',
                      subtitle: '从桌面端永久移除该对话记录',
                      danger: true,
                      onTap: () => Navigator.pop(sheet, 'delete'),
                    ),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
    if (action == null || !context.mounted) return;
    if (action == 'copy') {
      await Clipboard.setData(ClipboardData(text: session.id));
      if (context.mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(const SnackBar(content: Text('会话 ID 已复制')));
      }
      return;
    }
    if (action == 'delete') {
      final ok = await widget.app.deleteSession(session.id);
      if (!context.mounted) return;
      if (!ok) {
        ScaffoldMessenger.of(
          context,
        ).showSnackBar(SnackBar(content: Text(widget.app.lastError ?? '删除失败')));
      }
    }
  }

  Future<void> _showSettings(BuildContext context) async {
    final action = await showModalBottomSheet<String>(
      context: context,
      showDragHandle: true,
      isScrollControlled: true,
      builder: (sheet) => SafeArea(
        child: Padding(
          padding: const EdgeInsets.only(bottom: 16),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              _SheetTitleBar(
                title: '已连接电脑与设置',
                onClose: () => Navigator.pop(sheet),
              ),
              Flexible(
                child: ListView(
                  shrinkWrap: true,
                  padding: const EdgeInsets.symmetric(horizontal: 16),
                  children: [
                    for (final server in widget.app.servers) ...[
                      _WorkstationManageCard(
                        server: server,
                        active:
                            widget.app.activeServer?.serverId ==
                            server.serverId,
                        usingRelay:
                            widget.app.activeServer?.serverId ==
                                server.serverId &&
                            widget.app.usingRelay,
                        onSelect: () =>
                            Navigator.pop(sheet, 'switch:${server.serverId}'),
                        onUnpair: () =>
                            Navigator.pop(sheet, 'unpair:${server.serverId}'),
                      ),
                      const SizedBox(height: 8),
                    ],
                    const SizedBox(height: 4),
                    _SheetActionTile(
                      icon: Icons.add_link_rounded,
                      title: '添加或重新配对电脑',
                      subtitle: '扫码、粘贴链接或输入 8 位配对码',
                      onTap: () => Navigator.pop(sheet, 'add'),
                    ),
                    const SizedBox(height: 8),
                    _SheetActionTile(
                      icon: Icons.menu_book_outlined,
                      title: '知识库',
                      subtitle: '创建、导入并管理本地知识库',
                      onTap: () => Navigator.pop(sheet, 'knowledge'),
                    ),
                    const SizedBox(height: 8),
                    _SheetActionTile(
                      icon: Icons.info_outline_rounded,
                      title: '关于 Denia',
                      subtitle: 'v$kAppVersion · 端到端加密远程连接',
                      onTap: () => Navigator.pop(sheet, 'about'),
                    ),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
    if (!context.mounted || action == null) return;
    if (action == 'add') {
      if (context.mounted) {
        await Navigator.of(context).push(
          MaterialPageRoute<void>(
            builder: (_) => PairingScreen(app: widget.app, embedded: true),
          ),
        );
      }
    } else if (action == 'about') {
      if (context.mounted) await _showAbout(context);
    } else if (action == 'knowledge') {
      if (context.mounted) {
        await Navigator.of(context).push(
          MaterialPageRoute<void>(
            builder: (_) => KnowledgeScreen(app: widget.app),
          ),
        );
      }
    } else if (action.startsWith('switch:')) {
      await widget.app.switchServer(action.substring('switch:'.length));
    } else if (action.startsWith('unpair:')) {
      await _confirmUnpair(context, action.substring('unpair:'.length));
    }
  }

  Future<void> _confirmUnpair(BuildContext context, String serverId) async {
    PairedServer? server;
    for (final entry in widget.app.servers) {
      if (entry.serverId == serverId) {
        server = entry;
        break;
      }
    }
    if (server == null) return;
    final target = server;
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialog) => AlertDialog(
        title: Text('解除与「${target.label}」的配对？'),
        content: const Text('这台手机上的设备凭证会被清除，桌面端也会同步移除该移动设备。'),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(dialog, false),
            child: const Text('取消'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(dialog, true),
            style: FilledButton.styleFrom(
              backgroundColor: context.deniaDanger,
              foregroundColor: context.isDark
                  ? DeniaTheme.darkBg
                  : Colors.white,
            ),
            child: const Text('确认解除'),
          ),
        ],
      ),
    );
    if (confirmed != true) return;
    await widget.app.unpair(serverId);
  }

  Future<void> _showAbout(BuildContext context) async {
    await showDialog<void>(
      context: context,
      builder: (dialog) => AlertDialog(
        title: const Row(
          children: [DeniaLogo(size: 26), SizedBox(width: 10), Text('Denia')],
        ),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              'Denia 桌面端代理的移动延伸界面。代码仓库、模型调度、工具执行与安全沙箱始终运行在你的电脑上，手机端负责随时随地审阅与推进对话。',
              style: TextStyle(
                fontSize: 13.5,
                height: 1.6,
                color: context.deniaMuted,
              ),
            ),
            const SizedBox(height: 14),
            Wrap(
              spacing: 6,
              runSpacing: 6,
              children: const [
                _SubtlePill(label: 'v$kAppVersion'),
                _SubtlePill(label: 'Remote v2'),
                _SubtlePill(label: 'X25519 + AES-GCM'),
              ],
            ),
          ],
        ),
        actions: [
          FilledButton(
            onPressed: () => Navigator.pop(dialog),
            style: FilledButton.styleFrom(minimumSize: const Size(76, 40)),
            child: const Text('知道了'),
          ),
        ],
      ),
    );
  }
}

class _SessionsTopBar extends StatelessWidget {
  const _SessionsTopBar({
    required this.serverLabel,
    required this.connected,
    required this.usingRelay,
    required this.busy,
    required this.searchOpen,
    required this.onToggleSearch,
    required this.onRefresh,
    required this.onSettings,
  });

  final String? serverLabel;
  final bool connected;
  final bool usingRelay;
  final bool busy;
  final bool searchOpen;
  final VoidCallback onToggleSearch;
  final VoidCallback onRefresh;
  final VoidCallback onSettings;

  @override
  Widget build(BuildContext context) {
    final statusDot = connected ? context.deniaSuccess : context.deniaDanger;
    final routeTag = usingRelay ? '中继' : '直连';
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 10, 16, 0),
      child: Row(
        children: [
          const DeniaLogo(size: 26),
          const SizedBox(width: 10),
          Expanded(
            child: Align(
              alignment: Alignment.centerLeft,
              child: Material(
                color: context.deniaHoverFill,
                shape: const StadiumBorder(),
                clipBehavior: Clip.antiAlias,
                child: InkWell(
                  onTap: onSettings,
                  customBorder: const StadiumBorder(),
                  child: Container(
                    constraints: const BoxConstraints(minHeight: 34),
                    padding: const EdgeInsets.symmetric(
                      horizontal: 11,
                      vertical: 4,
                    ),
                    decoration: ShapeDecoration(
                      shape: StadiumBorder(
                        side: BorderSide(
                          color: context.deniaBorderSubtle,
                          width: 0.8,
                        ),
                      ),
                    ),
                    child: Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Container(
                          width: 6,
                          height: 6,
                          decoration: BoxDecoration(
                            color: statusDot,
                            shape: BoxShape.circle,
                          ),
                        ),
                        const SizedBox(width: 7),
                        Flexible(
                          child: Text(
                            serverLabel ?? '未连接电脑',
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: const TextStyle(
                              fontSize: 12.5,
                              fontWeight: FontWeight.w500,
                              letterSpacing: -0.1,
                            ),
                          ),
                        ),
                        const SizedBox(width: 5),
                        Text(
                          '· $routeTag',
                          style: TextStyle(
                            fontSize: 11,
                            color: context.deniaTertiary,
                          ),
                        ),
                        const SizedBox(width: 2),
                        Icon(
                          Icons.keyboard_arrow_down_rounded,
                          size: 15,
                          color: context.deniaTertiary,
                        ),
                      ],
                    ),
                  ),
                ),
              ),
            ),
          ),
          const SizedBox(width: 6),
          _CircleIconKey(
            icon: searchOpen ? Icons.close_rounded : Icons.search_rounded,
            tooltip: '搜索会话',
            active: searchOpen,
            onTap: onToggleSearch,
          ),
          const SizedBox(width: 4),
          _CircleIconKey(
            icon: Icons.refresh_rounded,
            tooltip: '刷新列表',
            busy: busy,
            onTap: busy ? null : onRefresh,
          ),
          const SizedBox(width: 4),
          _CircleIconKey(
            icon: Icons.more_horiz_rounded,
            tooltip: '电脑与设置',
            onTap: onSettings,
          ),
        ],
      ),
    );
  }
}

class _CircleIconKey extends StatelessWidget {
  const _CircleIconKey({
    required this.icon,
    required this.tooltip,
    required this.onTap,
    this.busy = false,
    this.active = false,
  });

  final IconData icon;
  final String tooltip;
  final VoidCallback? onTap;
  final bool busy;
  final bool active;

  @override
  Widget build(BuildContext context) {
    return Tooltip(
      message: tooltip,
      child: SizedBox(
        width: 42,
        height: 42,
        child: Material(
          color: active ? context.deniaText : context.deniaHoverFill,
          shape: const CircleBorder(),
          clipBehavior: Clip.antiAlias,
          child: InkWell(
            onTap: onTap,
            customBorder: const CircleBorder(),
            child: Center(
              child: busy
                  ? SizedBox(
                      width: 14,
                      height: 14,
                      child: CircularProgressIndicator(
                        strokeWidth: 1.8,
                        color: context.deniaText,
                      ),
                    )
                  : Icon(
                      icon,
                      size: 18,
                      color: active ? context.deniaBg : context.deniaMuted,
                    ),
            ),
          ),
        ),
      ),
    );
  }
}

class _SessionsTitleRow extends StatelessWidget {
  const _SessionsTitleRow({
    required this.count,
    required this.runningCount,
    required this.project,
  });

  final int count;
  final int runningCount;
  final ProjectRecord? project;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(18, 18, 18, 0),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.baseline,
        textBaseline: TextBaseline.alphabetic,
        children: [
          Expanded(
            child: Text(
              project?.title ?? '会话',
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: const TextStyle(
                fontSize: 28,
                height: 1.12,
                fontWeight: FontWeight.w600,
                letterSpacing: -0.7,
              ),
            ),
          ),
          const SizedBox(width: 8),
          if (runningCount > 0) ...[
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 4),
              decoration: ShapeDecoration(
                color: context.deniaHoverFill,
                shape: StadiumBorder(
                  side: BorderSide(color: context.deniaBorder, width: 0.8),
                ),
              ),
              child: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  const DeniaInkMark(size: 12),
                  const SizedBox(width: 5),
                  Text(
                    '$runningCount 运行中',
                    style: TextStyle(
                      fontSize: 11.5,
                      fontWeight: FontWeight.w500,
                      color: context.deniaText,
                    ),
                  ),
                ],
              ),
            ),
            const SizedBox(width: 8),
          ],
          Text(
            '$count',
            style: monoStyle(context, size: 12.5, color: context.deniaTertiary),
          ),
        ],
      ),
    );
  }
}

class _ProjectIndexBar extends StatelessWidget {
  const _ProjectIndexBar({
    required this.projects,
    required this.counts,
    required this.allCount,
    required this.selectedId,
    required this.onSelect,
  });

  final List<ProjectRecord> projects;
  final Map<String, int> counts;
  final int allCount;
  final String? selectedId;
  final ValueChanged<String?> onSelect;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(top: 14),
      child: SizedBox(
        height: MediaQuery.textScalerOf(context).scale(34).clamp(34.0, 48.0),
        child: ListView.separated(
          scrollDirection: Axis.horizontal,
          padding: const EdgeInsets.symmetric(horizontal: 16),
          itemCount: projects.length + 1,
          separatorBuilder: (_, _) => const SizedBox(width: 7),
          itemBuilder: (context, index) {
            if (index == 0) {
              return _ProjectTab(
                label: '全部',
                count: allCount,
                selected: selectedId == null,
                onTap: () => onSelect(null),
              );
            }
            final project = projects[index - 1];
            return _ProjectTab(
              label: project.title,
              count: counts[project.id] ?? 0,
              selected: selectedId == project.id,
              onTap: () => onSelect(project.id),
            );
          },
        ),
      ),
    );
  }
}

class _ProjectTab extends StatelessWidget {
  const _ProjectTab({
    required this.label,
    required this.count,
    required this.selected,
    required this.onTap,
  });

  final String label;
  final int count;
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
          padding: const EdgeInsets.symmetric(horizontal: 13),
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
              Text(
                label,
                style: TextStyle(
                  fontSize: 12.5,
                  fontWeight: selected ? FontWeight.w600 : FontWeight.w400,
                  color: selected ? context.deniaBg : context.deniaMuted,
                ),
              ),
              const SizedBox(width: 5),
              Text(
                '$count',
                style: monoStyle(
                  context,
                  size: 11,
                  color: selected
                      ? context.deniaBg.withValues(alpha: 0.65)
                      : context.deniaTertiary,
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

sealed class _FeedRow {}

class _DayFeedRow extends _FeedRow {
  _DayFeedRow({required this.label});

  final String label;
}

class _SessionFeedRow extends _FeedRow {
  _SessionFeedRow({
    required this.session,
    required this.running,
    required this.projectLabel,
    required this.modelLabel,
  });

  final SessionSummary session;
  final bool running;
  final String projectLabel;
  final String? modelLabel;
}

class _DayHeader extends StatelessWidget {
  const _DayHeader({required this.label});

  final String label;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(20, 18, 20, 8),
      child: Text(
        label,
        style: TextStyle(
          fontSize: 12,
          fontWeight: FontWeight.w500,
          color: context.deniaTertiary,
        ),
      ),
    );
  }
}

class _SessionCard extends StatelessWidget {
  const _SessionCard({
    super.key,
    required this.session,
    required this.running,
    required this.projectLabel,
    required this.modelLabel,
    required this.onTap,
    required this.onActions,
  });

  final SessionSummary session;
  final bool running;
  final String projectLabel;
  final String? modelLabel;
  final VoidCallback onTap;
  final VoidCallback onActions;

  @override
  Widget build(BuildContext context) {
    final excerpt = session.excerpt?.trim().replaceAll(RegExp(r'\s+'), ' ');
    final hasExcerpt = excerpt != null && excerpt.isNotEmpty;
    final effort = session.lastSelection?.reasoningEffort;

    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 0, 16, 8),
      child: Material(
        color: running ? context.deniaLayer2 : context.deniaSurface,
        borderRadius: BorderRadius.circular(18),
        clipBehavior: Clip.antiAlias,
        child: InkWell(
          onTap: onTap,
          onLongPress: onActions,
          child: Container(
            padding: const EdgeInsets.fromLTRB(15, 13, 10, 13),
            decoration: BoxDecoration(
              borderRadius: BorderRadius.circular(18),
              border: Border.all(
                color: running
                    ? context.deniaBorderStrong
                    : context.deniaBorderSubtle,
                width: 0.8,
              ),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    if (running) ...[
                      const DeniaInkMark(size: 15),
                      const SizedBox(width: 8),
                    ],
                    Expanded(
                      child: Text(
                        session.displayTitle,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: const TextStyle(
                          fontSize: 15,
                          fontWeight: FontWeight.w600,
                          height: 1.25,
                          letterSpacing: -0.2,
                        ),
                      ),
                    ),
                    const SizedBox(width: 8),
                    Text(
                      running ? '运行中' : relativeTime(session.sortTime),
                      style: TextStyle(
                        fontSize: 11.5,
                        fontWeight: running ? FontWeight.w500 : FontWeight.w400,
                        color: running
                            ? context.deniaSuccess
                            : context.deniaTertiary,
                      ),
                    ),
                    const SizedBox(width: 2),
                    SizedBox(
                      width: 28,
                      height: 24,
                      child: IconButton(
                        tooltip: '会话操作',
                        padding: EdgeInsets.zero,
                        visualDensity: VisualDensity.compact,
                        onPressed: onActions,
                        icon: Icon(
                          Icons.more_horiz_rounded,
                          size: 16,
                          color: context.deniaTertiary,
                        ),
                      ),
                    ),
                  ],
                ),
                if (hasExcerpt) ...[
                  const SizedBox(height: 5),
                  Padding(
                    padding: const EdgeInsets.only(right: 8),
                    child: Text(
                      excerpt,
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(
                        fontSize: 13,
                        height: 1.46,
                        color: context.deniaMuted,
                      ),
                    ),
                  ),
                ],
                const SizedBox(height: 8),
                Row(
                  children: [
                    Icon(
                      Icons.folder_outlined,
                      size: 12.5,
                      color: context.deniaTertiary,
                    ),
                    const SizedBox(width: 4),
                    Flexible(
                      child: Text(
                        projectLabel,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(
                          fontSize: 11.5,
                          color: context.deniaTertiary,
                        ),
                      ),
                    ),
                    if (modelLabel != null) ...[
                      Padding(
                        padding: const EdgeInsets.symmetric(horizontal: 6),
                        child: Text(
                          '·',
                          style: TextStyle(
                            fontSize: 11,
                            color: context.deniaFaint,
                          ),
                        ),
                      ),
                      if (effort != null && effort.isNotEmpty) ...[
                        DeniaEffortMeter(effort: effort, height: 10),
                        const SizedBox(width: 5),
                      ],
                      Flexible(
                        child: Text(
                          modelLabel!,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(
                            fontSize: 11.5,
                            color: context.deniaTertiary,
                          ),
                        ),
                      ),
                    ],
                  ],
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class _BottomSessionDock extends StatelessWidget {
  const _BottomSessionDock({
    required this.creating,
    required this.projectTitle,
    required this.canPickProject,
    required this.onPickProject,
    required this.onCreate,
  });

  final bool creating;
  final String projectTitle;
  final bool canPickProject;
  final VoidCallback onPickProject;
  final VoidCallback onCreate;

  @override
  Widget build(BuildContext context) {
    return SafeArea(
      top: false,
      minimum: const EdgeInsets.only(bottom: 10),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 4, 16, 0),
        child: InputSurface(
          radius: 999,
          padding: const EdgeInsets.fromLTRB(8, 6, 6, 6),
          child: Row(
            children: [
              Expanded(
                child: Material(
                  color: Colors.transparent,
                  shape: const StadiumBorder(),
                  clipBehavior: Clip.antiAlias,
                  child: InkWell(
                    onTap: canPickProject && !creating ? onPickProject : null,
                    customBorder: const StadiumBorder(),
                    child: Padding(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 10,
                        vertical: 12,
                      ),
                      child: Row(
                        children: [
                          Icon(
                            Icons.folder_outlined,
                            size: 16,
                            color: context.deniaMuted,
                          ),
                          const SizedBox(width: 7),
                          Flexible(
                            child: Text(
                              projectTitle,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: const TextStyle(
                                fontSize: 13.5,
                                fontWeight: FontWeight.w500,
                              ),
                            ),
                          ),
                          if (canPickProject) ...[
                            const SizedBox(width: 3),
                            Icon(
                              Icons.unfold_more_rounded,
                              size: 15,
                              color: context.deniaTertiary,
                            ),
                          ],
                        ],
                      ),
                    ),
                  ),
                ),
              ),
              const SizedBox(width: 8),
              ConstrainedBox(
                constraints: const BoxConstraints(minHeight: 44),
                child: FilledButton.icon(
                  onPressed: creating ? null : onCreate,
                  style: FilledButton.styleFrom(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 16,
                      vertical: 8,
                    ),
                    minimumSize: const Size(0, 44),
                    shape: const StadiumBorder(),
                  ),
                  icon: creating
                      ? SizedBox(
                          width: 14,
                          height: 14,
                          child: CircularProgressIndicator(
                            strokeWidth: 2,
                            color: context.scheme.onPrimary,
                          ),
                        )
                      : const Icon(Icons.add_rounded, size: 18),
                  label: const Text('新会话'),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _SheetTitleBar extends StatelessWidget {
  const _SheetTitleBar({
    required this.title,
    required this.onClose,
    this.subtitle,
  });

  final String title;
  final String? subtitle;
  final VoidCallback onClose;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(20, 4, 14, 14),
      child: Row(
        children: [
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  title,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: const TextStyle(
                    fontSize: 17,
                    fontWeight: FontWeight.w600,
                    letterSpacing: -0.25,
                  ),
                ),
                if (subtitle != null) ...[
                  const SizedBox(height: 2),
                  Text(
                    subtitle!,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(
                      fontSize: 12,
                      color: context.deniaTertiary,
                    ),
                  ),
                ],
              ],
            ),
          ),
          IconButton(
            tooltip: '关闭',
            onPressed: onClose,
            icon: Icon(
              Icons.close_rounded,
              size: 19,
              color: context.deniaMuted,
            ),
          ),
        ],
      ),
    );
  }
}

class _SubtlePill extends StatelessWidget {
  const _SubtlePill({required this.label});

  final String label;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 4),
      decoration: ShapeDecoration(
        color: context.deniaHoverFill,
        shape: StadiumBorder(
          side: BorderSide(color: context.deniaBorderSubtle, width: 0.8),
        ),
      ),
      child: Text(
        label,
        style: monoStyle(context, size: 11, color: context.deniaMuted),
      ),
    );
  }
}

class _WorkstationManageCard extends StatelessWidget {
  const _WorkstationManageCard({
    required this.server,
    required this.active,
    required this.usingRelay,
    required this.onSelect,
    required this.onUnpair,
  });

  final PairedServer server;
  final bool active;
  final bool usingRelay;
  final VoidCallback onSelect;
  final VoidCallback onUnpair;

  @override
  Widget build(BuildContext context) {
    return Material(
      color: active ? context.deniaActiveFill : context.deniaRaised,
      borderRadius: BorderRadius.circular(16),
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: onSelect,
        child: Container(
          padding: const EdgeInsets.fromLTRB(14, 12, 8, 12),
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(16),
            border: Border.all(
              color: active
                  ? context.deniaBorderStrong
                  : context.deniaBorderSubtle,
              width: 0.8,
            ),
          ),
          child: Row(
            children: [
              Icon(
                Icons.desktop_windows_rounded,
                size: 19,
                color: active ? context.deniaText : context.deniaMuted,
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        Flexible(
                          child: Text(
                            server.label,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: const TextStyle(
                              fontSize: 14,
                              fontWeight: FontWeight.w600,
                            ),
                          ),
                        ),
                        if (active) ...[
                          const SizedBox(width: 8),
                          Container(
                            padding: const EdgeInsets.symmetric(
                              horizontal: 7,
                              vertical: 2,
                            ),
                            decoration: ShapeDecoration(
                              color: context.deniaSuccess.withValues(
                                alpha: 0.12,
                              ),
                              shape: const StadiumBorder(),
                            ),
                            child: Text(
                              usingRelay ? '当前 · 中继' : '当前在线',
                              style: TextStyle(
                                fontSize: 10.5,
                                fontWeight: FontWeight.w500,
                                color: context.deniaSuccess,
                              ),
                            ),
                          ),
                        ],
                      ],
                    ),
                    const SizedBox(height: 2),
                    Text(
                      server.fingerprint ?? server.shortId,
                      style: monoStyle(
                        context,
                        size: 11,
                        color: context.deniaTertiary,
                      ),
                    ),
                  ],
                ),
              ),
              IconButton(
                tooltip: '解除配对',
                onPressed: onUnpair,
                icon: Icon(
                  Icons.link_off_rounded,
                  size: 18,
                  color: context.deniaMuted,
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _SheetActionTile extends StatelessWidget {
  const _SheetActionTile({
    required this.icon,
    required this.title,
    required this.subtitle,
    required this.onTap,
    this.danger = false,
    this.monoSubtitle = false,
  });

  final IconData icon;
  final String title;
  final String subtitle;
  final VoidCallback onTap;
  final bool danger;
  final bool monoSubtitle;

  @override
  Widget build(BuildContext context) {
    final fg = danger ? context.deniaDanger : context.deniaText;
    return Material(
      color: danger
          ? context.deniaDanger.withValues(alpha: 0.07)
          : context.deniaRaised,
      borderRadius: BorderRadius.circular(16),
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: onTap,
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(16),
            border: Border.all(
              color: danger
                  ? context.deniaDanger.withValues(alpha: 0.24)
                  : context.deniaBorderSubtle,
              width: 0.8,
            ),
          ),
          child: Row(
            children: [
              Icon(
                icon,
                size: 19,
                color: danger ? context.deniaDanger : context.deniaMuted,
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      title,
                      style: TextStyle(
                        fontSize: 14,
                        fontWeight: FontWeight.w500,
                        color: fg,
                      ),
                    ),
                    const SizedBox(height: 2),
                    Text(
                      subtitle,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: monoSubtitle
                          ? monoStyle(
                              context,
                              size: 11,
                              color: context.deniaTertiary,
                            )
                          : TextStyle(fontSize: 12, color: context.deniaMuted),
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
    );
  }
}

class _HomeEmpty extends StatelessWidget {
  const _HomeEmpty({
    required this.project,
    required this.hasQuery,
    required this.onClearQuery,
    required this.onCreate,
  });

  final ProjectRecord? project;
  final bool hasQuery;
  final VoidCallback onClearQuery;
  final VoidCallback onCreate;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(32, 48, 32, 130),
      child: Column(
        mainAxisAlignment: MainAxisAlignment.center,
        children: [
          if (hasQuery)
            Icon(
              Icons.search_off_rounded,
              size: 36,
              color: context.deniaTertiary,
            )
          else
            const DeniaLogo(size: 46),
          const SizedBox(height: 18),
          Text(
            hasQuery
                ? '没有匹配的会话'
                : project == null
                ? '开启一段新对话'
                : '「${project!.title}」暂无会话',
            textAlign: TextAlign.center,
            style: const TextStyle(
              fontSize: 19,
              fontWeight: FontWeight.w600,
              letterSpacing: -0.35,
            ),
          ),
          const SizedBox(height: 6),
          Text(
            hasQuery
                ? '换个关键词试试，或清除搜索条件查看全部会话。'
                : '连接已就绪，发起新对话即可调度桌面端 Denia 代理。',
            textAlign: TextAlign.center,
            style: TextStyle(
              fontSize: 13,
              height: 1.55,
              color: context.deniaMuted,
            ),
          ),
          const SizedBox(height: 20),
          if (hasQuery)
            OutlinedButton(onPressed: onClearQuery, child: const Text('清除搜索'))
          else
            FilledButton.icon(
              onPressed: onCreate,
              icon: const Icon(Icons.add_rounded, size: 18),
              label: const Text('新建会话'),
            ),
        ],
      ),
    );
  }
}

class _ErrorStrip extends StatelessWidget {
  const _ErrorStrip({
    required this.message,
    required this.onRetry,
    required this.onClose,
  });

  final String message;
  final VoidCallback onRetry;
  final VoidCallback onClose;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.fromLTRB(14, 8, 6, 8),
      decoration: BoxDecoration(
        color: context.deniaDanger.withValues(alpha: 0.08),
        borderRadius: BorderRadius.circular(14),
        border: Border.all(
          color: context.deniaDanger.withValues(alpha: 0.24),
          width: 0.8,
        ),
      ),
      child: Row(
        children: [
          Icon(
            Icons.error_outline_rounded,
            size: 16,
            color: context.deniaDanger,
          ),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              message,
              style: TextStyle(
                fontSize: 12.5,
                color: context.deniaDanger,
                height: 1.4,
              ),
            ),
          ),
          IconButton(
            tooltip: '重试',
            visualDensity: VisualDensity.compact,
            onPressed: onRetry,
            icon: Icon(
              Icons.refresh_rounded,
              size: 17,
              color: context.deniaDanger,
            ),
          ),
          IconButton(
            tooltip: '关闭',
            visualDensity: VisualDensity.compact,
            onPressed: onClose,
            icon: Icon(
              Icons.close_rounded,
              size: 16,
              color: context.deniaDanger,
            ),
          ),
        ],
      ),
    );
  }
}
