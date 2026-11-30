import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:denia_mobile/core/errors.dart';
import 'package:denia_mobile/core/json.dart';
import 'package:denia_mobile/data/api_client.dart';
import 'package:denia_mobile/data/sse.dart';
import 'package:denia_mobile/models/ask.dart';
import 'package:denia_mobile/models/context_usage.dart';
import 'package:denia_mobile/models/session.dart';
import 'package:denia_mobile/models/transcript.dart';
import 'package:denia_mobile/state/chat_controller.dart';
import 'package:flutter_test/flutter_test.dart';

final start = DateTime(2026, 11, 30).millisecondsSinceEpoch;

JsonMap _ask(int seq, String id) => {
  'type': 'ask-requested',
  'seq': seq,
  'time': start,
  'request_id': id,
  'call_id': 'call-$id',
  'timeout_ms': 60000,
  'questions': [
    {
      'id': 'q1',
      'question': '继续吗？',
      'header': '范围',
      'multiSelect': true,
      'options': [
        {'label': 'Go', 'recommended': true},
      ],
    },
  ],
};

JsonMap _resolved(int seq, String id, String outcome) => {
  'type': 'ask-resolved',
  'seq': seq,
  'time': start + 1,
  'request_id': id,
  'resolution': {
    'outcome': outcome,
    if (outcome == 'answered')
      'answers': [
        {
          'id': 'q1',
          'selected': ['Go'],
          'custom': 'also test',
        },
      ],
  },
};

class _FixtureApi extends DeniaApi {
  _FixtureApi() : super(baseUrl: 'http://127.0.0.1:1');

  final frames = StreamController<SseFrame>();
  final attempts = <Completer<void>>[];

  @override
  Future<SessionPage> fetchSessionPage(
    String sessionId, {
    int? before,
    int limit = 300,
  }) async {
    return SessionPage(
      header: SessionHeader(
        id: sessionId,
        cwd: 'project',
        createdAt: DateTime(2026),
      ),
      events: [_ask(1, 'first')],
      total: 1,
      hasMoreBefore: false,
      anchors: const [],
    );
  }

  @override
  Future<ContextUsage?> contextUsage(String sessionId) async => null;

  @override
  Stream<SseFrame> stream(String path, {void Function()? onOpen}) =>
      frames.stream;

  void emit(JsonMap event) => frames.add(SseFrame(data: jsonEncode(event)));

  @override
  Future<void> settleAsk(
    String sessionId,
    String requestId,
    List<AskAnswer> answers, {
    bool cancel = false,
  }) {
    final pending = Completer<void>();
    attempts.add(pending);
    return pending.future;
  }
}

void main() {
  test('snapshot projection links calls, overlapping requests, and settled answers', () {
    final folder = TranscriptFolder();
    for (final map in [
      _ask(1, 'first'),
      _ask(2, 'second'),
      _resolved(3, 'first', 'answered'),
    ]) {
      folder.apply(SessionEnvelope.fromJson(map)!);
    }
    final list = folder.items.cast<ToolItem>();
    expect(list, hasLength(2));
    expect(list.first.ask!.deadline.millisecondsSinceEpoch, start + 60000);
    expect(list.first.ask!.questions.single.options.single.recommended, isTrue);
    expect(list.first.askResolution!.answers.single.custom, 'also test');
    expect(list.first.isRunning, isFalse);
    expect(folder.pendingAsks.map((ask) => ask.id), ['second']);
    folder.apply(
      SessionEnvelope.fromJson(_resolved(4, 'second', 'timed-out'))!,
    );
    folder.apply(
      SessionEnvelope.fromJson({
        'seq': 5,
        'type': 'tool-result',
        'call_id': 'call-first',
        'name': 'ask',
      })!,
    );
    expect(folder.items, hasLength(2));
    expect(folder.pendingAsks, isEmpty);
    expect(list.last.askResolution!.outcome, AskOutcome.timedOut);
  });

  test('controller handles SSE, duplicate taps, retry and already resolved requests', () async {
    final api = _FixtureApi();
    final controller = ChatController(
      sessionId: 'session',
      summary: SessionSummary(
        id: 'session',
        createdAt: DateTime(2026),
        cwd: 'project',
      ),
      apiProvider: () => api,
      onAuthLost: () {},
    );
    addTearDown(() async {
      controller.dispose();
      await api.frames.close();
      api.dispose();
    });
    await controller.load();
    expect(controller.pendingAsks.single.id, 'first');
    api.emit(_ask(2, 'second'));
    await Future<void>.delayed(Duration.zero);
    expect(controller.pendingAsks.map((it) => it.id), ['first', 'second']);

    const answers = [
      AskAnswer(id: 'q1', selected: ['Go']),
    ];
    final sending = controller.settleAsk('first', answers);
    expect(controller.isAskSettling('first'), isTrue);
    await controller.settleAsk('first', answers);
    expect(api.attempts, hasLength(1));
    api.attempts.single.completeError(TransportException('offline'));
    expect(await sending, 'offline');
    expect(controller.isAskPending('first'), isTrue);
    final retry = controller.settleAsk('first', answers);
    api.attempts.last.completeError(ApiException(404, 'ask/not-found', 'done'));
    expect(await retry, isNull);
    expect(controller.pendingAsks.single.id, 'second');
    api.emit(_resolved(3, 'first', 'answered'));
    api.emit(_resolved(4, 'second', 'cancelled'));
    await Future<void>.delayed(Duration.zero);
    expect(controller.pendingAsks, isEmpty);
    expect(
      (controller.items.first as ToolItem).askResolution!.outcome,
      AskOutcome.answered,
    );
  });

  test('paired HTTP calls send the exact Settle Ask wire body', () async {
    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    final api = DeniaApi(
      baseUrl: 'http://127.0.0.1:${server.port}',
      token: 'fixture',
    );
    addTearDown(() async {
      api.dispose();
      await server.close(force: true);
    });
    final seen = <(List<String>, String, String?, Object?)>[];
    server.listen((request) async {
      seen.add((
        request.uri.pathSegments,
        request.method,
        request.headers.value('authorization'),
        jsonDecode(await utf8.decoder.bind(request).join()),
      ));
      request.response.headers.contentType = ContentType.json;
      request.response.write('{"ok":true}');
      await request.response.close();
    });
    await api.settleAsk('session one', 'ask-1', const [
      AskAnswer(id: 'q1', selected: ['Go'], custom: 'More'),
      AskAnswer(id: 'q2', skipped: true),
    ]);
    await api.settleAsk('session one', 'ask-2', const [], cancel: true);
    expect(seen[0].$1, ['api', 'sessions', 'session one', 'asks', 'ask-1']);
    expect(seen[0].$2, 'POST');
    expect(seen[0].$3, 'Bearer fixture');
    expect(seen[0].$4, {
      'answers': [
        {
          'id': 'q1',
          'selected': ['Go'],
          'custom': 'More',
        },
        {'id': 'q2', 'selected': [], 'skipped': true},
      ],
    });
    expect(seen[1].$4, {'answers': [], 'cancel': true});
  });
}
