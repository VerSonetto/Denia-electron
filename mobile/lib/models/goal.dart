import '../core/json.dart';

class SessionGoal {
  SessionGoal.fromJson(JsonMap map)
    : objective = asString(map['objective']),
      status = asString(map['status']),
      tokenBudget = asIntOrNull(map['tokenBudget']),
      tokensUsed = asInt(map['tokensUsed']),
      timeUsedSeconds = asInt(map['timeUsedSeconds']),
      activeRunStartedAtMs = asIntOrNull(map['activeRunStartedAtMs']),
      iteration = asInt(map['iteration']),
      verifications = asMapList(map['verifications'])
          .map(GoalVerification.fromJson)
          .toList(growable: false);

  static SessionGoal? fromView(JsonMap map) =>
      map['goal'] is Map ? SessionGoal.fromJson(asMap(map['goal'])) : null;

  final String objective;
  final String status;
  final int? tokenBudget;
  final int tokensUsed;
  final int timeUsedSeconds;
  final int? activeRunStartedAtMs;
  final int iteration;
  final List<GoalVerification> verifications;

  bool get isRunning => status == 'active' && activeRunStartedAtMs != null;

  int liveElapsedSeconds([DateTime? now]) {
    final started = activeRunStartedAtMs;
    if (!isRunning || started == null) return timeUsedSeconds;
    final current = (now ?? DateTime.now()).millisecondsSinceEpoch;
    final delta = ((current - started) / 1000).floor();
    return timeUsedSeconds + (delta > 0 ? delta : 0);
  }

  String get statusLabel => switch (status) {
    'active' => '进行中',
    'paused' => '已暂停',
    'budget-limited' => '预算已用尽',
    'complete' => '已完成',
    _ => status,
  };
}

class GoalVerification {
  GoalVerification.fromJson(JsonMap map)
    : iteration = asInt(map['iteration']),
      outcome = asString(map['outcome']),
      at = asInt(map['at']),
      reason = asStringOrNull(map['reason']),
      nextAction = asStringOrNull(map['nextAction']);

  final int iteration;
  final String outcome;
  final int at;
  final String? reason;
  final String? nextAction;

  String get outcomeLabel => switch (outcome) {
    'pass' => '通过',
    'not-satisfied' => '未达成',
    'failed' => '校验失败',
    _ => outcome,
  };
}
