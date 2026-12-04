import 'dart:async';
import 'dart:convert';
import 'dart:math';

import 'package:flutter/foundation.dart';

import '../core/errors.dart';
import '../core/json.dart';
import '../data/api_client.dart';
import '../data/sse.dart';
import '../models/ask.dart';
import '../models/context_usage.dart';
import '../models/goal.dart';
import '../models/session.dart';
import '../models/slash.dart';
import '../models/transcript.dart';

typedef ApiProvider = DeniaApi Function();
typedef CatalogProvider = ModelCatalog? Function();

/// One session's live view: cold tail snapshot, SSE replay, transcript fold,
/// approval state, and composer actions.
class ChatController extends ChangeNotifier {
  ChatController({
    required this.sessionId,
    required SessionSummary summary,
    required ApiProvider apiProvider,
    required VoidCallback onAuthLost,
    CatalogProvider? catalogProvider,
    bool initiallyRunning = false,
  }) : _summary = summary,
       _apiProvider = apiProvider,
       _onAuthLost = onAuthLost,
       _catalogProvider = catalogProvider,
       _runningFallback = initiallyRunning;

  final String sessionId;
  final SessionSummary _summary;
  final ApiProvider _apiProvider;
  final VoidCallback _onAuthLost;
  final CatalogProvider? _catalogProvider;

  TranscriptFolder folder = TranscriptFolder();
  SessionHeader? header;

  final List<SessionEnvelope> _envelopes = [];
  final Set<int> _seen = {};
  final Set<String> _settlingAsks = {};
  final Set<String> _acknowledgedAsks = {};
  int _lastSeq = 0;
  int _oldestSeq = 0;
  bool _hasMoreBefore = false;
  bool _runningFallback;
  ModelChoice? _pageSelection;
  PermissionChoice? _pagePermission;
  ModelChoice? _explicitSelection;

  bool _loading = true;
  bool _loaded = false;
  String? _error;
  String? _title;
  bool _sending = false;
  bool _cancelling = false;
  bool _paused = false;
  bool _connected = false;
  bool _authNotified = false;
  bool _disposed = false;

  StreamSubscription<SseFrame>? _followSub;
  Timer? _watchdog;
  Timer? _reconnect;
  Timer? _notifyTimer;
  Timer? _sseProbe;
  bool _polling = false;
  ContextUsage? _contextUsage;
  Future<void>? _contextRefresh;
  bool _contextDirty = false;
  SessionGoal? _goal;
  bool _goalLoaded = false;
  bool _goalBusy = false;
  int _goalVersion = 0;
  List<SlashEntry> _skills = const [];
  Future<void>? _skillsRefresh;
  Future<void>? _rewindReload;
  int _snapshotVersion = 0;
  int _followGeneration = 0;
  int _followAttempt = 0;
  int _pollGeneration = 0;

  bool get loading => _loading;
  bool get loaded => _loaded;
  bool get connected => _connected;
  bool get sending => _sending;
  bool get cancelling => _cancelling;
  bool get running => folder.running;
  bool get hasMoreBefore => _hasMoreBefore;

  /// Latest context occupancy for this session, or null when the host has
  /// not reported a window/usage pair yet.
  ContextUsage? get contextUsage => _contextUsage;
  SessionGoal? get goal => _goal;
  bool get goalLoaded => _goalLoaded;
  bool get goalBusy => _goalBusy;
  Iterable<SlashEntry> get slashEntries => [
    ...SlashEntry.builtins,
    ..._skills.where(
      (skill) => !SlashEntry.builtins.any((entry) => entry.name == skill.name),
    ),
  ];
  String? get error => _error;
  List<TranscriptItem> get items => folder.items;
  String? _submittedApprovalId;
  PendingApproval? get pendingApproval {
    final approval = folder.pendingApproval;
    return approval?.requestId == _submittedApprovalId ? null : approval;
  }

  Iterable<AskRequest> get pendingAsks =>
      folder.pendingAsks.where((ask) => !_acknowledgedAsks.contains(ask.id));
  bool isAskPending(String id) =>
      folder.hasPendingAsk(id) && !_acknowledgedAsks.contains(id);
  bool isAskSettling(String id) => _settlingAsks.contains(id);
  String get title => folder.title ?? _title ?? _summary.displayTitle;
  String get location => header?.cwdName ?? _summary.cwdName;
  ModelChoice? get selection =>
      _explicitSelection ??
      folder.selection ??
      _pageSelection ??
      _fallbackSelection();

  /// A draft/new session has no log projection yet. Match the console: start
  /// from the first model the catalog offers so the visible label is also the
  /// model that will carry the first prompt.
  ModelChoice? _fallbackSelection() {
    final catalog = _catalogProvider?.call();
    if (catalog == null) return null;
    for (final group in catalog.groups) {
      if (group.models.isEmpty) continue;
      final model = group.models.first;
      return ModelChoice(
        provider: group.id,
        model: model.id,
        reasoningEffort:
            model.defaultEffort ??
            (model.efforts.isNotEmpty ? model.efforts.first : null),
      );
    }
    return null;
  }

  PermissionChoice get permission =>
      folder.permission ?? _pagePermission ?? PermissionChoice.autoEdit;

  Future<void> load() async {
    if (_loading && _loaded) return;
    _loading = true;
    _error = null;
    _notifyNow();
    try {
      final api = _apiProvider();
      final page = await api.fetchSessionPage(sessionId, limit: 300);
      _applyInitialPage(page);
      _loading = false;
      _loaded = true;
      _error = null;
      _notifyNow();
      unawaited(refreshContextUsage());
      unawaited(refreshGoal());
      unawaited(refreshSkills());
      _startFollow();
    } on ApiException catch (error) {
      _loading = false;
      _loaded = false;
      _error = error.message;
      if (error.isAuthFailure) _notifyAuthLost();
      _notifyNow();
    } catch (error) {
      _loading = false;
      _loaded = false;
      _error = describeFailure(error);
      _notifyNow();
    }
  }

  Future<void> retry() async {
    if (_loaded) {
      if (_polling) {
        _startPolling();
      } else {
        _startFollow();
      }
      return;
    }
    await load();
  }

  /// Re-read the context occupancy for the composer ring.
  ///
  /// The host answers from its own event log, so this is cheap enough to call
  /// on every turn boundary; a failure keeps the previous reading rather than
  /// blanking the ring, because a stale number is more useful than none.
  Future<void> refreshContextUsage() {
    if (_disposed) return Future<void>.value();
    _contextDirty = true;
    return _contextRefresh ??= Future<void>.microtask(() async {
      try {
        while (_contextDirty && !_disposed) {
          _contextDirty = false;
          final version = _snapshotVersion;
          try {
            final usage = await _apiProvider().contextUsage(sessionId);
            if (_disposed || version != _snapshotVersion) continue;
            if (usage == null && _contextUsage == null) continue;
            _contextUsage = usage;
            _notifyNow();
          } catch (_) {
            // Keep the last reading; connectivity is reported by follow.
          }
        }
      } finally {
        _contextRefresh = null;
      }
    });
  }

  Future<void> refreshSkills() {
    if (_disposed) return Future<void>.value();
    return _skillsRefresh ??= Future<void>.microtask(() async {
      try {
        _skills = await _apiProvider().listSkills(sessionId);
        _notifyNow();
      } catch (_) {
        // Core commands remain available against older or offline hosts.
      } finally {
        _skillsRefresh = null;
      }
    });
  }

  Future<String?> refreshGoal() async {
    if (_disposed || _goalBusy) return null;
    final version = ++_goalVersion;
    try {
      final goal = await _apiProvider().getGoal(sessionId);
      if (!_disposed && version == _goalVersion) {
        _goal = goal;
        _goalLoaded = true;
        _notifyNow();
      }
      return null;
    } on ApiException catch (error) {
      if (error.isAuthFailure) _notifyAuthLost();
      return error.message;
    } catch (error) {
      return describeFailure(error);
    }
  }

  Future<String?> changeGoal(
    String action, {
    String? objective,
    int? tokenBudget,
    bool updateBudget = false,
    String? echoText,
  }) async {
    if (_disposed || _goalBusy) return '目标操作正在进行';
    _goalBusy = true;
    final version = ++_goalVersion;
    _notifyNow();
    try {
      final goal = await _apiProvider().goalAction(
        sessionId,
        action,
        objective: objective,
        tokenBudget: tokenBudget,
        updateBudget: updateBudget,
        selection: selection,
        echoText: echoText,
      );
      if (!_disposed && version == _goalVersion) {
        _goal = goal;
        _goalLoaded = true;
      }
      return null;
    } on ApiException catch (error) {
      if (error.isAuthFailure) _notifyAuthLost();
      return error.message;
    } catch (error) {
      return describeFailure(error);
    } finally {
      _goalBusy = false;
      _notifyNow();
      unawaited(refreshGoal());
    }
  }

  /// Ask the host to compact now; the outcome arrives on the follow stream.
  Future<String?> compactContext({String? mode, String? instructions}) async {
    final DeniaApi api;
    try {
      api = _apiProvider();
    } catch (error) {
      return describeFailure(error);
    }
    return api.compactSession(
      sessionId,
      mode: mode,
      instructions: instructions,
    );
  }

  Future<void> loadOlder() async {
    if (_loading || !_hasMoreBefore || _oldestSeq <= 0) return;
    _loading = true;
    final version = _snapshotVersion;
    _notifyNow();
    try {
      final api = _apiProvider();
      final page = await api.fetchSessionPage(
        sessionId,
        before: _oldestSeq,
        limit: 200,
      );
      if (_disposed || version != _snapshotVersion) return;
      for (final raw in page.events) {
        final envelope = SessionEnvelope.fromJson(raw);
        if (envelope == null) continue;
        if (!_seen.add(envelope.seq)) continue;
        _envelopes.add(envelope);
      }
      _envelopes.sort((a, b) => a.seq.compareTo(b.seq));
      _hasMoreBefore = page.hasMoreBefore;
      if (_envelopes.isNotEmpty) _oldestSeq = _envelopes.first.seq;
      _rebuildFolder();
    } on ApiException catch (error) {
      if (error.isAuthFailure) {
        _notifyAuthLost();
      } else {
        _error = error.message;
      }
    } catch (error) {
      _error = describeFailure(error);
    } finally {
      if (version == _snapshotVersion) {
        _loading = false;
        _notifyNow();
      }
    }
  }

  Future<String?> send(
    String text, {
    List<String> knowledgeBaseIds = const [],
  }) async {
    var prompt = text.trim();
    if (prompt.isEmpty) return '消息不能为空';
    if (_sending) return null;
    final DeniaApi api;
    try {
      api = _apiProvider();
    } catch (error) {
      return describeFailure(error);
    }
    _sending = true;
    _notifyNow();
    try {
      final command = parseLeadingCommand(prompt);
      if (command != null) {
        switch (command.kind) {
          case 'compact':
            final rest = command.rest.trim();
            final parts = rest.isEmpty
                ? const <String>[]
                : rest.split(RegExp(r'\s+'));
            const modes = {'soft', 'remote', 'snapcompact', 'handoff'};
            final mode = parts.isNotEmpty && modes.contains(parts.first)
                ? parts.first
                : null;
            final instructions = (mode == null ? rest : parts.skip(1).join(' '))
                .trim();
            if (mode == 'snapcompact' && instructions.isNotEmpty) {
              return '/compact snapcompact 不接受关注文本';
            }
            return await compactContext(
              mode: mode,
              instructions: instructions.isEmpty ? null : instructions,
            );
          case 'goal':
            final rest = command.rest;
            if (rest.isEmpty) return await refreshGoal();
            final sub = rest.split(RegExp(r'\s+')).first;
            if (sub == 'pause' || sub == 'resume' || sub == 'clear') {
              if (rest != sub) return '/goal $sub 不接受其他参数';
              return await changeGoal(sub, echoText: prompt);
            }
            if (sub == 'edit') {
              final objective = rest.substring(sub.length).trim();
              if (objective.isEmpty) return '请输入新的目标内容';
              return await changeGoal(
                'edit',
                objective: objective,
                echoText: prompt,
              );
            }
            return await changeGoal('set', objective: rest, echoText: prompt);
          case 'plan':
            if (permission != PermissionChoice.plan) {
              final error = await setPermission(PermissionChoice.plan);
              if (error != null) return error;
            }
            if (command.rest.isEmpty) return null;
            prompt = command.rest;
        }
      }
      if (prompt.contains('/')) await refreshSkills();
      final skills = collectSkillTokens(prompt, _skills);
      Future<void> postPrompt() => api.sendPrompt(
        sessionId,
        prompt,
        selection: selection,
        skills: skills,
        knowledgeBaseIds: knowledgeBaseIds,
      );
      if (folder.running) {
        try {
          await api.steer(sessionId, prompt);
        } on ApiException catch (error) {
          // The turn ended between the UI snapshot and the request. Fall back
          // to a normal prompt instead of dropping the message.
          if (error.status == 409) {
            await postPrompt();
            folder.running = true;
          } else {
            rethrow;
          }
        }
      } else {
        try {
          await postPrompt();
        } on ApiException catch (error) {
          if (error.status == 409) {
            await api.steer(sessionId, prompt);
          } else {
            rethrow;
          }
        }
        folder.running = true;
        _runningFallback = false;
        _notifyNow();
      }
      _error = null;
      return null;
    } on ApiException catch (error) {
      if (error.isAuthFailure) {
        _notifyAuthLost();
      } else {
        _error = error.message;
      }
      return error.message;
    } catch (error) {
      final message = describeFailure(error);
      _error = message;
      return message;
    } finally {
      _sending = false;
      _notifyNow();
    }
  }

  Future<String?> cancelTurn() async {
    if (_cancelling || !folder.running) return null;
    final DeniaApi api;
    try {
      api = _apiProvider();
    } catch (error) {
      return describeFailure(error);
    }
    _cancelling = true;
    _notifyNow();
    try {
      await api.cancelSession(sessionId);
      return null;
    } on ApiException catch (error) {
      if (error.isAuthFailure) _notifyAuthLost();
      return error.message;
    } catch (error) {
      return describeFailure(error);
    } finally {
      _cancelling = false;
      _notifyNow();
    }
  }

  /// Physically truncates the host log at [toSeq] and restores the files that
  /// branch had touched. A running turn is interrupted first, mirroring the
  /// console; the caller resends the target prompt from the composer.
  Future<({String? error, RewindResult? result})> rewindTo(int toSeq) async {
    final DeniaApi api;
    try {
      api = _apiProvider();
    } catch (error) {
      return (error: describeFailure(error), result: null);
    }

    if (folder.running) {
      final stopError = await cancelTurn();
      if (stopError != null && folder.running) {
        return (error: stopError, result: null);
      }
      final stopped = await _waitUntilStopped(const Duration(seconds: 5));
      if (!stopped) {
        return (error: 'AI 未能在 5 秒内停止，请稍后再试', result: null);
      }
    }

    try {
      final result = await api.rewindSession(sessionId, toSeq);
      await _reloadAfterRewind();
      return (error: null, result: result);
    } on ApiException catch (error) {
      final message = error.code == 'session/running'
          ? '当前回复还在运行，请稍后再试'
          : error.message;
      if (error.isAuthFailure) {
        _notifyAuthLost();
      } else {
        _error = message;
        _notifyNow();
      }
      return (error: message, result: null);
    } catch (error) {
      final message = describeFailure(error);
      _error = message;
      _notifyNow();
      return (error: message, result: null);
    }
  }

  Future<bool> _waitUntilStopped(Duration timeout) async {
    if (!folder.running) return true;
    final completer = Completer<bool>();
    void listener() {
      if (!folder.running && !completer.isCompleted) completer.complete(true);
    }

    addListener(listener);
    final timer = Timer(timeout, () {
      if (!completer.isCompleted) completer.complete(false);
    });
    try {
      return await completer.future;
    } finally {
      removeListener(listener);
      timer.cancel();
    }
  }

  Future<void> _reloadAfterRewind() =>
      _rewindReload ??= Future<void>.microtask(() async {
        try {
          await _resetAndReload();
        } finally {
          _rewindReload = null;
        }
      });

  Future<void> _resetAndReload() async {
    if (_disposed) return;
    _snapshotVersion += 1;
    _goalVersion += 1;
    _contextUsage = null;
    _goal = null;
    _goalLoaded = false;
    _followGeneration += 1;
    _pollGeneration += 1;
    _sseProbe?.cancel();
    _sseProbe = null;
    _watchdog?.cancel();
    _watchdog = null;
    _reconnect?.cancel();
    _reconnect = null;
    _notifyTimer?.cancel();
    _notifyTimer = null;
    final follow = _followSub;
    _followSub = null;
    await follow?.cancel();
    if (_disposed) return;
    _polling = false;
    _connected = false;
    _envelopes.clear();
    _seen.clear();
    _lastSeq = 0;
    _oldestSeq = 0;
    _hasMoreBefore = false;
    _runningFallback = false;
    _followAttempt = 0;
    _pageSelection = null;
    _pagePermission = null;
    _loading = false;
    _loaded = false;
    _error = null;
    _title = null;
    header = null;
    folder = TranscriptFolder();
    _notifyNow();
    await load();
  }

  Future<String?> answerApproval(
    String decision, {
    String? requestId,
    PermissionChoice? executeMode,
    ModelChoice? executionModel,
    String? feedback,
  }) async {
    final approval = pendingApproval;
    if (approval == null ||
        (requestId != null && requestId != approval.requestId)) {
      return '该审批已结算';
    }
    try {
      await _apiProvider().answerApproval(
        sessionId,
        approval.requestId,
        decision,
        executeMode: executeMode,
        selection: executionModel,
        feedback: feedback,
      );
      if (folder.pendingApproval?.requestId == approval.requestId) {
        _submittedApprovalId = approval.requestId;
      }
      if (decision == 'allow-once' && executionModel != null) {
        _explicitSelection = executionModel;
      }
      _notifyNow();
      return null;
    } on ApiException catch (error) {
      if (error.isAuthFailure) _notifyAuthLost();
      if (error.status == 404 &&
          folder.pendingApproval?.requestId == approval.requestId) {
        _submittedApprovalId = approval.requestId;
        _notifyNow();
      }
      return error.status == 404 ? '该审批已结算' : error.message;
    } catch (error) {
      return describeFailure(error);
    }
  }

  Future<String?> settleAsk(
    String requestId,
    List<AskAnswer> answers, {
    bool cancel = false,
  }) async {
    if (_disposed ||
        !isAskPending(requestId) ||
        !_settlingAsks.add(requestId)) {
      return null;
    }
    _notifyNow();
    try {
      await _apiProvider().settleAsk(
        sessionId,
        requestId,
        answers,
        cancel: cancel,
      );
      if (folder.hasPendingAsk(requestId)) _acknowledgedAsks.add(requestId);
      return null;
    } on ApiException catch (error) {
      if (error.isAuthFailure) _notifyAuthLost();
      if (error.status == 404) {
        if (folder.hasPendingAsk(requestId)) _acknowledgedAsks.add(requestId);
        return null;
      }
      return error.message;
    } catch (error) {
      return describeFailure(error);
    } finally {
      _settlingAsks.remove(requestId);
      _notifyNow();
    }
  }

  Future<String?> setPermission(PermissionChoice choice) async {
    final previous = folder.permission;
    final DeniaApi api;
    try {
      api = _apiProvider();
    } catch (error) {
      return describeFailure(error);
    }
    folder.permission = choice;
    _notifyNow();
    try {
      await api.setPermission(sessionId, choice);
      return null;
    } on ApiException catch (error) {
      folder.permission = previous;
      _notifyNow();
      if (error.isAuthFailure) _notifyAuthLost();
      return error.message;
    } catch (error) {
      folder.permission = previous;
      _notifyNow();
      return describeFailure(error);
    }
  }

  void selectModel(ModelChoice choice) {
    _explicitSelection = choice;
    _notifyNow();
  }

  void clearError() {
    if (_error == null) return;
    _error = null;
    _notifyNow();
  }

  void pause() {
    if (_paused) return;
    _paused = true;
    _followGeneration += 1;
    _pollGeneration += 1;
    _sseProbe?.cancel();
    _sseProbe = null;
    unawaited(_followSub?.cancel());
    _followSub = null;
    _watchdog?.cancel();
    _watchdog = null;
    _reconnect?.cancel();
    _reconnect = null;
    _connected = false;
    _notifyNow();
  }

  void resume() {
    if (!_paused) return;
    _paused = false;
    if (!_loaded || _disposed) return;
    if (_polling) {
      _startPolling();
    } else {
      _startFollow();
    }
  }

  void _applyInitialPage(SessionPage page) {
    header = page.header;
    _title = null;
    _pageSelection = page.lastSelection;
    _pagePermission = page.lastPermission;
    _envelopes.clear();
    _seen.clear();
    _lastSeq = 0;
    _oldestSeq = 0;

    final next = TranscriptFolder()
      ..selection = page.lastSelection
      ..permission = page.lastPermission;
    for (final raw in page.events) {
      final envelope = SessionEnvelope.fromJson(raw);
      if (envelope == null) continue;
      if (!_seen.add(envelope.seq)) continue;
      _envelopes.add(envelope);
      next.apply(envelope);
      if (envelope.type == 'turn-start' || envelope.type == 'turn-end') {
        _runningFallback = false;
      }
    }
    _envelopes.sort((a, b) => a.seq.compareTo(b.seq));
    _lastSeq = next.lastSeq;
    if (_envelopes.isNotEmpty) _oldestSeq = _envelopes.first.seq;
    _hasMoreBefore = page.hasMoreBefore;
    if (_runningFallback) next.running = true;
    folder = next;
  }

  void _rebuildFolder() {
    final next = TranscriptFolder()
      ..selection = _pageSelection
      ..permission = _pagePermission;
    for (final envelope in _envelopes) {
      next.apply(envelope);
      if (envelope.type == 'turn-start' || envelope.type == 'turn-end') {
        _runningFallback = false;
      }
    }
    if (_runningFallback) next.running = true;
    folder = next;
  }

  void _ingestEnvelope(SessionEnvelope envelope) {
    if (!_seen.add(envelope.seq)) return;
    final isGapFill = envelope.seq <= _lastSeq;
    _envelopes.add(envelope);
    if (isGapFill) {
      _envelopes.sort((a, b) => a.seq.compareTo(b.seq));
      _rebuildFolder();
    } else {
      folder.apply(envelope);
      if (envelope.type == 'turn-start' || envelope.type == 'turn-end') {
        _runningFallback = false;
      }
      if (_oldestSeq == 0 || envelope.seq < _oldestSeq) {
        _oldestSeq = envelope.seq;
      }
    }
    if (envelope.seq > _lastSeq) _lastSeq = envelope.seq;
    if (const {
      'turn-end',
      'request-context',
      'user-message',
      'assistant-message',
      'tool-result',
      'args-cleared',
      'compaction-summary',
      'compaction-failed',
      'permission-mode',
      'permission-selection',
    }.contains(envelope.type)) {
      unawaited(refreshContextUsage());
    }
    if (envelope.type == 'goal' || envelope.type == 'turn-end') {
      unawaited(refreshGoal());
    }
    switch (envelope.type) {
      case 'assistant-chunk':
      case 'tool-output-chunk':
        _notifySoon();
        return;
      default:
        _notifyNow();
    }
  }

  // —— session follow stream ——

  void _startFollow() {
    if (_disposed || _paused || !_loaded) return;
    _pollGeneration += 1;
    _polling = false;
    _sseProbe?.cancel();
    _sseProbe = null;
    final DeniaApi api;
    try {
      api = _apiProvider();
    } catch (error) {
      _error = describeFailure(error);
      _notifyNow();
      return;
    }
    _followGeneration += 1;
    final generation = _followGeneration;
    unawaited(_followSub?.cancel());
    _followSub = null;
    _reconnect?.cancel();
    _reconnect = null;

    _followSub = api
        .stream(
          '/api/sessions/${Uri.encodeComponent(sessionId)}/follow?after=$_lastSeq',
          onOpen: () {
            if (generation != _followGeneration || _disposed) return;
            _connected = true;
            _followAttempt = 0;
            _error = null;
            _resetWatchdog(generation);
            _armSseProbe(generation);
            _refreshLiveProjections();
            _notifyNow();
          },
        )
        .listen(
          (frame) {
            if (generation != _followGeneration || _disposed) return;
            _sseProbe?.cancel();
            _sseProbe = null;
            _connected = true;
            _followAttempt = 0;
            _resetWatchdog(generation);
            _onFollowFrame(frame);
          },
          onError: (Object error) {
            if (generation != _followGeneration || _disposed) return;
            _sseProbe?.cancel();
            _sseProbe = null;
            if (error is ApiException && error.isAuthFailure) {
              _notifyAuthLost();
              return;
            }
            _scheduleFollowReconnect(generation);
          },
          onDone: () {
            if (generation != _followGeneration || _disposed) return;
            _sseProbe?.cancel();
            _sseProbe = null;
            _scheduleFollowReconnect(generation);
          },
          cancelOnError: true,
        );
    _resetWatchdog(generation);
  }

  void _onFollowFrame(SseFrame frame) {
    if (frame.data.isEmpty) return;
    final JsonMap payload;
    try {
      payload = asMap(jsonDecode(frame.data));
    } catch (_) {
      return;
    }
    if (asString(payload['type']) == 'hb') return;
    final envelope = SessionEnvelope.fromJson(payload);
    if (envelope == null) return;
    if (envelope.type == 'session-rewound' && envelope.seq > _lastSeq) {
      unawaited(_reloadAfterRewind());
      return;
    }
    _ingestEnvelope(envelope);
  }

  void _refreshLiveProjections() {
    unawaited(refreshContextUsage());
    unawaited(refreshGoal());
  }

  void _armSseProbe(int generation) {
    _sseProbe?.cancel();
    _sseProbe = Timer(const Duration(seconds: 4), () {
      if (generation != _followGeneration || _disposed) return;
      // Headers arrived but no body frame: a buffering proxy (Cloudflare Quick
      // Tunnel does this) has swallowed the stream. Switch to the host's
      // existing long-poll endpoint instead of waiting for the watchdog.
      _startPolling();
    });
  }

  void _startPolling() {
    if (_disposed || _paused || !_loaded) return;
    _polling = true;
    _followGeneration += 1;
    _pollGeneration += 1;
    final generation = _pollGeneration;
    _sseProbe?.cancel();
    _sseProbe = null;
    unawaited(_followSub?.cancel());
    _followSub = null;
    _reconnect?.cancel();
    _reconnect = null;
    _watchdog?.cancel();
    _watchdog = null;
    _connected = false;
    _notifyNow();
    unawaited(_pollLoop(generation));
  }

  Future<void> _pollLoop(int generation) async {
    var failures = 0;
    while (!_disposed && !_paused && generation == _pollGeneration) {
      final DeniaApi api;
      try {
        api = _apiProvider();
      } catch (error) {
        _connected = false;
        _error = describeFailure(error);
        _notifyNow();
        await Future<void>.delayed(const Duration(seconds: 5));
        continue;
      }
      try {
        final started = DateTime.now();
        final result = await api.pollSessionEvents(sessionId, after: _lastSeq);
        if (generation != _pollGeneration) return;
        final reconnected = !_connected;
        _connected = true;
        failures = 0;
        if (_error != null || reconnected) {
          _error = null;
          _notifyNow();
        }
        if (reconnected) _refreshLiveProjections();
        for (final raw in result.envelopes) {
          final envelope = SessionEnvelope.fromJson(raw);
          if (envelope == null) continue;
          if (envelope.type == 'session-rewound' && envelope.seq > _lastSeq) {
            await _reloadAfterRewind();
            return;
          }
          _ingestEnvelope(envelope);
        }
        // Long-poll returns as soon as an envelope exists; no fixed sleep.
        final elapsed = DateTime.now().difference(started);
        if (result.envelopes.isEmpty &&
            elapsed < const Duration(milliseconds: 200)) {
          await Future<void>.delayed(const Duration(milliseconds: 200));
        }
      } on ApiException catch (error) {
        if (error.isAuthFailure) {
          _notifyAuthLost();
          return;
        }
        failures += 1;
        _connected = false;
        _error = error.message;
        _notifyNow();
        await Future<void>.delayed(Duration(seconds: min(5, 1 + failures)));
      } catch (error) {
        failures += 1;
        _connected = false;
        _error = describeFailure(error);
        _notifyNow();
        await Future<void>.delayed(Duration(seconds: min(5, 1 + failures)));
      }
    }
  }

  void _resetWatchdog(int generation) {
    _watchdog?.cancel();
    _watchdog = Timer(const Duration(seconds: 45), () {
      if (generation != _followGeneration || _disposed) return;
      _scheduleFollowReconnect(generation);
    });
  }

  void _scheduleFollowReconnect(int generation) {
    if (_disposed || _paused || generation != _followGeneration) return;
    _watchdog?.cancel();
    _watchdog = null;
    unawaited(_followSub?.cancel());
    _followSub = null;
    _connected = false;
    _notifySoon();
    if (_reconnect != null) return;
    _followAttempt += 1;
    final delay = _backoff(_followAttempt);
    _reconnect = Timer(delay, () {
      _reconnect = null;
      if (generation != _followGeneration || _disposed || _paused) return;
      _startFollow();
    });
  }

  void _notifyAuthLost() {
    if (_authNotified) return;
    _authNotified = true;
    _connected = false;
    _error = '设备授权已失效，请重新配对';
    _notifyNow();
    _onAuthLost();
  }

  void _notifyNow() {
    if (_disposed) return;
    _acknowledgedAsks.removeWhere((id) => !folder.hasPendingAsk(id));
    _notifyTimer?.cancel();
    _notifyTimer = null;
    notifyListeners();
  }

  void _notifySoon() {
    if (_disposed || _notifyTimer != null) return;
    _notifyTimer = Timer(const Duration(milliseconds: 40), () {
      _notifyTimer = null;
      if (!_disposed) notifyListeners();
    });
  }

  static Duration _backoff(int attempt) {
    const seconds = [1, 2, 4, 8, 15, 30];
    final index = min(max(attempt - 1, 0), seconds.length - 1);
    final jitter = Random().nextInt(500);
    return Duration(seconds: seconds[index], milliseconds: jitter);
  }

  @override
  void dispose() {
    _disposed = true;
    _followGeneration += 1;
    _pollGeneration += 1;
    _sseProbe?.cancel();
    _followSub?.cancel();
    _followSub = null;
    _watchdog?.cancel();
    _reconnect?.cancel();
    _notifyTimer?.cancel();
    super.dispose();
  }
}
