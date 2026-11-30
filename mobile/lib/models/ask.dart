import '../core/json.dart';
import 'session.dart';

class AskOption {
  const AskOption(this.label, {this.description, this.recommended = false});

  final String label;
  final String? description;
  final bool recommended;

  static AskOption? fromJson(JsonMap map) {
    final label = asStringOrNull(map['label']);
    if (label == null) return null;
    return AskOption(
      label,
      description: asStringOrNull(map['description']),
      recommended: asBool(map['recommended']),
    );
  }
}

class AskQuestion {
  const AskQuestion({
    required this.id,
    required this.text,
    this.header,
    this.detail,
    this.options = const [],
    this.multiSelect = false,
  });

  final String id;
  final String text;
  final String? header;
  final String? detail;
  final List<AskOption> options;
  final bool multiSelect;

  static AskQuestion? fromJson(JsonMap map) {
    final id = asStringOrNull(map['id']);
    final text = asStringOrNull(map['question']);
    if (id == null || text == null) return null;
    return AskQuestion(
      id: id,
      text: text,
      header: asStringOrNull(map['header']),
      detail: asStringOrNull(map['detail']),
      options: asMapList(map['options'])
          .map(AskOption.fromJson)
          .whereType<AskOption>()
          .toList(growable: false),
      multiSelect: asBool(map['multiSelect']),
    );
  }
}

class AskRequest {
  const AskRequest({
    required this.id,
    required this.callId,
    required this.questions,
    required this.deadline,
  });

  final String id;
  final String callId;
  final List<AskQuestion> questions;
  final DateTime deadline;

  static AskRequest? fromEvent(SessionEnvelope event) {
    final data = event.data;
    final id = asStringOrNull(data['request_id']);
    final callId = asStringOrNull(data['call_id']);
    if (id == null || callId == null) return null;
    final questions = asMapList(data['questions'])
        .map(AskQuestion.fromJson)
        .whereType<AskQuestion>()
        .toList(growable: false);
    if (questions.isEmpty) return null;
    final start = asDate(event.time) ?? DateTime.now();
    return AskRequest(
      id: id,
      callId: callId,
      questions: questions,
      deadline: start.add(
        Duration(milliseconds: asInt(data['timeout_ms'], 300000)),
      ),
    );
  }
}

class AskAnswer {
  const AskAnswer({
    required this.id,
    this.selected = const [],
    this.custom,
    this.skipped = false,
  });

  final String id;
  final List<String> selected;
  final String? custom;
  final bool skipped;

  static AskAnswer? fromJson(JsonMap map) {
    final id = asStringOrNull(map['id']);
    if (id == null) return null;
    return AskAnswer(
      id: id,
      selected: asStringList(map['selected']),
      custom: asStringOrNull(map['custom']),
      skipped: asBool(map['skipped']),
    );
  }

  JsonMap toJson() => {
    'id': id,
    'selected': skipped ? const <String>[] : selected,
    if (!skipped && custom != null) 'custom': custom,
    if (skipped) 'skipped': true,
  };
}

enum AskOutcome { answered, timedOut, cancelled, unavailable }

class AskResolution {
  const AskResolution(this.outcome, {this.answers = const [], this.reason});

  final AskOutcome outcome;
  final List<AskAnswer> answers;
  final String? reason;

  static AskResolution fromJson(Object? value) {
    final map = asMap(value);
    return AskResolution(
      switch (map['outcome']) {
        'answered' => AskOutcome.answered,
        'timed-out' => AskOutcome.timedOut,
        'cancelled' => AskOutcome.cancelled,
        _ => AskOutcome.unavailable,
      },
      answers: asMapList(map['answers'])
          .map(AskAnswer.fromJson)
          .whereType<AskAnswer>()
          .toList(growable: false),
      reason: asStringOrNull(map['reason']),
    );
  }
}
