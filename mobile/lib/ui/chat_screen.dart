import 'dart:async';

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import '../core/errors.dart';
import '../data/api_client.dart';
import '../models/ask.dart';
import '../models/knowledge.dart';
import '../models/session.dart';
import '../models/slash.dart';
import '../models/transcript.dart';
import '../state/app_controller.dart';
import '../state/chat_controller.dart';
import '../theme.dart';
import 'knowledge_screen.dart';
import 'stream_follow.dart';
import 'widgets/approval_card.dart';
import 'widgets/ask_entry.dart';
import 'widgets/ask_sheet.dart';
import 'widgets/chat_empty_state.dart';
import 'widgets/chat_header_bar.dart';
import 'widgets/composer.dart';
import 'widgets/context_ring.dart';
import 'widgets/denia_logo.dart';
import 'widgets/goal_sheet.dart';
import 'widgets/knowledge_chips.dart';
import 'widgets/knowledge_picker_sheet.dart';
import 'widgets/model_picker.dart';
import 'widgets/plan_review_sheet.dart';
import 'widgets/slash_menu.dart';
import 'widgets/tool_card.dart';
import 'widgets/tool_group.dart';
import 'widgets/transcript_items.dart';
import 'widgets/turn_process.dart';

class ChatScreen extends StatefulWidget {
  const ChatScreen({super.key, required this.app, required this.summary});

  final AppController app;
  final SessionSummary summary;

  @override
  State<ChatScreen> createState() => _ChatScreenState();
}

class _ChatScreenState extends State<ChatScreen>
    with WidgetsBindingObserver, TickerProviderStateMixin {
  late final ChatController _chat;
  final TextEditingController _input = TextEditingController();
  final FocusNode _focus = FocusNode();
  final ScrollController _scroll = ScrollController();
  late final StreamFollower _follower = StreamFollower(
    vsync: this,
    controller: _scroll,
    onStickChanged: _onStickChanged,
  );
  Timer? _graceTimer;
  bool _graceElapsed = false;
  bool _approvalBusy = false;
  bool _planSheetOpen = false;
  ({int start, String query})? _activeSlash;
  bool _askSheetOpen = false;
  final Map<String, AskDraft> _askDrafts = {};
  bool _creatingSession = false;
  bool _rewindBusy = false;
  int? _rewindMessageSeq;
  bool _atBottom = true;
  AppPhase? _lastPhase;
  ModelCatalog? _lastCatalog;
  int _lastKnowledgeRevision = 0;
  final GlobalKey _dockKey = GlobalKey();
  double _dockHeight = 0;
  Timer? _dockMeasureTimer;

  List<KnowledgeBase> _knowledgeBases = const [];
  Set<String> _knowledgeBaseIds = <String>{};
  bool _knowledgeLoading = false;
  String? _knowledgeError;

  bool _optimizing = false;
  bool _applyingDraft = false;
  String? _optimizeDraft;
  String? _optimizedOriginal;
  String? _optimizedText;
  PromptOptimization? _optimizeRequest;
  int _optimizeGeneration = 0;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _lastPhase = widget.app.phase;
    _lastCatalog = widget.app.catalog;
    _lastKnowledgeRevision = widget.app.knowledgeRevision;
    widget.app.addListener(_onAppChanged);
    _chat = ChatController(
      sessionId: widget.summary.id,
      summary: widget.summary,
      apiProvider: () => widget.app.api,
      onAuthLost: _onAuthLost,
      catalogProvider: () => widget.app.catalog,
      initiallyRunning: widget.app.isRunning(widget.summary.id),
    );
    _chat.load();
    if (widget.app.catalog == null) {
      unawaited(widget.app.ensureCatalog());
    }
    _chat.addListener(_onChatChanged);
    _input.addListener(_onSlashChanged);
    _input.addListener(_onDraftChanged);
    _focus.addListener(_onSlashChanged);
    _graceTimer = Timer(const Duration(seconds: 2), () {
      if (mounted) setState(() => _graceElapsed = true);
    });
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    widget.app.removeListener(_onAppChanged);
    _graceTimer?.cancel();
    _dockMeasureTimer?.cancel();
    _chat.removeListener(_onChatChanged);
    _chat.dispose();
    _follower.dispose();
    _optimizeGeneration += 1;
    final optimize = _optimizeRequest;
    _optimizeRequest = null;
    optimize?.cancel();
    _input.removeListener(_onSlashChanged);
    _input.removeListener(_onDraftChanged);
    _focus.removeListener(_onSlashChanged);
    _input.dispose();
    _focus.dispose();
    _scroll.dispose();
    super.dispose();
  }

  void _onSlashChanged() {
    final value = _input.value;
    final token =
        _focus.hasFocus &&
            value.selection.isCollapsed &&
            value.selection.isValid &&
            value.composing.isCollapsed
        ? activeSlashToken(value.text, value.selection.extentOffset)
        : null;
    if (token == _activeSlash) return;
    final opening = token != null && _activeSlash == null;
    setState(() => _activeSlash = token);
    if (opening) unawaited(_chat.refreshSkills());
  }

  void _onDraftChanged() {
    if (_applyingDraft) return;
    final text = _input.text;
    if (_optimizing && _optimizeDraft != null && text != _optimizeDraft) {
      _cancelOptimize(quiet: true);
    }
    if (_optimizedText != null && text != _optimizedText) {
      setState(() {
        _optimizedText = null;
        _optimizedOriginal = null;
      });
    }
  }

  bool get _canOptimize =>
      widget.app.online &&
      !_chat.running &&
      !_chat.sending &&
      !_optimizing &&
      _input.text.trim().isNotEmpty &&
      _chat.selection != null;

  void _optimizeOrCancel() {
    if (_optimizing) {
      _cancelOptimize();
      return;
    }
    if (_optimizedText != null) {
      _undoOptimize();
      return;
    }
    unawaited(_optimize());
  }

  Future<void> _optimize() async {
    if (!_canOptimize) return;
    final selection = _chat.selection;
    if (selection == null) return;
    final original = _input.text;
    final generation = ++_optimizeGeneration;
    setState(() {
      _optimizing = true;
      _optimizeDraft = original;
      _optimizedText = null;
      _optimizedOriginal = null;
    });
    final PromptOptimization request;
    try {
      request = widget.app.api.optimizePrompt(
        prompt: original,
        sessionId: _chat.sessionId,
        selection: selection,
      );
    } catch (error) {
      if (mounted && generation == _optimizeGeneration) {
        setState(() {
          _optimizing = false;
          _optimizeDraft = null;
        });
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(describeFailure(error))));
      }
      return;
    }
    _optimizeRequest = request;
    try {
      final optimized = await request.result;
      if (!mounted ||
          generation != _optimizeGeneration ||
          !identical(_optimizeRequest, request)) {
        return;
      }
      if (_input.text != original) return;
      _applyingDraft = true;
      _input.value = TextEditingValue(
        text: optimized,
        selection: TextSelection.collapsed(offset: optimized.length),
      );
      _applyingDraft = false;
      setState(() {
        _optimizedOriginal = original;
        _optimizedText = optimized;
        _optimizeDraft = null;
        _optimizing = false;
        _optimizeRequest = null;
      });
      _focus.requestFocus();
    } catch (error) {
      if (!mounted || generation != _optimizeGeneration) return;
      if (!identical(_optimizeRequest, request)) return;
      setState(() {
        _optimizing = false;
        _optimizeDraft = null;
        _optimizeRequest = null;
      });
      final message = describeFailure(error);
      if (!message.contains('已取消')) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(message)));
      }
    } finally {
      if (generation == _optimizeGeneration) {
        _optimizeRequest = null;
        _optimizeDraft = null;
        if (mounted && _optimizing) {
          setState(() => _optimizing = false);
        }
      }
    }
  }

  void _cancelOptimize({bool quiet = false}) {
    final request = _optimizeRequest;
    _optimizeRequest = null;
    _optimizeGeneration += 1;
    request?.cancel();
    if (mounted) {
      setState(() {
        _optimizing = false;
        _optimizeDraft = null;
      });
      if (!quiet) {
        ScaffoldMessenger.of(context)
            .showSnackBar(const SnackBar(content: Text('已取消优化')));
      }
    }
  }

  void _undoOptimize() {
    final original = _optimizedOriginal;
    if (original == null) return;
    _applyingDraft = true;
    _input.value = TextEditingValue(
      text: original,
      selection: TextSelection.collapsed(offset: original.length),
    );
    _applyingDraft = false;
    setState(() {
      _optimizedOriginal = null;
      _optimizedText = null;
    });
    _focus.requestFocus();
  }

  Future<List<KnowledgeBase>> _reloadKnowledgeBases() async {
    if (!widget.app.online) throw TransportException('尚未连接到桌面端');
    final bases = await widget.app.api.listKnowledgeBases();
    if (mounted) {
      setState(() {
        _knowledgeBases = bases;
        _knowledgeBaseIds.removeWhere(
          (id) => !bases.any((base) => base.id == id),
        );
        _knowledgeError = null;
        _knowledgeLoading = false;
      });
    }
    return bases;
  }

  Future<void> _ensureKnowledgeBases() async {
    if (_knowledgeLoading) return;
    if (!widget.app.online) {
      if (mounted) {
        setState(() => _knowledgeError = '连接断开，暂时无法读取知识库');
      }
      return;
    }
    setState(() {
      _knowledgeLoading = true;
      _knowledgeError = null;
    });
    try {
      await _reloadKnowledgeBases();
    } catch (error) {
      if (!mounted) return;
      setState(() => _knowledgeError = describeFailure(error));
    } finally {
      if (mounted) setState(() => _knowledgeLoading = false);
    }
  }

  Future<void> _openKnowledgePicker() async {
    if (!widget.app.online) {
      ScaffoldMessenger.of(context)
          .showSnackBar(const SnackBar(content: Text('连接断开，暂时无法读取知识库')));
      return;
    }
    await _ensureKnowledgeBases();
    if (!mounted) return;
    if (_knowledgeBases.isEmpty && _knowledgeError != null) {
      ScaffoldMessenger.of(context)
          .showSnackBar(SnackBar(content: Text(_knowledgeError!)));
      return;
    }
    final result = await showKnowledgePicker(
      context,
      bases: _knowledgeBases,
      selectedIds: _knowledgeBaseIds,
      reload: _reloadKnowledgeBases,
    );
    if (result == null || !mounted) return;
    if (result.manage) {
      setState(() => _knowledgeBaseIds = result.selectedIds);
      await Navigator.of(context).push(
        MaterialPageRoute<void>(
          builder: (_) => KnowledgeScreen(app: widget.app),
        ),
      );
      if (!mounted) return;
      await _ensureKnowledgeBases();
      if (!mounted) return;
      if (_knowledgeBases.isNotEmpty) {
        await _openKnowledgePicker();
      }
      return;
    }
    setState(() {
      _knowledgeBaseIds = result.selectedIds;
    });
  }

  List<SlashEntry> get _slashMatches {
    final token = _activeSlash;
    if (token == null) return const [];
    return matchSlashEntries(_chat.slashEntries, token.query);
  }

  Future<void> _pickSlash(SlashEntry entry) async {
    final token = _activeSlash;
    if (token == null) return;
    HapticFeedback.selectionClick();
    final caret = _input.selection.extentOffset.clamp(0, _input.text.length);
    final tail = _input.text.substring(caret);
    final suffix = RegExp(r'^[a-zA-Z0-9_-]*').firstMatch(tail)!.end;
    final next = tail.substring(suffix);

    if (entry.isImmediate) {
      final before = _input.text.substring(0, token.start);
      final merged = before.endsWith(' ') && next.startsWith(' ')
          ? '$before${next.substring(1)}'
          : '$before$next';
      _input.value = TextEditingValue(
        text: merged,
        selection: TextSelection.collapsed(
          offset: token.start.clamp(0, merged.length),
        ),
      );
      final messenger = ScaffoldMessenger.of(context);
      final error = await _chat.compactContext();
      if (!mounted) return;
      messenger.showSnackBar(SnackBar(content: Text(error ?? '正在压缩会话上下文…')));
      return;
    }

    final space = next.isEmpty || !RegExp(r'^\s').hasMatch(next) ? ' ' : '';
    final text =
        '${_input.text.substring(0, token.start)}/${entry.name}$space$next';
    _input.value = TextEditingValue(
      text: text,
      selection: TextSelection.collapsed(
        offset: token.start + entry.name.length + 1 + space.length,
      ),
    );
    _focus.requestFocus();
  }

  Future<void> _toggleGoalRun() async {
    final goal = _chat.goal;
    if (goal == null || _chat.goalBusy) return;
    HapticFeedback.selectionClick();
    final action = goal.status == 'active' ? 'pause' : 'resume';
    final error = await _chat.changeGoal(action);
    if (!mounted || error == null) return;
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(error)));
  }

  void _onStickChanged(bool stick) {
    if (!mounted || stick == _atBottom) return;
    setState(() => _atBottom = stick);
  }

  void _onChatChanged() {
    if (!mounted) return;
    _askDrafts.removeWhere((id, _) => !_chat.isAskPending(id));
    setState(() {});
    _follower.setActive(_chat.running);
    _follower.follow();
  }

  void _scrollToLatest() {
    _follower.snapToBottom();
    setState(() => _atBottom = true);
  }

  void _scrollToTurnRatio(double ratio) {
    if (!_scroll.hasClients) return;
    HapticFeedback.selectionClick();
    if (ratio >= 0.99) {
      _scrollToLatest();
      return;
    }
    _follower.release();
    final target = (_scroll.position.maxScrollExtent * ratio).clamp(
      0.0,
      _scroll.position.maxScrollExtent,
    );
    _scroll.animateTo(
      target,
      duration: const Duration(milliseconds: 260),
      curve: Curves.easeOutCubic,
    );
  }

  void _loadOlder() {
    _follower.release();
    _chat.loadOlder();
  }

  Future<void> _confirmRewind(UserMessageItem message) async {
    if (_rewindBusy) return;
    setState(() {
      _rewindBusy = true;
      _rewindMessageSeq = null;
    });
    HapticFeedback.selectionClick();
    try {
      final changes = await widget.app.api.checkpointDiff(
        widget.summary.id,
        message.seq,
      );
      if (!mounted) return;
      final confirmed = await showModalBottomSheet<bool>(
        context: context,
        showDragHandle: true,
        isScrollControlled: true,
        builder: (context) => _RewindSheet(
          message: message.text,
          changes: changes,
          running: _chat.running,
        ),
      );
      if (confirmed != true || !mounted) return;

      HapticFeedback.mediumImpact();
      final messenger = ScaffoldMessenger.of(context);
      messenger.showSnackBar(
        const SnackBar(
          duration: Duration(minutes: 1),
          content: Row(
            children: [
              SizedBox(
                width: 14,
                height: 14,
                child: CircularProgressIndicator(strokeWidth: 2),
              ),
              SizedBox(width: 10),
              Text('正在回退…'),
            ],
          ),
        ),
      );
      final outcome = await _chat.rewindTo(message.seq);
      messenger.hideCurrentSnackBar();
      if (!mounted) return;
      if (outcome.error != null) {
        messenger.showSnackBar(SnackBar(content: Text(outcome.error!)));
        return;
      }
      final result = outcome.result;
      if (result == null) return;
      final text = result.toMessage ?? message.text;
      _input.value = TextEditingValue(
        text: text,
        selection: TextSelection.collapsed(offset: text.length),
      );
      _atBottom = true;
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) _scrollToLatest();
      });
      final restored = result.changedFiles.length;
      messenger.showSnackBar(
        SnackBar(
          content: Text(
            restored == 0 ? '已回退，消息已放回输入框' : '已回退，恢复 $restored 个文件；消息已放回输入框',
          ),
        ),
      );
      unawaited(widget.app.refreshSessions());
    } on ApiException catch (error) {
      if (!mounted) return;
      if (error.isAuthFailure) {
        _onAuthLost();
      } else {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(error.message)));
      }
    } catch (error) {
      if (!mounted) return;
      ScaffoldMessenger.of(context)
          .showSnackBar(SnackBar(content: Text(describeFailure(error))));
    } finally {
      if (mounted) setState(() => _rewindBusy = false);
    }
  }

  void _fillSuggestion(String text) {
    _input.value = TextEditingValue(
      text: text,
      selection: TextSelection.collapsed(offset: text.length),
    );
    _focus.requestFocus();
  }

  Future<void> _createNewSession() async {
    if (_creatingSession) return;
    setState(() => _creatingSession = true);
    final projectId = widget.summary.projectId ?? widget.app.defaultProject?.id;
    final session = await widget.app.createSession(projectId: projectId);
    if (!mounted) return;
    setState(() => _creatingSession = false);
    if (session == null) {
      ScaffoldMessenger.of(
        context,
      ).showSnackBar(SnackBar(content: Text(widget.app.lastError ?? '新建会话失败')));
      return;
    }
    await Navigator.of(context).pushReplacement(
      MaterialPageRoute<void>(
        builder: (_) => ChatScreen(app: widget.app, summary: session),
      ),
    );
  }

  void _onAppChanged() {
    if (!mounted) return;
    final phase = widget.app.phase;
    final catalog = widget.app.catalog;
    final knowledgeRevision = widget.app.knowledgeRevision;
    final knowledgeChanged = knowledgeRevision != _lastKnowledgeRevision;
    if (!knowledgeChanged &&
        phase == _lastPhase &&
        identical(catalog, _lastCatalog)) {
      return;
    }
    _lastPhase = phase;
    _lastCatalog = catalog;
    _lastKnowledgeRevision = knowledgeRevision;
    if (phase == AppPhase.authLost) {
      Navigator.of(context).popUntil((route) => route.isFirst);
      return;
    }
    if (knowledgeChanged && _knowledgeBaseIds.isNotEmpty) {
      unawaited(_ensureKnowledgeBases());
    }
    setState(() {});
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.paused ||
        state == AppLifecycleState.hidden) {
      _chat.pause();
    } else if (state == AppLifecycleState.resumed) {
      _chat.resume();
    }
  }

  void _onAuthLost() {
    widget.app.markAuthLost();
    if (!mounted) return;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      Navigator.of(context).popUntil((route) => route.isFirst);
    });
  }

  @override
  Widget build(BuildContext context) {
    if (_dockHeight == 0) _scheduleDockMeasure();
    return AnimatedBuilder(
      animation: _chat,
      builder: (context, _) {
        final connected = widget.app.online && _chat.loaded;
        final pendingAsks = _chat.pendingAsks.toList(growable: false);
        final approval = _chat.pendingApproval;
        final goal = _chat.goal;
        final slashOpen = connected && _activeSlash != null;
        final slashMatches = slashOpen ? _slashMatches : const <SlashEntry>[];
        final linked = widget.app.online && _chat.connected;
        final isEmptyHero =
            !_chat.loading && _chat.items.isEmpty && _chat.error == null;
        final hasContent =
            _chat.items.isNotEmpty ||
            (widget.summary.excerpt?.trim().isNotEmpty ?? false) ||
            (widget.summary.title?.trim().isNotEmpty ?? false) ||
            widget.summary.lastSelection != null;
        return AnnotatedRegion<SystemUiOverlayStyle>(
          value: context.deniaSystemUi,
          child: Scaffold(
            backgroundColor: Colors.transparent,
            body: DeniaBackdrop(
              heroGlow: isEmptyHero,
              child: SafeArea(
                bottom: false,
                child: Column(
                  children: [
                    ChatHeaderBar(
                      title: _chat.title,
                      status: _headerStatus(linked),
                      running: _chat.running,
                      connected: linked,
                      hasContent: hasContent,
                      creating: _creatingSession,
                      modelLabel: _modelLabel() ?? '选择模型',
                      permissionLabel: _chat.permission.label,
                      onPermissionTap: _pickPermission,
                      onBack: () => Navigator.of(context).maybePop(),
                      onNewSession: _createNewSession,
                      onModelTap: _pickModel,
                    ),
                    if (_chat.error != null && _chat.items.isNotEmpty)
                      _ChatBanner(
                        text: _chat.error!,
                        actionLabel: '重试',
                        onAction: _chat.retry,
                        onClose: _chat.clearError,
                        danger: true,
                      )
                    else if (_graceElapsed && _chat.loaded && !_chat.connected)
                      _ChatBanner(
                        text: '实时流连接中断，正在后台重连…',
                        actionLabel: '立即重连',
                        onAction: _reconnect,
                      ),
                    Expanded(
                      child: Stack(
                        children: [
                          Positioned.fill(child: _buildTranscript(context)),
                          Positioned(
                            left: 0,
                            right: 0,
                            bottom: 0,
                            child:
                                NotificationListener<
                                  SizeChangedLayoutNotification
                                >(
                                  onNotification: (_) {
                                    _scheduleDockMeasure();
                                    return false;
                                  },
                                  child: SizeChangedLayoutNotifier(
                                    child: KeyedSubtree(
                                      key: _dockKey,
                                      child: Column(
                                        mainAxisSize: MainAxisSize.min,
                                        children: [
                                          if (goal != null && !slashOpen)
                                            GoalEntry(
                                              goal: goal,
                                              busy: _chat.goalBusy,
                                              onTap: _openGoal,
                                              onToggle: _toggleGoalRun,
                                            ),
                                          if (approval?.tool == 'exit_plan')
                                            PlanReviewEntry(
                                              approval: approval!,
                                              onTap: () => _openPlan(approval),
                                            )
                                          else if (approval != null)
                                            ApprovalCard(
                                              approval: approval,
                                              busy: _approvalBusy,
                                              onDecide: _decideApproval,
                                            ),
                                          if (pendingAsks.isNotEmpty)
                                            AskEntry(
                                              request: pendingAsks.first,
                                              pendingCount: pendingAsks.length,
                                              onTap: () =>
                                                  _openAsk(pendingAsks.first),
                                            ),
                                          AnimatedSize(
                                            duration:
                                                MediaQuery.disableAnimationsOf(
                                                  context,
                                                )
                                                ? Duration.zero
                                                : const Duration(
                                                    milliseconds: 160,
                                                  ),
                                            curve: Curves.easeOutCubic,
                                            alignment: Alignment.bottomCenter,
                                            child: slashOpen
                                                ? SlashCommandMenu(
                                                    entries: slashMatches,
                                                    query: _activeSlash!.query,
                                                    maxHeight:
                                                        (MediaQuery.sizeOf(
                                                                  context,
                                                                ).height -
                                                                MediaQuery.viewInsetsOf(
                                                                  context,
                                                                ).bottom -
                                                                210 -
                                                                (_knowledgeBaseIds
                                                                        .isEmpty
                                                                    ? 0
                                                                    : 50))
                                                            .clamp(
                                                              124.0,
                                                              236.0,
                                                            ),
                                                    onSelect: (entry) =>
                                                        unawaited(
                                                          _pickSlash(entry),
                                                        ),
                                                  )
                                                : const SizedBox(
                                                    width: double.infinity,
                                                  ),
                                          ),
                                          KnowledgeChips(
                                            bases: _knowledgeBases,
                                            selectedIds: _knowledgeBaseIds,
                                            onTap: _openKnowledgePicker,
                                            onRemove: (id) {
                                              setState(
                                                () => _knowledgeBaseIds = {
                                                  ..._knowledgeBaseIds,
                                                }..remove(id),
                                              );
                                            },
                                          ),
                                          Composer(
                                            controller: _input,
                                            focusNode: _focus,
                                            running: _chat.running,
                                            sending: _chat.sending,
                                            cancelling: _chat.cancelling,
                                            connected: connected,
                                            modelLabel: _modelLabel(),
                                            reasoningEffort: _chat
                                                .selection
                                                ?.reasoningEffort,
                                            onSend: _send,
                                            onStop: _stop,
                                            onAddTap: _composerActions,
                                            onModelTap: _pickModel,
                                            contextUsage: _chat.contextUsage,
                                            onContextTap: _openContext,
                                            canOptimize: _canOptimize,
                                            optimizing: _optimizing,
                                            optimized: _optimizedText != null,
                                            onOptimize: _optimizeOrCancel,
                                            onCancelOptimize: _cancelOptimize,
                                            onUndoOptimize: _undoOptimize,
                                          ),
                                        ],
                                      ),
                                    ),
                                  ),
                                ),
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ),
        );
      },
    );
  }

  String _headerStatus(bool linked) {
    return [
      if (_chat.location.isNotEmpty && _chat.location != 'default')
        _chat.location,
      if (_chat.running)
        '思考与执行中'
      else if (linked)
        widget.app.usingRelay ? '中继已连接' : '已连接'
      else if (!_chat.loaded)
        '同步中'
      else
        '重连中',
    ].join(' · ');
  }

  double _composerDockInset(BuildContext context) {
    final safeBottom = MediaQuery.viewPaddingOf(context).bottom;
    return (_dockHeight > 0 ? _dockHeight : 146.0 + safeBottom) + 10;
  }

  void _scheduleDockMeasure() {
    _dockMeasureTimer?.cancel();
    _dockMeasureTimer = Timer(const Duration(milliseconds: 70), _measureDock);
  }

  void _measureDock() {
    if (!mounted) return;
    final render = _dockKey.currentContext?.findRenderObject();
    if (render is! RenderBox || !render.hasSize) return;
    final next = render.size.height;
    if ((next - _dockHeight).abs() < 0.5) return;
    setState(() => _dockHeight = next);
    if (_atBottom) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (!mounted || !_scroll.hasClients) return;
        _scroll.jumpTo(_scroll.position.maxScrollExtent);
      });
    }
  }

  Widget _buildTranscript(BuildContext context) {
    final items = _chat.items;
    if (_chat.loading && items.isEmpty) {
      return Center(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const DeniaInkMark(size: 28),
            const SizedBox(height: 14),
            Text(
              '正在加载对话…',
              style: TextStyle(fontSize: 13, color: context.deniaMuted),
            ),
          ],
        ),
      );
    }
    if (items.isEmpty) {
      if (_chat.error != null) {
        return _CenteredError(message: _chat.error!, onRetry: _chat.retry);
      }
      return ChatEmptyState(
        onSuggestion: _fillSuggestion,
        bottomInset: _composerDockInset(context) + 16,
      );
    }
    final rows = _displayRows(items);
    final turnIndices = <int>[];
    for (var i = 0; i < rows.length; i += 1) {
      final row = rows[i];
      if (row is _ItemDisplayRow && row.item is UserMessageItem) {
        turnIndices.add(i);
      }
    }

    return Stack(
      children: [
        ListView.builder(
          controller: _scroll,
          reverse: false,
          scrollCacheExtent: const ScrollCacheExtent.pixels(800),
          padding: EdgeInsets.fromLTRB(
            16,
            16,
            turnIndices.length >= 2 ? 22 : 16,
            _composerDockInset(context) + 20,
          ),
          keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
          itemCount: rows.length + (_chat.hasMoreBefore ? 1 : 0),
          itemBuilder: (context, index) {
            final leading = _chat.hasMoreBefore ? 1 : 0;
            if (index == 0 && leading == 1) {
              return _LoadOlderButton(
                loading: _chat.loading,
                onPressed: _loadOlder,
              );
            }
            final row = rows[index - leading];
            return KeyedSubtree(
              key: ValueKey(row.key),
              child: RepaintBoundary(child: _rowWidget(row)),
            );
          },
        ),
        if (turnIndices.length >= 2)
          Positioned(
            right: 2,
            top: 24,
            bottom: _composerDockInset(context) + 52,
            child: Center(
              child: _TurnAxisRail(
                turnIndices: turnIndices,
                totalRows: rows.length,
                atBottom: _atBottom,
                onSelectRatio: _scrollToTurnRatio,
              ),
            ),
          ),
        Positioned(
          right: 14,
          bottom: _composerDockInset(context) + 8,
          child: AnimatedOpacity(
            opacity: _atBottom ? 0 : 1,
            duration: const Duration(milliseconds: 160),
            child: IgnorePointer(
              ignoring: _atBottom,
              child: _ScrollLatestButton(onTap: _scrollToLatest),
            ),
          ),
        ),
      ],
    );
  }

  List<_DisplayRow> _displayRows(List<TranscriptItem> items) {
    final rows = <_DisplayRow>[];
    var index = 0;
    while (index < items.length) {
      final item = items[index];
      if (item is UserMessageItem) {
        rows.add(_ItemDisplayRow(item));
        index += 1;
        var end = index;
        while (end < items.length && items[end] is! UserMessageItem) {
          end += 1;
        }
        rows.addAll(
          _segmentRows(items.sublist(index, end), isLast: end == items.length),
        );
        index = end;
        continue;
      }
      var end = index;
      while (end < items.length && items[end] is! UserMessageItem) {
        end += 1;
      }
      rows.addAll(
        _segmentRows(items.sublist(index, end), isLast: end == items.length),
      );
      index = end;
    }
    return rows;
  }

  List<_DisplayRow> _segmentRows(
    List<TranscriptItem> segment, {
    required bool isLast,
  }) {
    if (segment.isEmpty) return const [];
    final active =
        segment.any(
          (item) =>
              (item is AssistantItem && item.streaming) ||
              (item is ToolItem && item.isRunning),
        ) ||
        (isLast && _chat.running);
    final problem = segment.any(
      (item) =>
          (item is AssistantItem && item.interrupted) ||
          (item is NoticeItem &&
              (item.kind == NoticeKind.error ||
                  item.kind == NoticeKind.warning)),
    );
    if (active || problem) return _contentRows(segment);

    AssistantItem? answer;
    for (final item in segment) {
      if (item is AssistantItem && _assistantHasText(item)) answer = item;
    }
    if (answer == null || !identical(segment.last, answer)) {
      return _contentRows(segment);
    }
    final answerIndex = segment.indexOf(answer);
    final rows = <_DisplayRow>[];
    var start = 0;
    // Keep user decisions between the work blocks they separated.
    for (var index = 0; index < answerIndex; index++) {
      final item = segment[index];
      if (item is ToolItem && item.ask != null) {
        rows.addAll(
          _finishedProcessRows(segment.sublist(start, index), answer.turn),
        );
        rows.add(_ItemDisplayRow(item));
        start = index + 1;
      }
    }
    rows.addAll(
      _finishedProcessRows(segment.sublist(start, answerIndex), answer.turn),
    );
    rows.add(_ItemDisplayRow(answer, actions: true));
    return rows;
  }

  List<_DisplayRow> _finishedProcessRows(
    List<TranscriptItem> process,
    int turn,
  ) {
    final tools = process.whereType<ToolItem>().length;
    final messages = process
        .whereType<AssistantItem>()
        .where(_assistantHasText)
        .length;
    if (tools == 0 && messages < 2) return _contentRows(process);
    return [
      _TurnProcessDisplayRow(
        processKey: 'tp:$turn:${process.first.seq}',
        label: [
          '已完成',
          if (tools > 0) '$tools 个工具调用',
          if (messages > 0) '$messages 条消息',
        ].join(' · '),
        rows: _contentRows(process),
      ),
    ];
  }

  List<_DisplayRow> _contentRows(List<TranscriptItem> items) {
    final rows = <_DisplayRow>[];
    var index = 0;
    while (index < items.length) {
      final item = items[index];
      if (item is ToolItem && item.ask == null) {
        var end = index + 1;
        while (end < items.length &&
            items[end] is ToolItem &&
            (items[end] as ToolItem).ask == null) {
          end += 1;
        }
        final run = items.sublist(index, end).cast<ToolItem>();
        if (run.length >= 3) {
          rows.add(_ToolGroupDisplayRow(run));
        } else {
          for (final tool in run) {
            rows.add(_ItemDisplayRow(tool));
          }
        }
        index = end;
        continue;
      }
      rows.add(_ItemDisplayRow(item));
      index += 1;
    }
    return rows;
  }

  bool _assistantHasText(AssistantItem item) {
    return item.blocks.any(
      (block) =>
          block.kind == AssistantBlockKind.text && block.text.trim().isNotEmpty,
    );
  }

  Widget _rowWidget(_DisplayRow row) {
    if (row is _ToolGroupDisplayRow) {
      return ToolGroupView(tools: row.tools);
    }
    if (row is _TurnProcessDisplayRow) {
      return TurnProcessView(
        label: row.label,
        children: [for (final child in row.rows) _rowWidget(child)],
      );
    }
    final item = (row as _ItemDisplayRow).item;
    if (item is UserMessageItem) {
      return UserMessageView(
        item: item,
        showRewind: !_rewindBusy && _rewindMessageSeq == item.seq,
        onTap: _rewindBusy
            ? null
            : () {
                setState(() {
                  _rewindMessageSeq = _rewindMessageSeq == item.seq
                      ? null
                      : item.seq;
                });
              },
        onRewind: _rewindBusy
            ? null
            : () {
                setState(() => _rewindMessageSeq = null);
                _confirmRewind(item);
              },
      );
    }
    if (item is AssistantItem) {
      if (!item.hasVisibleContent && !item.streaming) {
        return const SizedBox.shrink();
      }
      return AssistantMessageView(item: item, showActions: row.actions);
    }
    if (item is ToolItem) {
      final ask = item.ask;
      if (ask != null) {
        return AskHistoryTile(
          request: ask,
          resolution: item.askResolution,
          running: item.isRunning,
        );
      }
      return ToolCard(item: item);
    }
    if (item is NoticeItem) return NoticeView(item: item);
    return const SizedBox.shrink();
  }

  String? _modelLabel() {
    final selection = _chat.selection;
    if (selection == null) return null;
    return widget.app.catalog?.labelOf(selection) ?? selection.model;
  }

  Future<void> _send() async {
    if (_chat.sending) return;
    final text = _input.text.trim();
    if (text.isEmpty) return;
    if (_optimizing) _cancelOptimize(quiet: true);
    HapticFeedback.lightImpact();
    setState(() {
      _optimizedOriginal = null;
      _optimizedText = null;
    });
    _input.clear();
    _atBottom = true;
    _follower.snapToBottom();
    final error = await _chat.send(
      text,
      knowledgeBaseIds: _knowledgeBaseIds.toList(growable: false),
    );
    if (!mounted) return;
    if (error != null) {
      if (_input.text.trim().isEmpty) _input.text = text;
      ScaffoldMessenger.of(context)
          .showSnackBar(SnackBar(content: Text(error)));
      return;
    }
    final command = parseLeadingCommand(text);
    if (command?.kind == 'goal' && command!.rest.isEmpty) {
      await _openGoal(refresh: false);
      return;
    }
    _focus.requestFocus();
  }

  Future<void> _stop() async {
    HapticFeedback.mediumImpact();
    final error = await _chat.cancelTurn();
    if (!mounted) return;
    if (error != null) {
      ScaffoldMessenger.of(context)
          .showSnackBar(SnackBar(content: Text(error)));
    }
  }

  Future<void> _openAsk(AskRequest request) async {
    if (_askSheetOpen || !_chat.isAskPending(request.id)) return;
    final draft = _askDrafts.putIfAbsent(request.id, AskDraft.new);
    _askSheetOpen = true;
    _focus.unfocus();
    try {
      await showModalBottomSheet<void>(
        context: context,
        isScrollControlled: true,
        useSafeArea: true,
        backgroundColor: Colors.transparent,
        constraints: const BoxConstraints(maxWidth: 600),
        builder: (context) => ListenableBuilder(
          listenable: _chat,
          builder: (context, _) => AskAnswerSheet(
            request: request,
            draft: draft,
            pending: _chat.isAskPending(request.id),
            busy: _chat.isAskSettling(request.id),
            onSettle: (answers, cancel) =>
                _chat.settleAsk(request.id, answers, cancel: cancel),
          ),
        ),
      );
    } finally {
      _askSheetOpen = false;
    }
  }

  Future<void> _openPlan(PendingApproval approval) async {
    if (_planSheetOpen) return;
    _planSheetOpen = true;
    _focus.unfocus();
    try {
      await showModalBottomSheet<void>(
        context: context,
        isScrollControlled: true,
        useSafeArea: true,
        showDragHandle: true,
        constraints: const BoxConstraints(maxWidth: 600),
        builder: (context) => ListenableBuilder(
          listenable: _chat,
          builder: (context, _) => PlanReviewSheet(
            approval: approval,
            pending: _chat.pendingApproval?.requestId == approval.requestId,
            currentModelLabel: _modelLabel(),
            pickModel: _showModelPicker,
            onDecision: (decision, mode, model, feedback) =>
                _chat.answerApproval(
                  decision,
                  requestId: approval.requestId,
                  executeMode: mode,
                  executionModel: model,
                  feedback: feedback,
                ),
            onExit: () async {
              if (_chat.pendingApproval?.requestId != approval.requestId) {
                return '该审批已结算';
              }
              final error = await _chat.setPermission(
                PermissionChoice.autoEdit,
              );
              return error ?? await _chat.cancelTurn();
            },
          ),
        ),
      );
    } finally {
      _planSheetOpen = false;
    }
  }

  Future<void> _openGoal({bool refresh = true}) async {
    _focus.unfocus();
    if (refresh) unawaited(_chat.refreshGoal());
    await showModalBottomSheet<void>(
      context: context,
      showDragHandle: true,
      useSafeArea: true,
      isScrollControlled: true,
      constraints: const BoxConstraints(maxWidth: 600),
      builder: (_) => GoalSheet(chat: _chat),
    );
  }

  Future<void> _decideApproval(String decision) async {
    if (_approvalBusy) return;
    setState(() => _approvalBusy = true);
    final error = await _chat.answerApproval(decision);
    if (!mounted) return;
    setState(() => _approvalBusy = false);
    if (error != null) {
      ScaffoldMessenger.of(context)
          .showSnackBar(SnackBar(content: Text(error)));
    }
  }

  Future<void> _reconnect() async {
    if (!widget.app.online) await widget.app.retryConnection();
    if (mounted) _chat.retry();
  }

  Future<void> _composerActions() async {
    final action = await showModalBottomSheet<String>(
      context: context,
      showDragHandle: true,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (sheet) {
        return SafeArea(
          child: Padding(
            padding: const EdgeInsets.only(bottom: 16),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                _SheetHeader(
                  title: '会话设置',
                  onClose: () => Navigator.pop(sheet),
                ),
                Flexible(
                  child: ListView(
                    shrinkWrap: true,
                    padding: const EdgeInsets.symmetric(horizontal: 16),
                    children: [
                      _OptionCard(
                        icon: Icons.tune_rounded,
                        title: '模型与思考强度',
                        subtitle: _modelLabel() ?? '选择模型',
                        monoSubtitle: true,
                        onTap: () => Navigator.pop(sheet, 'model'),
                      ),
                      const SizedBox(height: 8),
                      _OptionCard(
                        icon: Icons.shield_outlined,
                        title: '工具权限档位',
                        subtitle:
                            '${_chat.permission.label} · ${_chat.permission.description}',
                        onTap: () => Navigator.pop(sheet, 'permission'),
                      ),
                      const SizedBox(height: 8),
                      _OptionCard(
                        icon: Icons.flag_outlined,
                        title: '会话目标',
                        subtitle: _chat.goal?.statusLabel ?? '查看或设置目标',
                        onTap: () => Navigator.pop(sheet, 'goal'),
                      ),
                      const SizedBox(height: 8),
                      _OptionCard(
                        icon: Icons.menu_book_outlined,
                        title: '知识库',
                        subtitle: _knowledgeBaseIds.isEmpty
                            ? '选择本轮参考资料'
                            : '已选用 ${_knowledgeBaseIds.length} 个知识库',
                        onTap: () => Navigator.pop(sheet, 'knowledge'),
                      ),
                      if (_chat.contextUsage != null) ...[
                        const SizedBox(height: 8),
                        _OptionCard(
                          icon: Icons.donut_large_rounded,
                          title: '上下文窗口占用',
                          subtitle:
                              '已使用 ${_chat.contextUsage!.percent}% · 查看分项或压缩',
                          onTap: () => Navigator.pop(sheet, 'context'),
                        ),
                      ],
                    ],
                  ),
                ),
              ],
            ),
          ),
        );
      },
    );
    if (!mounted) return;
    if (action == 'model') await _pickModel();
    if (action == 'permission') await _pickPermission();
    if (action == 'context') await _openContext();
    if (action == 'goal') await _openGoal();
    if (action == 'knowledge') await _openKnowledgePicker();
  }

  Future<void> _openContext() async {
    await _chat.refreshContextUsage();
    final usage = _chat.contextUsage;
    if (!mounted || usage == null) return;
    await showContextSheet(
      context,
      usage: usage,
      canCompact: !_chat.running && _chat.loaded,
      onCompact: _chat.compactContext,
      updates: _chat,
      readUsage: () => _chat.contextUsage,
      readCanCompact: () => !_chat.running,
    );
  }

  Future<ModelChoice?> _showModelPicker(BuildContext context) =>
      showModelPicker(
        context: context,
        catalog: widget.app.catalog,
        current: _chat.selection,
        loader: ({bool force = false}) async {
          final catalog = await widget.app.ensureCatalog(force: force);
          return (catalog: catalog, error: widget.app.catalogError);
        },
      );

  Future<void> _pickModel() async {
    final picked = await _showModelPicker(context);
    if (picked == null || !mounted) return;
    if (_optimizing) _cancelOptimize(quiet: true);
    if (_optimizedText != null) {
      setState(() {
        _optimizedText = null;
        _optimizedOriginal = null;
      });
    }
    _chat.selectModel(picked);
  }

  Future<void> _pickPermission() async {
    final selected = await showModalBottomSheet<PermissionChoice>(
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
              _SheetHeader(
                title: '工具权限档位',
                onClose: () => Navigator.pop(sheet),
              ),
              Flexible(
                child: ListView(
                  shrinkWrap: true,
                  padding: const EdgeInsets.symmetric(horizontal: 16),
                  children: [
                    for (final choice in PermissionChoice.values) ...[
                      _PermissionTile(
                        choice: choice,
                        selected: _chat.permission == choice,
                        onTap: () => Navigator.pop(sheet, choice),
                      ),
                      const SizedBox(height: 8),
                    ],
                    Padding(
                      padding: const EdgeInsets.fromLTRB(4, 4, 4, 2),
                      child: Text(
                        '权限变更将在桌面端立即生效。「完全访问」会跳过一切读写与命令确认。',
                        style: TextStyle(
                          fontSize: 11.5,
                          height: 1.5,
                          color: context.deniaTertiary,
                        ),
                      ),
                    ),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
    if (selected == null || selected == _chat.permission) return;
    final error = await _chat.setPermission(selected);
    if (!mounted) return;
    if (error != null) {
      ScaffoldMessenger.of(context)
          .showSnackBar(SnackBar(content: Text(error)));
    }
  }
}

/// Minimalist right-edge conversation turn axis evolved from Denia Desktop
/// (`web/src/styles/conversation.css` `.axis-rail`).
class _TurnAxisRail extends StatelessWidget {
  const _TurnAxisRail({
    required this.turnIndices,
    required this.totalRows,
    required this.atBottom,
    required this.onSelectRatio,
  });

  final List<int> turnIndices;
  final int totalRows;
  final bool atBottom;
  final ValueChanged<double> onSelectRatio;

  @override
  Widget build(BuildContext context) {
    final visible = turnIndices.length > 10
        ? [
            for (var i = 0; i < 10; i += 1)
              turnIndices[(i * (turnIndices.length - 1) / 9).round()],
          ]
        : turnIndices;

    return Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        for (var i = 0; i < visible.length; i += 1)
          GestureDetector(
            behavior: HitTestBehavior.opaque,
            onTap: () {
              final ratio = i == visible.length - 1
                  ? 1.0
                  : totalRows <= 1
                  ? 0.0
                  : visible[i] / (totalRows - 1);
              onSelectRatio(ratio);
            },
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 3.5),
              child: Align(
                alignment: Alignment.centerRight,
                child: AnimatedContainer(
                  duration: const Duration(milliseconds: 180),
                  width: (i == visible.length - 1 && atBottom) ? 10 : 6,
                  height: 1.6,
                  decoration: BoxDecoration(
                    color: (i == visible.length - 1 && atBottom)
                        ? context.deniaText.withValues(alpha: 0.55)
                        : context.deniaText.withValues(alpha: 0.18),
                    borderRadius: BorderRadius.circular(2),
                  ),
                ),
              ),
            ),
          ),
      ],
    );
  }
}

class _SheetHeader extends StatelessWidget {
  const _SheetHeader({required this.title, required this.onClose});

  final String title;
  final VoidCallback onClose;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(20, 4, 14, 12),
      child: Row(
        children: [
          Expanded(
            child: Text(
              title,
              style: const TextStyle(
                fontSize: 17,
                fontWeight: FontWeight.w600,
                letterSpacing: -0.25,
              ),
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

class _OptionCard extends StatelessWidget {
  const _OptionCard({
    required this.icon,
    required this.title,
    required this.subtitle,
    required this.onTap,
    this.monoSubtitle = false,
  });

  final IconData icon;
  final String title;
  final String subtitle;
  final VoidCallback onTap;
  final bool monoSubtitle;

  @override
  Widget build(BuildContext context) {
    return Material(
      color: context.deniaRaised,
      borderRadius: BorderRadius.circular(16),
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: onTap,
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(16),
            border: Border.all(color: context.deniaBorderSubtle, width: 0.8),
          ),
          child: Row(
            children: [
              Icon(icon, size: 19, color: context.deniaMuted),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      title,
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
                      style: monoSubtitle
                          ? monoStyle(
                              context,
                              size: 11.5,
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

class _PermissionTile extends StatelessWidget {
  const _PermissionTile({
    required this.choice,
    required this.selected,
    required this.onTap,
  });

  final PermissionChoice choice;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final isDanger = choice == PermissionChoice.full;
    final icon = switch (choice) {
      PermissionChoice.readOnly => Icons.visibility_outlined,
      PermissionChoice.autoEdit => Icons.edit_note_rounded,
      PermissionChoice.plan => Icons.architecture_rounded,
      PermissionChoice.approveForMe => Icons.verified_user_outlined,
      PermissionChoice.full => Icons.gpp_maybe_outlined,
    };

    return Material(
      color: selected
          ? (isDanger
                ? context.deniaDanger.withValues(alpha: 0.1)
                : context.deniaActiveFill)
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
              color: selected
                  ? (isDanger
                        ? context.deniaDanger.withValues(alpha: 0.35)
                        : context.deniaBorderStrong)
                  : context.deniaBorderSubtle,
              width: 0.8,
            ),
          ),
          child: Row(
            children: [
              Icon(
                icon,
                size: 19,
                color: isDanger
                    ? context.deniaDanger
                    : selected
                    ? context.deniaText
                    : context.deniaMuted,
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      choice.label,
                      style: TextStyle(
                        fontSize: 14,
                        fontWeight: selected
                            ? FontWeight.w600
                            : FontWeight.w500,
                        color: isDanger ? context.deniaDanger : null,
                      ),
                    ),
                    const SizedBox(height: 2),
                    Text(
                      choice.description,
                      style: TextStyle(
                        fontSize: 12,
                        height: 1.4,
                        color: context.deniaMuted,
                      ),
                    ),
                  ],
                ),
              ),
              if (selected)
                Icon(
                  Icons.check_rounded,
                  size: 18,
                  color: isDanger ? context.deniaDanger : context.deniaText,
                ),
            ],
          ),
        ),
      ),
    );
  }
}

class _RewindSheet extends StatelessWidget {
  const _RewindSheet({
    required this.message,
    required this.changes,
    required this.running,
  });

  final String message;
  final List<FileDiffEntry> changes;
  final bool running;

  @override
  Widget build(BuildContext context) {
    final preview = message.trim();
    return SafeArea(
      child: ConstrainedBox(
        constraints: BoxConstraints(
          maxHeight: MediaQuery.sizeOf(context).height * 0.80,
        ),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            _SheetHeader(
              title: '回退到此消息？',
              onClose: () => Navigator.of(context).pop(false),
            ),
            Flexible(
              child: ListView(
                shrinkWrap: true,
                padding: const EdgeInsets.fromLTRB(20, 0, 20, 18),
                children: [
                  Container(
                    padding: const EdgeInsets.all(13),
                    decoration: BoxDecoration(
                      color: context.deniaBubble,
                      borderRadius: BorderRadius.circular(14),
                      border: Border.all(
                        color: context.deniaBorderSubtle,
                        width: 0.8,
                      ),
                    ),
                    child: Text(
                      preview.isEmpty ? '（图片消息）' : preview,
                      maxLines: 3,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(
                        fontSize: 13,
                        height: 1.5,
                        color: context.deniaText,
                      ),
                    ),
                  ),
                  const SizedBox(height: 12),
                  Text(
                    changes.isEmpty
                        ? '将截断这条消息及之后的对话历史（不涉及文件改动）。此操作不可撤销。'
                        : '将截断这条消息及之后的对话历史，并还原 ${changes.length} 个工作区文件。此操作不可撤销。',
                    style: TextStyle(
                      fontSize: 13,
                      height: 1.55,
                      color: context.deniaMuted,
                    ),
                  ),
                  if (running) ...[
                    const SizedBox(height: 10),
                    Container(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 12,
                        vertical: 9,
                      ),
                      decoration: BoxDecoration(
                        color: context.deniaWarning.withValues(alpha: 0.10),
                        borderRadius: BorderRadius.circular(12),
                        border: Border.all(
                          color: context.deniaWarning.withValues(alpha: 0.28),
                          width: 0.8,
                        ),
                      ),
                      child: Row(
                        children: [
                          Icon(
                            Icons.stop_circle_outlined,
                            size: 16,
                            color: context.deniaWarning,
                          ),
                          const SizedBox(width: 8),
                          Expanded(
                            child: Text(
                              '当前轮次仍在执行，回退前将先自动中断当前任务。',
                              style: TextStyle(
                                fontSize: 12,
                                height: 1.4,
                                color: context.deniaWarning,
                              ),
                            ),
                          ),
                        ],
                      ),
                    ),
                  ],
                  if (changes.isNotEmpty) ...[
                    const SizedBox(height: 16),
                    Text(
                      '涉及文件变更',
                      style: TextStyle(
                        fontSize: 12,
                        fontWeight: FontWeight.w500,
                        color: context.deniaTertiary,
                      ),
                    ),
                    const SizedBox(height: 6),
                    Container(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 12,
                        vertical: 8,
                      ),
                      decoration: BoxDecoration(
                        color: context.deniaRaised,
                        borderRadius: BorderRadius.circular(14),
                        border: Border.all(
                          color: context.deniaBorderSubtle,
                          width: 0.8,
                        ),
                      ),
                      child: Column(
                        children: [
                          for (final change in changes.take(8))
                            Padding(
                              padding: const EdgeInsets.symmetric(vertical: 4),
                              child: Row(
                                children: [
                                  Icon(
                                    change.restores
                                        ? Icons.settings_backup_restore_rounded
                                        : Icons.delete_outline_rounded,
                                    size: 14,
                                    color: change.restores
                                        ? context.deniaMuted
                                        : context.deniaDanger,
                                  ),
                                  const SizedBox(width: 7),
                                  Expanded(
                                    child: Text(
                                      change.path,
                                      maxLines: 1,
                                      overflow: TextOverflow.ellipsis,
                                      style: monoStyle(
                                        context,
                                        size: 11.5,
                                        color: context.deniaText,
                                      ),
                                    ),
                                  ),
                                  const SizedBox(width: 8),
                                  Text(
                                    change.restores ? '恢复' : '删除',
                                    style: TextStyle(
                                      fontSize: 11,
                                      fontWeight: FontWeight.w500,
                                      color: change.restores
                                          ? context.deniaTertiary
                                          : context.deniaDanger,
                                    ),
                                  ),
                                ],
                              ),
                            ),
                          if (changes.length > 8)
                            Padding(
                              padding: const EdgeInsets.only(top: 4),
                              child: Align(
                                alignment: Alignment.centerLeft,
                                child: Text(
                                  '还有 ${changes.length - 8} 个文件…',
                                  style: TextStyle(
                                    fontSize: 11,
                                    color: context.deniaTertiary,
                                  ),
                                ),
                              ),
                            ),
                        ],
                      ),
                    ),
                  ],
                  const SizedBox(height: 20),
                  Row(
                    children: [
                      Expanded(
                        child: OutlinedButton(
                          onPressed: () => Navigator.of(context).pop(false),
                          child: const Text('取消'),
                        ),
                      ),
                      const SizedBox(width: 10),
                      Expanded(
                        child: FilledButton(
                          onPressed: () => Navigator.of(context).pop(true),
                          style: FilledButton.styleFrom(
                            backgroundColor: context.deniaDanger,
                            foregroundColor: context.isDark
                                ? DeniaTheme.darkBg
                                : Colors.white,
                          ),
                          child: const Text('确认回退'),
                        ),
                      ),
                    ],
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

class _ChatBanner extends StatelessWidget {
  const _ChatBanner({
    required this.text,
    required this.actionLabel,
    required this.onAction,
    this.onClose,
    this.danger = false,
  });

  final String text;
  final String actionLabel;
  final VoidCallback onAction;
  final VoidCallback? onClose;
  final bool danger;

  @override
  Widget build(BuildContext context) {
    final color = danger ? context.deniaDanger : context.deniaWarning;
    return Container(
      margin: const EdgeInsets.fromLTRB(12, 6, 12, 2),
      padding: const EdgeInsets.fromLTRB(12, 6, 4, 6),
      decoration: BoxDecoration(
        color: color.withValues(alpha: 0.08),
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: color.withValues(alpha: 0.24), width: 0.8),
      ),
      child: Row(
        children: [
          Icon(
            danger
                ? Icons.error_outline_rounded
                : Icons.wifi_tethering_error_rounded,
            size: 15,
            color: color,
          ),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              text,
              maxLines: 2,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(fontSize: 12, height: 1.4, color: color),
            ),
          ),
          TextButton(
            onPressed: onAction,
            style: TextButton.styleFrom(
              foregroundColor: color,
              minimumSize: const Size(0, 30),
              visualDensity: VisualDensity.compact,
            ),
            child: Text(actionLabel, style: const TextStyle(fontSize: 12)),
          ),
          if (onClose != null)
            IconButton(
              onPressed: onClose,
              visualDensity: VisualDensity.compact,
              icon: Icon(Icons.close_rounded, size: 15, color: color),
            ),
        ],
      ),
    );
  }
}

sealed class _DisplayRow {
  const _DisplayRow();
  String get key;
}

class _ItemDisplayRow extends _DisplayRow {
  const _ItemDisplayRow(this.item, {this.actions = false});

  final bool actions;
  final TranscriptItem item;

  @override
  String get key {
    final value = item;
    if (value is UserMessageItem) return 'u:${value.seq}';
    if (value is AssistantItem) return 'a:${value.turn}:${value.step}';
    if (value is ToolItem) return 't:${value.callId}';
    if (value is NoticeItem) return 'n:${value.seq}';
    return 'i:${value.seq}';
  }
}

class _ToolGroupDisplayRow extends _DisplayRow {
  const _ToolGroupDisplayRow(this.tools);
  final List<ToolItem> tools;

  @override
  String get key => 'g:${tools.first.callId}';
}

class _TurnProcessDisplayRow extends _DisplayRow {
  const _TurnProcessDisplayRow({
    required this.processKey,
    required this.label,
    required this.rows,
  });

  final String processKey;
  final String label;
  final List<_DisplayRow> rows;

  @override
  String get key => processKey;
}

class _ScrollLatestButton extends StatelessWidget {
  const _ScrollLatestButton({required this.onTap});

  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return Material(
      color: context.deniaLayer2,
      shape: const StadiumBorder(),
      clipBehavior: Clip.antiAlias,
      elevation: 3,
      shadowColor: Colors.black.withValues(alpha: 0.35),
      child: InkWell(
        onTap: onTap,
        customBorder: const StadiumBorder(),
        child: Container(
          height: 34,
          padding: const EdgeInsets.symmetric(horizontal: 12),
          decoration: ShapeDecoration(
            shape: StadiumBorder(
              side: BorderSide(color: context.deniaBorder, width: 0.8),
            ),
          ),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(
                Icons.arrow_downward_rounded,
                size: 14,
                color: context.deniaText,
              ),
              const SizedBox(width: 4),
              Text(
                '回到底部',
                style: TextStyle(
                  fontSize: 12,
                  fontWeight: FontWeight.w500,
                  color: context.deniaText,
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _LoadOlderButton extends StatelessWidget {
  const _LoadOlderButton({required this.loading, required this.onPressed});

  final bool loading;
  final VoidCallback onPressed;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 14),
      child: Center(
        child: loading
            ? SizedBox(
                width: 16,
                height: 16,
                child: CircularProgressIndicator(
                  strokeWidth: 1.8,
                  color: context.deniaText,
                ),
              )
            : OutlinedButton.icon(
                onPressed: onPressed,
                style: OutlinedButton.styleFrom(
                  minimumSize: const Size(0, 34),
                  padding: const EdgeInsets.symmetric(horizontal: 14),
                ),
                icon: const Icon(Icons.history_rounded, size: 15),
                label: const Text('加载更早记录', style: TextStyle(fontSize: 12)),
              ),
      ),
    );
  }
}

class _CenteredError extends StatelessWidget {
  const _CenteredError({required this.message, required this.onRetry});

  final String message;
  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) {
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(32),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(
              Icons.cloud_off_outlined,
              size: 34,
              color: context.deniaTertiary,
            ),
            const SizedBox(height: 12),
            Text(
              message,
              textAlign: TextAlign.center,
              style: TextStyle(
                fontSize: 13.5,
                height: 1.5,
                color: context.deniaMuted,
              ),
            ),
            const SizedBox(height: 16),
            OutlinedButton.icon(
              onPressed: onRetry,
              icon: const Icon(Icons.refresh_rounded, size: 17),
              label: const Text('重试连接'),
            ),
          ],
        ),
      ),
    );
  }
}
