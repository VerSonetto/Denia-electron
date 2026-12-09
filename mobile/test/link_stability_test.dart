import 'dart:async';
import 'dart:convert';

import 'package:denia_mobile/core/errors.dart';
import 'package:denia_mobile/data/api_client.dart';
import 'package:denia_mobile/data/sse.dart';
import 'package:denia_mobile/models/context_usage.dart';
import 'package:denia_mobile/models/goal.dart';
import 'package:denia_mobile/models/session.dart';
import 'package:denia_mobile/models/slash.dart';
import 'package:denia_mobile/state/chat_controller.dart';
import 'package:flutter_test/flutter_test.dart';

/// One session follow stream that a test can open, close and fail at will.
///
/// Each `stream()` call creates a controller the test owns, so a reconnect is
/// observable as a new subscription instead of a silent swap inside the client.
class _StreamingApi extends DeniaApi {
  _StreamingApi() : super(baseUrl: 'http://127.0.0.1:1');

  final List<StreamController<SseFrame>> streams = [];
  final List<String> cursors = [];
  int polls = 0;
  int snapshots = 0;

  StreamController<SseFrame> get current => streams.last;

  @override
  Future<SessionPage> fetchSessionPage(
    String sessionId, {
    int? before,
    int limit = 300,
  }) async {
    snapshots += 1;
    return SessionPage(
      header: SessionHeader(
        id: sessionId,
        cwd: 'D:/work',
        createdAt: DateTime(2026),
      ),
      events: const [],
      total: 0,
      hasMoreBefore: false,
      anchors: const [],
    );
  }

  @override
  Stream<SseFrame> stream(String path, {void Function()? onOpen}) {
    cursors.add(path.split('after=').last);
    final controller = StreamController<SseFrame>();
    streams.add(controller);
    if (onOpen != null) scheduleMicrotask(onOpen);
    return controller.stream;
  }

  @override
  Future<SessionEventPoll> pollSessionEvents(
    String sessionId, {
    required int after,
    int waitSeconds = 25,
  }) async {
    polls += 1;
    return SessionEventPoll(envelopes: const [], seq: after);
  }

  @override
  Future<ContextUsage?> contextUsage(String sessionId) async => null;

  @override
  Future<SessionGoal?> getGoal(String sessionId) async => null;

  @override
  Future<List<SlashEntry>> listSkills(String sessionId) async => const [];
}

/// A host whose very first snapshot request fails — the tunnel is still being
/// woken when the user opens the session for the first time.
class _FlakySnapshotApi extends _StreamingApi {
  int attempts = 0;

  @override
  Future<SessionPage> fetchSessionPage(
    String sessionId, {
    int? before,
    int limit = 300,
  }) {
    attempts += 1;
    if (attempts == 1) throw TransportException('请求超时');
    return super.fetchSessionPage(sessionId, before: before, limit: limit);
  }
}

({ChatController chat, _StreamingApi api}) _build({
  Duration linkGrace = const Duration(milliseconds: 60),
  Duration sseProbe = const Duration(minutes: 5),
  Duration watchdog = const Duration(minutes: 5),
}) {
  final api = _StreamingApi();
  final chat = ChatController(
    sessionId: 's1',
    summary: SessionSummary(
      id: 's1',
      createdAt: DateTime(2026),
      cwd: 'D:/work',
    ),
    apiProvider: () => api,
    onAuthLost: () {},
    linkGrace: linkGrace,
    sseProbe: sseProbe,
    watchdog: watchdog,
    backoff: const [Duration(milliseconds: 20)],
  );
  addTearDown(() async {
    chat.dispose();
    for (final stream in api.streams) {
      if (!stream.isClosed) unawaited(stream.close());
    }
    api.dispose();
  });
  return (chat: chat, api: api);
}

void main() {  test('a stream that never sends a frame is not reported as disconnected', () async {
    final (:chat, :api) = _build(
      linkGrace: const Duration(milliseconds: 40),
    );
    await chat.load();
    // The handshake completed, so `onOpen` fired, but the body is being held by
    // an intermediary: no frame has arrived yet. An unconfirmed attempt is not
    // an outage, so even a window shorter than the silence must stay quiet.
    expect(api.streams, hasLength(1));
    await Future<void>.delayed(const Duration(milliseconds: 120));

    expect(chat.connected, isTrue);
    expect(chat.linkDegraded, isFalse);
  });

  test('a blip that reconnects inside the grace window stays silent', () async {
    final (:chat, :api) = _build(
      linkGrace: const Duration(milliseconds: 300),
    );
    await chat.load();
    api.current.add(SseFrame(data: jsonEncode({'seq': 1, 'type': 'hb'})));
    await Future<void>.delayed(Duration.zero);
    expect(chat.connected, isTrue);

    // The socket dies. Recovery starts at once, but the new stream has not
    // proven itself yet; the window has not run out, so nothing is reported.
    await api.current.close();
    await Future<void>.delayed(const Duration(milliseconds: 100));
    expect(api.streams, hasLength(2));
    expect(chat.linkDegraded, isFalse);
    expect(chat.connected, isTrue);

    api.streams[1].add(SseFrame(data: jsonEncode({'seq': 2, 'type': 'hb'})));
    await Future<void>.delayed(const Duration(milliseconds: 250));

    expect(chat.connected, isTrue);
    expect(chat.linkDegraded, isFalse);
    expect(chat.error, isNull);
  });

  test('an outage that outlives the grace window degrades, then heals itself', () async {
    final (:chat, :api) = _build(
      linkGrace: const Duration(milliseconds: 60),
      // Keep the SSE probe out of the way so this test only observes the
      // reconnect path.
      sseProbe: const Duration(minutes: 5),
    );
    await chat.load();
    api.current.add(SseFrame(data: jsonEncode({'seq': 1, 'type': 'hb'})));
    await Future<void>.delayed(Duration.zero);
    expect(chat.connected, isTrue);

    await api.current.close();
    await Future<void>.delayed(const Duration(milliseconds: 160));
    expect(chat.linkDegraded, isTrue);
    expect(chat.connected, isFalse);

    // Reconnects keep happening on their own; a frame on the newest one clears
    // the state without the user doing anything.
    expect(api.streams.length, greaterThan(1));
    api.current.add(SseFrame(data: jsonEncode({'seq': 2, 'type': 'hb'})));
    await Future<void>.delayed(const Duration(milliseconds: 30));

    expect(chat.connected, isTrue);
    expect(chat.linkDegraded, isFalse);
    expect(chat.error, isNull);
  });

  test('switching to the poll transport keeps the link up while it holds', () async {
    final (:chat, :api) = _build(
      sseProbe: const Duration(milliseconds: 40),
    );
    await chat.load();
    expect(api.streams, hasLength(1));

    // No frame within the probe window: the stream is assumed buffered and the
    // poll transport takes over. The first poll answers immediately, and the
    // link must never read as broken during the swap.
    await Future<void>.delayed(const Duration(milliseconds: 120));
    expect(api.polls, greaterThan(0));
    expect(chat.connected, isTrue);
    expect(chat.linkDegraded, isFalse);
  });

  test('the first snapshot retries on its own before showing an error', () async {
    final api = _FlakySnapshotApi();
    final chat = ChatController(
      sessionId: 's1',
      summary: SessionSummary(
        id: 's1',
        createdAt: DateTime(2026),
        cwd: 'D:/work',
      ),
      apiProvider: () => api,
      onAuthLost: () {},
      sseProbe: const Duration(minutes: 5),
      watchdog: const Duration(minutes: 5),
      backoff: const [Duration(milliseconds: 10)],
    );
    addTearDown(() async {
      chat.dispose();
      for (final stream in api.streams) {
        if (!stream.isClosed) unawaited(stream.close());
      }
      api.dispose();
    });

    await chat.load();
    // The host is still waking the tunnel: the first snapshot fails.
    expect(chat.loaded, isFalse);
    expect(api.attempts, 1);

    await Future<void>.delayed(const Duration(milliseconds: 120));
    expect(api.attempts, greaterThan(1));
    expect(chat.loaded, isTrue);
    expect(chat.error, isNull);
    expect(chat.connected, isTrue);
  });

  test('reconnectNow skips the remaining backoff', () async {
    final api = _StreamingApi();
    final chat = ChatController(
      sessionId: 's1',
      summary: SessionSummary(
        id: 's1',
        createdAt: DateTime(2026),
        cwd: 'D:/work',
      ),
      apiProvider: () => api,
      onAuthLost: () {},
      linkGrace: const Duration(milliseconds: 60),
      sseProbe: const Duration(minutes: 5),
      watchdog: const Duration(minutes: 5),
      // Long enough that only an explicit nudge can open a new stream.
      backoff: const [Duration(minutes: 5)],
    );
    addTearDown(() async {
      chat.dispose();
      for (final stream in api.streams) {
        if (!stream.isClosed) unawaited(stream.close());
      }
      api.dispose();
    });

    await chat.load();
    await api.current.close();
    await Future<void>.delayed(const Duration(milliseconds: 30));
    final before = api.streams.length;

    chat.reconnectNow();
    await Future<void>.delayed(const Duration(milliseconds: 30));
    expect(api.streams.length, before + 1);
  });
}
