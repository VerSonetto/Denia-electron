import 'dart:async';
import 'dart:convert';
import 'dart:math';

import 'package:flutter/widgets.dart';

import '../core/errors.dart';
import '../core/json.dart';
import '../data/api_client.dart';
import '../data/pairing_service.dart';
import '../data/relay_crypto.dart';
import '../data/relay_transport.dart';
import '../data/server_repository.dart';
import '../data/sse.dart';
import '../models/pairing.dart';
import '../models/server.dart';
import '../models/session.dart';

enum AppPhase { booting, unpaired, connecting, online, offline, authLost }

class _CandidateConnection {
  _CandidateConnection({
    required this.candidate,
    required this.api,
    required this.status,
    this.transport,
  });

  final PairingCandidate candidate;
  final DeniaApi api;
  final RemoteStatus status;
  final RelayTransport? transport;

  void dispose() {
    api.dispose();
    transport?.dispose();
  }
}

class _AuthLostException implements Exception {
  _AuthLostException(this.message);

  final String message;
}

class _NoCandidateException implements Exception {
  _NoCandidateException(this.lastFailure);

  final Object? lastFailure;
}

class _ConnectCancelled implements Exception {}

/// Owns the paired-server list, the active connection, and host-wide lists.
class AppController extends ChangeNotifier with WidgetsBindingObserver {
  AppController({
    required ServerRepository repository,
    PairingService? pairing,
    ApiFactory? apiFactory,
  }) : _repository = repository,
       _pairing = pairing ?? PairingService(),
       _apiFactory =
           apiFactory ??
           ((baseUrl, token) => DeniaApi(baseUrl: baseUrl, token: token));

  final ServerRepository _repository;
  final PairingService _pairing;
  final ApiFactory _apiFactory;

  AppPhase _phase = AppPhase.booting;
  List<PairedServer> _servers = const [];
  PairedServer? _activeServer;
  DeniaApi? _api;
  RelayTransport? _relayTransport;
  String? _installId;
  String? _lastError;
  String? _notice;
  bool _disposed = false;

  List<SessionSummary> _sessions = const [];
  Set<String> _runningIds = <String>{};
  List<ProjectRecord> _projects = const [];
  String? _managedRoot;
  int _knowledgeRevision = 0;
  int _projectsGeneration = 0;
  ModelCatalog? _catalog;
  String? _catalogError;
  Future<ModelCatalog?>? _catalogFuture;
  int _catalogGeneration = 0;
  bool _sessionsLoading = false;

  StreamSubscription<SseFrame>? _globalSub;
  Timer? _globalWatchdog;
  Timer? _globalReconnect;
  Timer? _globalSseProbe;
  Timer? _refreshDebounce;
  Timer? _knowledgeNotifyTimer;
  int _globalGeneration = 0;
  int _globalConnection = 0;
  int _globalAttempt = 0;
  int _globalPollGeneration = 0;
  int _globalSeq = 0;
  int _globalFailures = 0;
  int _connectGeneration = 0;
  Completer<_CandidateConnection>? _pendingConnect;
  bool _failoverInFlight = false;
  bool _observingLifecycle = false;

  AppPhase get phase => _phase;
  List<PairedServer> get servers => List.unmodifiable(_servers);
  PairedServer? get activeServer => _activeServer;
  String? get installId => _installId;
  String? get lastError => _lastError;
  String? get notice => _notice;
  List<SessionSummary> get sessions => List.unmodifiable(_sessions);
  Set<String> get runningIds => Set.unmodifiable(_runningIds);
  List<ProjectRecord> get projects => List.unmodifiable(_projects);
  String? get managedRoot => _managedRoot;
  int get knowledgeRevision => _knowledgeRevision;
  ModelCatalog? get catalog => _catalog;
  String? get catalogError => _catalogError;
  bool get sessionsLoading => _sessionsLoading;
  bool get online => _phase == AppPhase.online && _api != null;
  bool get connecting => _phase == AppPhase.connecting;
  bool get usingRelay => _relayTransport != null;

  DeniaApi get api {
    final value = _api;
    if (value == null) throw TransportException('尚未连接到桌面端');
    return value;
  }

  bool isRunning(String sessionId) => _runningIds.contains(sessionId);

  String projectTitle(String? projectId) {
    if (projectId == null) return '默认项目';
    for (final project in _projects) {
      if (project.id == projectId) return project.title;
    }
    return '默认项目';
  }

  ProjectRecord? get defaultProject {
    for (final project in _projects) {
      if (project.isDefault) return project;
    }
    return _projects.isEmpty ? null : _projects.first;
  }

  Future<void> init() async {
    if (!_observingLifecycle) {
      WidgetsBinding.instance.addObserver(this);
      _observingLifecycle = true;
    }
    try {
      final snapshot = await _repository.load();
      _installId = snapshot.installId;
      _servers = snapshot.servers;
      if (_servers.isEmpty) {
        _phase = AppPhase.unpaired;
        notifyListeners();
        return;
      }
      final activeId = snapshot.activeServerId;
      final active = _servers.firstWhere(
        (server) => server.serverId == activeId,
        orElse: () => _servers.first,
      );
      await _connectTo(active);
    } catch (error) {
      _phase = AppPhase.unpaired;
      _lastError = '读取安全存储失败：${describeFailure(error)}';
      notifyListeners();
    }
  }

  Future<bool> retryConnection() async {
    final server = _activeServer ?? (_servers.isEmpty ? null : _servers.first);
    if (server == null) {
      _phase = AppPhase.unpaired;
      notifyListeners();
      return false;
    }
    return _connectTo(server);
  }

  /// Pull the current relay/tunnel address after the host or its tunnel
  /// restarts. Failure is non-fatal: the candidate list stays as it was.
  Future<void> refreshCandidates() async {
    final api = _api;
    final server = _activeServer;
    if (api == null || server == null || _phase != AppPhase.online) return;
    try {
      final status = await api.status();
      if (_disposed) return;
      final updated = _mergeStatusCandidates(server, status);
      if (updated.label == server.label &&
          _sameCandidates(updated.candidates, server.candidates)) {
        return;
      }
      _activeServer = updated;
      _replaceServer(updated);
      notifyListeners();
      await _persist();
    } on ApiException catch (error) {
      if (error.isAuthFailure) _markAuthLost(error.message);
    } catch (_) {
      // Offline is handled by the event loop; keep the old candidates.
    }
  }

  Future<void> switchServer(String serverId) async {
    for (final server in _servers) {
      if (server.serverId == serverId) {
        if (_activeServer?.serverId == serverId && online) return;
        await _connectTo(server);
        return;
      }
    }
  }

  Future<PairedServer> pairWithLink({
    required String link,
    required String deviceName,
  }) async {
    final installId = _installId ?? await _ensureInstallId();
    final server = await _pairing.pairWithLink(
      link: link,
      deviceName: deviceName,
      installId: installId,
    );
    await _adoptPairedServer(server);
    return server;
  }

  Future<PairedServer> pairWithCode({
    required String address,
    required String code,
    required String deviceName,
  }) async {
    final installId = _installId ?? await _ensureInstallId();
    final server = await _pairing.pairWithCode(
      address: address,
      code: code,
      deviceName: deviceName,
      installId: installId,
    );
    await _adoptPairedServer(server);
    return server;
  }

  Future<void> unpair(String serverId) async {
    PairedServer? target;
    for (final server in _servers) {
      if (server.serverId == serverId) {
        target = server;
        break;
      }
    }
    if (target == null) return;
    if (_activeServer?.serverId == serverId && _api != null) {
      try {
        await _api!
            .revokeSelf(target.clientId)
            .timeout(const Duration(seconds: 6));
      } catch (_) {
        // Local removal still wins when the host is unreachable.
      }
    }
    _servers = _servers
        .where((server) => server.serverId != serverId)
        .toList(growable: false);
    if (_activeServer?.serverId == serverId) {
      _connectGeneration += 1;
      _cancelPendingConnect();
      _stopGlobalEvents();
      _api?.dispose();
      _api = null;
      _relayTransport?.dispose();
      _relayTransport = null;
      _activeServer = null;
      _sessions = const [];
      _runningIds = <String>{};
      _projects = const [];
      _resetCatalog();
      if (_servers.isEmpty) {
        _phase = AppPhase.unpaired;
      } else {
        await _connectTo(_servers.first);
      }
    }
    await _persist();
    notifyListeners();
  }

  Future<void> refreshSessions() async {
    final api = _api;
    if (api == null || _phase != AppPhase.online || _sessionsLoading) return;
    _sessionsLoading = true;
    notifyListeners();
    try {
      final sessions = await api.listSessions();
      sessions.sort((a, b) => b.sortTime.compareTo(a.sortTime));
      _sessions = sessions;
      _lastError = null;
    } on ApiException catch (error) {
      if (error.isAuthFailure) {
        _markAuthLost();
        return;
      }
      _lastError = error.message;
    } catch (error) {
      _lastError = describeFailure(error);
    } finally {
      _sessionsLoading = false;
      if (!_disposed) notifyListeners();
    }
  }

  Future<SessionSummary?> createSession({String? projectId}) async {
    final api = _api;
    if (api == null) return null;
    try {
      final session = await api.createSession(projectId: projectId);
      _sessions = [
        session,
        ..._sessions.where((entry) => entry.id != session.id),
      ];
      notifyListeners();
      await refreshSessions();
      return session;
    } on ApiException catch (error) {
      if (error.isAuthFailure) {
        _markAuthLost();
      } else {
        _lastError = error.message;
        notifyListeners();
      }
    } catch (error) {
      _lastError = describeFailure(error);
      notifyListeners();
    }
    return null;
  }

  Future<bool> deleteSession(String sessionId) async {
    final api = _api;
    if (api == null) return false;
    try {
      await api.deleteSession(sessionId);
      _sessions = _sessions
          .where((entry) => entry.id != sessionId)
          .toList(growable: false);
      _runningIds = {..._runningIds}..remove(sessionId);
      notifyListeners();
      return true;
    } on ApiException catch (error) {
      if (error.isAuthFailure) {
        _markAuthLost();
      } else {
        _lastError = error.message;
        notifyListeners();
      }
    } catch (error) {
      _lastError = describeFailure(error);
      notifyListeners();
    }
    return false;
  }

  void markAuthLost([String? message]) {
    _markAuthLost(message);
  }

  void clearNotice() {
    if (_notice == null) return;
    _notice = null;
    notifyListeners();
  }

  void clearLastError() {
    if (_lastError == null) return;
    _lastError = null;
    notifyListeners();
  }

  Future<bool> _connectTo(PairedServer server, {bool silent = false}) async {
    if (_disposed) return false;
    _cancelPendingConnect();
    final generation = ++_connectGeneration;
    // A silent switch keeps the current client alive while the candidates are
    // probed: owning a working (if partly dead) transport is what lets the
    // open chat keep its draft and transcript, and keeps the global channel
    // delivering, instead of losing both for the duration of a route change.
    final previousApi = _api;
    final previousRelay = _relayTransport;
    if (!silent) {
      _stopGlobalEvents();
      _api = null;
      _relayTransport = null;
      previousApi?.dispose();
      previousRelay?.dispose();
    }
    final sameServer = _activeServer?.serverId == server.serverId;
    _resetCatalog(keepCached: sameServer);
    _activeServer = server;
    if (!silent) _phase = AppPhase.connecting;
    _lastError = null;
    _globalFailures = 0;
    notifyListeners();

    final candidates = server.tryOrder;
    if (candidates.isEmpty) {
      _phase = AppPhase.offline;
      _lastError = '没有可用的桌面端地址';
      notifyListeners();
      return false;
    }

    final completer = Completer<_CandidateConnection>();
    _pendingConnect = completer;
    var failed = 0;
    Object? lastFailure;
    for (var index = 0; index < candidates.length; index += 1) {
      final candidate = candidates[index];
      // Happy-eyeballs with a priority head start: the last working address
      // starts immediately, the alternates 1 s apart. A dead primary used to
      // consume its full timeout before the phone even tried the LAN path;
      // now the first verified host wins and the rest are disposed. The head
      // start still lets the encrypted relay win when it is healthy.
      unawaited(
        Future<void>.delayed(Duration(milliseconds: index * 1000))
            .then((_) async {
              if (_disposed ||
                  generation != _connectGeneration ||
                  completer.isCompleted) {
                return;
              }
              try {
                final result = await _attemptCandidate(server, candidate);
                if (_disposed ||
                    generation != _connectGeneration ||
                    completer.isCompleted) {
                  result.dispose();
                  return;
                }
                completer.complete(result);
              } catch (error) {
                if (_disposed || generation != _connectGeneration) return;
                failed += 1;
                if (error is _AuthLostException ||
                    (error is ApiException && error.isAuthFailure)) {
                  if (!completer.isCompleted) {
                    completer.completeError(
                      error is _AuthLostException
                          ? error
                          : _AuthLostException((error as ApiException).message),
                    );
                  }
                  return;
                }
                lastFailure = error;
                if (failed == candidates.length && !completer.isCompleted) {
                  completer.completeError(_NoCandidateException(lastFailure));
                }
              }
            }),
      );
    }

    _CandidateConnection winner;
    try {
      winner = await completer.future;
    } on _ConnectCancelled {
      return false;
    } on _AuthLostException catch (error) {
      if (_disposed || generation != _connectGeneration) return false;
      _markAuthLost(error.message);
      return false;
    } on _NoCandidateException catch (error) {
      if (_disposed || generation != _connectGeneration) return false;
      // A silent switch keeps the previous client: it is the only transport
      // the user has, and a failed route change must not turn a working
      // conversation into an offline screen.
      if (silent && previousApi != null) {
        _api = previousApi;
        _relayTransport = previousRelay;
        _lastError = null;
        // `_connectTo` stopped the global channel for the probe; the kept
        // client still owns it, so it has to be reopened here.
        _startGlobalEvents();
        notifyListeners();
        return false;
      }
      _phase = AppPhase.offline;
      _lastError = error.lastFailure == null
          ? '没有可用的桌面端地址'
          : describeFailure(error.lastFailure);
      _api = null;
      notifyListeners();
      return false;
    } finally {
      if (identical(_pendingConnect, completer)) _pendingConnect = null;
    }

    if (_disposed || generation != _connectGeneration) {
      winner.dispose();
      return false;
    }

    // The winning transport replaces the previous one; a silent switch still
    // tears the old client down here, just not before the new one is proven.
    previousApi?.dispose();
    previousRelay?.dispose();
    _relayTransport = winner.transport;
    _api = winner.api;
    var updated = server.copyWith(
      activeUrl: winner.candidate.url.toString(),
      label: winner.status.serverLabel ?? server.label,
    );
    updated = _mergeStatusCandidates(updated, winner.status);
    _activeServer = updated;
    _replaceServer(updated);
    _sessions = const [];
    _runningIds = <String>{};
    _projects = const [];
    _managedRoot = null;
    _projectsGeneration += 1;
    _knowledgeRevision += 1;
    _phase = AppPhase.online;
    _lastError = null;
    notifyListeners();
    await _persist();
    if (_disposed || generation != _connectGeneration) return false;
    // A silent switch left the old channel running; restart it so it is
    // rebuilt from the new cursor rather than left on the disposed client.
    if (silent) _stopGlobalEvents();
    _startGlobalEvents();
    await Future.wait([refreshSessions(), _loadProjects(), _loadCatalog()]);
    return true;
  }

  void _cancelPendingConnect() {
    final pending = _pendingConnect;
    _pendingConnect = null;
    if (pending != null && !pending.isCompleted) {
      pending.completeError(_ConnectCancelled());
    }
  }

  Future<_CandidateConnection> _attemptCandidate(
    PairedServer server,
    PairingCandidate candidate,
  ) async {
    if (candidate.isRelay) {
      final relayServerId = candidate.relayServerId;
      final hostKey = candidate.hostEncPubKey;
      if (relayServerId == null || hostKey == null) {
        throw TransportException('中继配对信息不完整');
      }
      final transport = RelayTransport(
        relayUrl: candidate.url.toString(),
        serverId: relayServerId,
        hostPublicKey: decodeBase64Url(hostKey),
      );
      DeniaApi? api;
      try {
        await transport.connect();
        api = _apiFactory(transport.baseUrl, server.token);
        final status = await api.status();
        final identity = status.serverId;
        if (identity == null) {
          throw TransportException('中继主机不是 Denia 桌面端');
        }
        if (identity != server.serverId) {
          throw TransportException('中继主机的身份与已配对电脑不一致');
        }
        if (!status.authenticated) {
          throw _AuthLostException('设备授权已失效，请重新扫码配对');
        }
        return _CandidateConnection(
          candidate: candidate,
          api: api,
          status: status,
          transport: transport,
        );
      } catch (_) {
        api?.dispose();
        transport.dispose();
        rethrow;
      }
    }

    final probe = _apiFactory(candidate.url.toString(), null);
    try {
      final status = await probe.status();
      if (status.serverId != server.serverId) {
        throw TransportException('${candidate.url.host} 的身份与已配对电脑不一致');
      }
    } finally {
      probe.dispose();
    }
    final api = _apiFactory(candidate.url.toString(), server.token);
    try {
      final status = await api.status();
      final identity = status.serverId;
      if (identity == null) {
        throw TransportException('${candidate.url.host} 不是 Denia 桌面端');
      }
      if (identity != server.serverId) {
        throw TransportException('${candidate.url.host} 的身份与已配对电脑不一致');
      }
      if (!status.authenticated) {
        throw _AuthLostException('设备授权已失效，请重新扫码配对');
      }
      return _CandidateConnection(
        candidate: candidate,
        api: api,
        status: status,
      );
    } catch (_) {
      api.dispose();
      rethrow;
    }
  }

  PairedServer _mergeStatusCandidates(
    PairedServer server,
    RemoteStatus status,
  ) {
    final candidates = mergePairingCandidates(
      current: server.candidates,
      relay: status.relayCandidate,
      tunnelUrl: status.publicUrl,
    );
    if (_sameCandidates(server.candidates, candidates)) return server;
    return server.copyWith(candidates: candidates);
  }

  static bool _sameCandidates(
    List<PairingCandidate> left,
    List<PairingCandidate> right,
  ) {
    if (left.length != right.length) return false;
    for (var index = 0; index < left.length; index += 1) {
      if (left[index].url.toString() != right[index].url.toString()) {
        return false;
      }
      if (left[index].type != right[index].type) return false;
    }
    return true;
  }

  Future<void> _adoptPairedServer(PairedServer incoming) async {
    PairedServer merged = incoming;
    for (final existing in _servers) {
      if (existing.serverId != incoming.serverId) continue;
      final candidates = <PairingCandidate>[...incoming.candidates];
      for (final old in existing.candidates) {
        if (!candidates.any(
          (candidate) => candidate.url.toString() == old.url.toString(),
        )) {
          candidates.add(old);
        }
      }
      merged = incoming.copyWith(candidates: candidates);
      break;
    }
    _replaceServer(merged);
    _activeServer = merged;
    await _persist();
    await _connectTo(merged);
  }

  void _replaceServer(PairedServer server) {
    final next = <PairedServer>[];
    var replaced = false;
    for (final existing in _servers) {
      if (existing.serverId == server.serverId) {
        next.add(server);
        replaced = true;
      } else {
        next.add(existing);
      }
    }
    if (!replaced) next.add(server);
    _servers = next;
  }

  Future<void> _loadProjects() async {
    final api = _api;
    if (api == null) return;
    final generation = ++_projectsGeneration;
    try {
      final listing = await api.projectListing();
      if (_disposed || generation != _projectsGeneration) return;
      _projects = listing.projects;
      _managedRoot = listing.managedRoot;
      notifyListeners();
    } on ApiException catch (error) {
      if (error.isAuthFailure) _markAuthLost();
    } catch (_) {
      // The session list still works without the project registry.
    }
  }

  /// Create a workspace on the connected desktop and make it available to the
  /// session picker immediately. Throws so the creator sheet can show the
  /// host's reason instead of a generic failure.
  Future<ProjectRecord> createProject({
    required String title,
    List<String> dirs = const [],
  }) async {
    final api = _api;
    if (api == null) throw TransportException('尚未连接到桌面端');
    final project = await api.createProject(title: title, dirs: dirs);
    _projects = [
      project,
      ..._projects.where((entry) => entry.id != project.id),
    ];
    if (!_disposed) notifyListeners();
    unawaited(_loadProjects());
    return project;
  }

  /// Loads the model catalog once, sharing one in-flight request between the
  /// initial connect and a picker that opens while the desktop is still slow.
  ///
  /// A single failed request used to leave the picker empty for the rest of
  /// the connection; retry transient transport/5xx failures here and let the
  /// caller force a refresh when it has a reason to (reconnect, user retry).
  Future<ModelCatalog?> ensureCatalog({bool force = false}) {
    final cached = _catalog;
    if (!force && cached != null) return Future.value(cached);
    final pending = _catalogFuture;
    if (pending != null) return pending;
    final api = _api;
    if (api == null || _phase != AppPhase.online) {
      if (cached == null) {
        _catalogError = '尚未连接到桌面端，请检查网络后重试';
      }
      return Future.value(cached);
    }
    final generation = _catalogGeneration;
    late final Future<ModelCatalog?> tracked;
    tracked = _fetchCatalog(api, generation).whenComplete(() {
      if (identical(_catalogFuture, tracked)) _catalogFuture = null;
    });
    _catalogFuture = tracked;
    return tracked;
  }

  Future<ModelCatalog?> _fetchCatalog(DeniaApi api, int generation) async {
    _catalogError = null;
    Object? lastError;
    const attempts = 3;
    try {
      for (var attempt = 0; attempt < attempts; attempt += 1) {
        if (_disposed || generation != _catalogGeneration) return _catalog;
        try {
          final catalog = await api.modelCatalog();
          if (_disposed || generation != _catalogGeneration) return _catalog;
          _catalog = catalog;
          _catalogError = null;
          return catalog;
        } on ApiException catch (error) {
          if (_disposed || generation != _catalogGeneration) return _catalog;
          if (error.isAuthFailure) {
            _markAuthLost(error.message);
            return _catalog;
          }
          lastError = error;
          final transient = error.status >= 500 || error.status == 429;
          if (!transient || attempt == attempts - 1) break;
        } catch (error) {
          if (_disposed || generation != _catalogGeneration) return _catalog;
          lastError = error;
          if (attempt == attempts - 1) break;
        }
        // The first attempt usually loses to a cold relay handshake; give the
        // tunnel two short windows to settle instead of waiting for a re-pair.
        await Future<void>.delayed(
          Duration(milliseconds: attempt == 0 ? 350 : 900),
        );
      }
      if (!_disposed && generation == _catalogGeneration) {
        _catalogError = lastError == null
            ? '模型目录加载失败'
            : describeFailure(lastError);
      }
      return _catalog;
    } finally {
      if (!_disposed && generation == _catalogGeneration) {
        notifyListeners();
      }
    }
  }

  void _resetCatalog({bool keepCached = false}) {
    _catalogGeneration += 1;
    _catalogFuture = null;
    _catalogError = null;
    if (!keepCached) _catalog = null;
  }

  Future<void> _loadCatalog() async {
    await ensureCatalog(force: true);
  }

  Future<void> _persist() async {
    try {
      await _repository.save(_servers, _activeServer?.serverId);
    } catch (error) {
      _lastError = '配对信息保存失败：${describeFailure(error)}';
      if (!_disposed) notifyListeners();
    }
  }

  Future<String> _ensureInstallId() async {
    final existing = _installId;
    if (existing != null) return existing;
    final snapshot = await _repository.load();
    _installId = snapshot.installId;
    return snapshot.installId;
  }

  void _markAuthLost([String? message]) {
    _connectGeneration += 1;
    _cancelPendingConnect();
    _stopGlobalEvents();
    _api?.dispose();
    _api = null;
    _relayTransport?.dispose();
    _relayTransport = null;
    _phase = AppPhase.authLost;
    _lastError = message ?? '设备授权已失效，请重新扫码配对';
    notifyListeners();
  }

  // —— global push channel ——

  void _startGlobalEvents() {
    _globalGeneration += 1;
    _globalAttempt = 0;
    _globalPollGeneration += 1;
    _globalSseProbe?.cancel();
    _globalSseProbe = null;
    _openGlobalEvents(_globalGeneration);
  }

  void _openGlobalEvents(int generation) {
    if (_disposed || generation != _globalGeneration) return;
    final api = _api;
    if (api == null || _phase != AppPhase.online) return;
    _globalReconnect?.cancel();
    _globalReconnect = null;
    unawaited(_globalSub?.cancel());
    _globalSub = null;
    final connection = ++_globalConnection;

    _globalSub = api
        .stream(
          '/api/events',
          onOpen: () {
            if (generation != _globalGeneration ||
                connection != _globalConnection) {
              return;
            }
            _globalAttempt = 0;
            _globalFailures = 0;
            _resetGlobalWatchdog(generation, connection);
            _armGlobalProbe(generation, connection);
          },
        )
        .listen(
          (frame) {
            if (generation != _globalGeneration ||
                connection != _globalConnection) {
              return;
            }
            _globalSseProbe?.cancel();
            _globalSseProbe = null;
            _globalAttempt = 0;
            _globalFailures = 0;
            _resetGlobalWatchdog(generation, connection);
            _onGlobalFrame(frame);
          },
          onError: (Object error) {
            if (generation != _globalGeneration ||
                connection != _globalConnection) {
              return;
            }
            _globalSseProbe?.cancel();
            _globalSseProbe = null;
            if (error is ApiException && error.isAuthFailure) {
              _markAuthLost(error.message);
              return;
            }
            _scheduleGlobalReconnect(generation, connection);
          },
          onDone: () {
            _globalSseProbe?.cancel();
            _globalSseProbe = null;
            _scheduleGlobalReconnect(generation, connection);
          },
          cancelOnError: true,
        );
    _resetGlobalWatchdog(generation, connection);
  }

  void _armGlobalProbe(int generation, int connection) {
    _globalSseProbe?.cancel();
    _globalSseProbe = Timer(const Duration(seconds: 4), () {
      if (generation != _globalGeneration || connection != _globalConnection) {
        return;
      }
      // Same buffering problem as session follow: keep the app usable through
      // Cloudflare Quick Tunnel by falling back to the poll endpoint.
      _startGlobalPolling(generation, connection);
    });
  }

  void _startGlobalPolling(int generation, int connection) {
    if (_disposed || _phase != AppPhase.online) return;
    if (generation != _globalGeneration || connection != _globalConnection) {
      return;
    }
    _globalGeneration += 1;
    _globalConnection += 1;
    _globalPollGeneration += 1;
    final pollGeneration = _globalPollGeneration;
    _globalSseProbe?.cancel();
    _globalSseProbe = null;
    unawaited(_globalSub?.cancel());
    _globalSub = null;
    _globalWatchdog?.cancel();
    _globalWatchdog = null;
    _globalReconnect?.cancel();
    _globalReconnect = null;
    unawaited(_pollGlobalLoop(pollGeneration));
  }

  Future<void> _pollGlobalLoop(int generation) async {
    var failures = 0;
    while (!_disposed &&
        _phase == AppPhase.online &&
        generation == _globalPollGeneration) {
      final api = _api;
      if (api == null) return;
      final started = DateTime.now();
      try {
        final result = await api.pollGlobalEvents(after: _globalSeq);
        if (generation != _globalPollGeneration) return;
        failures = 0;
        _globalSeq = max(_globalSeq, result.seq);
        _runningIds = result.running.toSet();
        for (final event in result.events) {
          _handleGlobalEvent(event);
        }
        notifyListeners();
        // The server holds the request until an event or 25 s, so the next
        // poll starts immediately. The small guard only covers a server that
        // ignores `wait` and returns instantly without news.
        final elapsed = DateTime.now().difference(started);
        if (result.events.isEmpty &&
            elapsed < const Duration(milliseconds: 200)) {
          await Future<void>.delayed(const Duration(milliseconds: 200));
        }
      } on ApiException catch (error) {
        if (error.isAuthFailure) {
          _markAuthLost(error.message);
          return;
        }
        failures += 1;
        if (failures >= 3) {
          await _failoverConnection();
          return;
        }
        await Future<void>.delayed(Duration(seconds: min(5, 1 + failures)));
      } catch (_) {
        failures += 1;
        if (failures >= 3) {
          await _failoverConnection();
          return;
        }
        await Future<void>.delayed(Duration(seconds: min(5, 1 + failures)));
      }
    }
  }

  void _resetGlobalWatchdog(int generation, int connection) {
    _globalWatchdog?.cancel();
    _globalWatchdog = Timer(const Duration(seconds: 40), () {
      if (generation != _globalGeneration || connection != _globalConnection) {
        return;
      }
      _scheduleGlobalReconnect(generation, connection);
    });
  }

  void _scheduleGlobalReconnect(int generation, int connection) {
    if (_disposed || generation != _globalGeneration) return;
    if (connection != _globalConnection) return;
    if (_phase != AppPhase.online) return;
    _globalWatchdog?.cancel();
    _globalWatchdog = null;
    _globalAttempt += 1;
    _globalFailures += 1;
    // Retrying the same dead address forever is the classic remote failure:
    // after a few misses, re-probe every candidate (LAN, relay, tunnel).
    if (_globalFailures >= 3 && !_failoverInFlight) {
      unawaited(_failoverConnection());
      return;
    }
    if (_globalReconnect != null) return;
    final seconds = _backoffSeconds(_globalAttempt);
    _globalReconnect = Timer(Duration(seconds: seconds), () {
      _globalReconnect = null;
      if (generation != _globalGeneration) return;
      _openGlobalEvents(generation);
    });
  }

  Future<void> _failoverConnection() async {
    if (_disposed || _failoverInFlight) return;
    final server = _activeServer;
    if (server == null || _phase != AppPhase.online) return;
    _failoverInFlight = true;
    // Switching routes is a repair, not an outage: the current screen keeps
    // running and the switch happens underneath, so an open conversation is
    // not torn down (and does not lose its draft) for a few seconds.
    try {
      await _connectTo(server, silent: true);
    } finally {
      _failoverInFlight = false;
    }
  }

  void _onGlobalFrame(SseFrame frame) {
    if (frame.data.isEmpty) return;
    final JsonMap event;
    try {
      event = asMap(jsonDecode(frame.data));
    } catch (_) {
      return;
    }
    _handleGlobalEvent(event);
  }

  void _handleGlobalEvent(JsonMap event) {
    switch (asString(event['type'])) {
      case 'hb':
        return;
      case 'sessions-updated':
        _debounceRefresh();
        return;
      case 'knowledge-updated':
        _knowledgeRevision += 1;
        // Crawls report every page; coalesce the UI notification so the
        // session list does not rebuild on each progress tick.
        _knowledgeNotifyTimer?.cancel();
        _knowledgeNotifyTimer = Timer(const Duration(milliseconds: 250), () {
          if (!_disposed) notifyListeners();
        });
        return;
      case 'running-snapshot':
        final ids = asStringList(event['ids']);
        _runningIds = ids.toSet();
        notifyListeners();
        return;
      case 'running-changed':
        final id = asStringOrNull(event['id']);
        if (id == null) return;
        final next = {..._runningIds};
        if (asBool(event['running'])) {
          next.add(id);
        } else {
          next.remove(id);
        }
        _runningIds = next;
        notifyListeners();
        return;
      default:
        return;
    }
  }

  void _debounceRefresh() {
    _refreshDebounce?.cancel();
    _refreshDebounce = Timer(const Duration(milliseconds: 350), () {
      unawaited(refreshSessions());
      unawaited(_loadProjects());
    });
  }

  void _stopGlobalEvents() {
    _globalGeneration += 1;
    _globalConnection += 1;
    _globalPollGeneration += 1;
    _globalSseProbe?.cancel();
    _globalSseProbe = null;
    _globalSub?.cancel();
    _globalSub = null;
    _globalWatchdog?.cancel();
    _globalWatchdog = null;
    _globalReconnect?.cancel();
    _globalReconnect = null;
    _refreshDebounce?.cancel();
    _refreshDebounce = null;
    _knowledgeNotifyTimer?.cancel();
    _knowledgeNotifyTimer = null;
  }

  static int _backoffSeconds(int attempt) {
    const steps = [1, 2, 4, 8, 15, 30];
    final index = min(attempt - 1, steps.length - 1);
    return steps[max(0, index)];
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state != AppLifecycleState.resumed) return;
    if (_phase == AppPhase.online) {
      // Background execution may leave a half-open WebSocket and SSE stream.
      // Reconnect the tunnel immediately instead of waiting for the backoff
      // timer, then rebuild the event stream from the last cursor.
      final relay = _relayTransport;
      if (relay != null) unawaited(relay.wake());
      _startGlobalEvents();
      unawaited(refreshCandidates());
      final catalog = _catalog;
      if (catalog == null || catalog.isEmpty) {
        // The first connect may have raced the radio waking up; pick the
        // catalog back up as soon as the app is foregrounded again.
        unawaited(ensureCatalog(force: true));
      }
    } else if (_phase == AppPhase.offline) {
      unawaited(retryConnection());
    }
  }

  @override
  void dispose() {
    _disposed = true;
    _connectGeneration += 1;
    _cancelPendingConnect();
    if (_observingLifecycle) {
      WidgetsBinding.instance.removeObserver(this);
      _observingLifecycle = false;
    }
    _stopGlobalEvents();
    _api?.dispose();
    _api = null;
    _relayTransport?.dispose();
    _relayTransport = null;
    super.dispose();
  }
}
