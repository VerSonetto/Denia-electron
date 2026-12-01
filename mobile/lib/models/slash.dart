import '../core/json.dart';

enum SlashKind { command, skill }

class SlashEntry {
  const SlashEntry(
    this.name,
    this.description, {
    this.kind = SlashKind.skill,
    this.userOnly = false,
  });

  final String name;
  final String description;
  final SlashKind kind;
  final bool userOnly;

  bool get isImmediate => kind == SlashKind.command && name == 'compact';

  static const builtins = [
    SlashEntry('plan', '切换到计划模式，先规划后经批准执行', kind: SlashKind.command),
    SlashEntry('compact', '立即压缩当前会话的历史上下文', kind: SlashKind.command),
    SlashEntry('goal', '查看、设置或管理会话长期目标', kind: SlashKind.command),
  ];

  static List<SlashEntry> skillsFromJson(JsonMap body) => [
    for (final skill in asMapList(body['skills']))
      if (skill['userInvocable'] == true && asString(skill['name']).isNotEmpty)
        SlashEntry(
          asString(skill['name']),
          asString(skill['description']),
          kind: SlashKind.skill,
          userOnly: skill['modelInvocable'] == false,
        ),
  ];
}

/// Filters and orders slash entries by [query]: prefix hits precede substring
/// hits within each group, and commands always precede skills.
List<SlashEntry> matchSlashEntries(Iterable<SlashEntry> entries, String query) {
  final normalized = query.trim().toLowerCase();
  bool matches(SlashEntry entry) =>
      normalized.isEmpty || entry.name.toLowerCase().contains(normalized);

  List<SlashEntry> ordered(Iterable<SlashEntry> group) {
    final prefix = <SlashEntry>[];
    final substring = <SlashEntry>[];
    for (final entry in group) {
      if (!matches(entry)) continue;
      if (normalized.isEmpty ||
          entry.name.toLowerCase().startsWith(normalized)) {
        prefix.add(entry);
      } else {
        substring.add(entry);
      }
    }
    return [...prefix, ...substring];
  }

  return [
    ...ordered(entries.where((entry) => entry.kind == SlashKind.command)),
    ...ordered(entries.where((entry) => entry.kind == SlashKind.skill)),
  ];
}

// Capture the boundary rather than using a lookbehind so the patterns remain
// portable across all Dart RegExp backends.
final _active = RegExp(r'(?:^|\s)(/([a-zA-Z0-9_-]*))$', unicode: true);
final _scan = RegExp(r'(?:^|\s)/([a-zA-Z0-9_-]+)', unicode: true);
final _bare = RegExp(r'^/([a-z0-9]+(?:-[a-z0-9]+)*)$', unicode: true);
final _leading = RegExp(
  r'^/(plan|compact|goal)(?:$|\s([\s\S]*)$)',
  unicode: true,
);

({int start, String query})? activeSlashToken(String text, int caret) {
  final end = caret.clamp(0, text.length);
  final match = _active.firstMatch(text.substring(0, end));
  if (match == null || match.end != end) return null;
  return (start: end - match[1]!.length, query: match[2]!);
}

({String kind, String rest})? parseLeadingCommand(String text) {
  final match = _leading.firstMatch(text.trimLeft());
  return match == null ? null : (kind: match[1]!, rest: match[2]?.trim() ?? '');
}

List<String> collectSkillTokens(String text, Iterable<SlashEntry> skills) {
  final known = skills.map((entry) => entry.name).toSet();
  final bareName = _bare.firstMatch(text.split('\n').first.trim())?[1];
  return {
    for (final match in _scan.allMatches(text))
      if (known.contains(match[1]) && match[1] != bareName) match[1]!,
  }.toList(growable: false);
}
