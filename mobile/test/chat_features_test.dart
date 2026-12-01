import 'dart:async';
import 'dart:convert';

import 'package:denia_mobile/core/json.dart';
import 'package:denia_mobile/data/api_client.dart';
import 'package:denia_mobile/data/sse.dart';
import 'package:denia_mobile/models/context_usage.dart';
import 'package:denia_mobile/models/goal.dart';
import 'package:denia_mobile/models/session.dart';
import 'package:denia_mobile/models/slash.dart';
import 'package:denia_mobile/models/transcript.dart';
import 'package:denia_mobile/state/chat_controller.dart';
import 'package:flutter_test/flutter_test.dart';

JsonMap _event(int seq, String type, [String? text]) => {
  'seq': seq,
  'time': 1,
  'type': type,
  if (text != null) 'text': text,
};

class _LiveApi extends DeniaApi {
  _LiveApi() : super(baseUrl: 'http://127.0.0.1:1');

  final frames = StreamController<SseFrame>.broadcast();
  final contextRequests = <Completer<ContextUsage?>>[];
  final cursors = <String>[];
  List<JsonMap> events = [];
  int snapshots = 0;

  void push(JsonMap event) => frames.add(SseFrame(data: jsonEncode(event)));

  @override
  Future<SessionPage> fetchSessionPage(
    String sessionId, {
    int? before,
    int limit = 300,
  }) async {
    snapshots++;
    return SessionPage(
      header: SessionHeader(
        id: sessionId,
        cwd: 'D:/work',
        createdAt: DateTime(2026),
      ),
      events: events,
      total: events.length,
      hasMoreBefore: false,
      anchors: const [],
    );
  }

  @override
  Stream<SseFrame> stream(String path, {void Function()? onOpen}) {
    cursors.add(path.split('after=').last);
    // A test does not need the SSE handshake or watchdog; it feeds frames directly.
    return frames.stream;
  }

  @override
  Future<ContextUsage?> contextUsage(String sessionId) {
    final request = Completer<ContextUsage?>();
    contextRequests.add(request);
    return request.future;
  }

  @override
  Future<SessionGoal?> getGoal(String sessionId) async => null;

  @override
  Future<List<SlashEntry>> listSkills(String sessionId) async => [];
}

ChatController _chat(_LiveApi api) {
  final chat = ChatController(
    sessionId: 's1',
    summary: SessionSummary(
      id: 's1',
      createdAt: DateTime(2026),
      cwd: 'D:/work',
    ),
    apiProvider: () => api,
    onAuthLost: () {},
  );
  addTearDown(() async {
    chat.dispose();
    for (final request in api.contextRequests) {
      if (!request.isCompleted) request.complete(null);
    }
    await api.frames.close();
    api.dispose();
  });
  return chat;
}

Future<void> _flush() => Future<void>.delayed(Duration.zero);

void main() {
  test('slash respects token boundaries and omits the first-line gesture', () {
    const skill = SlashEntry('build-docs', 'Build docs');
    expect(activeSlashToken('request /bu', 11), (start: 8, query: 'bu'));
    expect(activeSlashToken('修复/bu', 5), isNull);
    expect(activeSlashToken('https://bu', 10), isNull);
    expect(parseLeadingCommand('  /plan\nreview'), (
      kind: 'plan',
      rest: 'review',
    ));
    expect(parseLeadingCommand('/plans'), isNull);
    expect(
      collectSkillTokens('/build-docs\nTry /build-docs too', [skill]),
      isEmpty,
    );
    expect(
      collectSkillTokens('Use /build-docs /build-docs and /build-docs-extra', [
        skill,
      ]),
      ['build-docs'],
    );
    final parsed = SlashEntry.skillsFromJson({
      'skills': [
        {'name': 'visible', 'userInvocable': true, 'modelInvocable': false},
        {'name': 'hidden', 'userInvocable': false},
      ],
    });
    expect(parsed.map((entry) => entry.name), ['visible']);
    expect(parsed.single.userOnly, isTrue);

    final matched = matchSlashEntries([
      const SlashEntry('auto-plan', 'Skill', kind: SlashKind.skill),
      const SlashEntry('plan-helper', 'Skill', kind: SlashKind.skill),
      ...SlashEntry.builtins,
    ], 'plan');
    expect(matched.map((entry) => entry.name), [
      'plan',
      'plan-helper',
      'auto-plan',
    ]);
  });

  test(
    'context event bursts schedule one trailing refresh without overlap',
    () async {
      final api = _LiveApi();
      final chat = _chat(api);
      await chat.load();
      await _flush();
      expect(api.contextRequests, hasLength(1));
      api.push(_event(1, 'request-context'));
      api.push(_event(2, 'user-message', 'Hello'));
      api.push(_event(3, 'args-cleared'));
      api.push(_event(4, 'permission-selection'));
      await _flush();
      expect(api.contextRequests, hasLength(1));
      api.contextRequests[0].complete(
        const ContextUsage(usedTokens: 50, windowTokens: 100),
      );
      await _flush();
      expect(api.contextRequests, hasLength(2));
      api.contextRequests[1].complete(
        const ContextUsage(usedTokens: 75, windowTokens: 100),
      );
      await _flush();
      expect(chat.contextUsage?.percent, 75);
    },
  );

  test('live rewind reloads once and follows from the new snapshot', () async {
    final api = _LiveApi()..events = [_event(2, 'user-message', 'Discard me')];
    final chat = _chat(api);
    await chat.load();
    expect(chat.items.whereType<UserMessageItem>().single.text, 'Discard me');
    final marker = _event(3, 'session-rewound');
    api.events = [marker, _event(4, 'user-message', 'Keep me')];
    api.push(marker);
    api.push(_event(4, 'user-message', 'stale queued frame'));
    await _flush();
    expect(api.snapshots, 2);
    expect(api.cursors, ['2', '4']);
    expect(chat.items.whereType<UserMessageItem>().single.text, 'Keep me');
  });
}
