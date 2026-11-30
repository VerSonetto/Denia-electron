import 'package:material_ui/material_ui.dart';

import '../../models/ask.dart';
import '../../theme.dart';

class AskEntry extends StatelessWidget {
  const AskEntry({
    super.key,
    required this.request,
    required this.pendingCount,
    required this.onTap,
  });

  // The transcript scrolls behind the composer dock.
  static double dockExtentOf(BuildContext context) =>
      (MediaQuery.textScalerOf(context).scale(28) + 16)
          .clamp(64.0, double.infinity)
          .toDouble();

  final AskRequest request;
  final int pendingCount;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final title = pendingCount > 1 ? '$pendingCount 组问题待回答' : '有问题待回答';
    final question = request.questions.first.text;
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 0, 16, 8),
      child: Semantics(
        liveRegion: true,
        button: true,
        label: '$title，$question',
        excludeSemantics: true,
        onTap: onTap,
        child: Material(
          color: context.deniaSurface,
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(16),
            side: BorderSide(color: context.deniaBorderStrong),
          ),
          clipBehavior: Clip.antiAlias,
          child: InkWell(
            onTap: onTap,
            child: SizedBox(
              height: dockExtentOf(context) - 8,
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 12),
                child: Row(
                  children: [
                    const AskGlyph(),
                    const SizedBox(width: 10),
                    Expanded(
                      child: Column(
                        mainAxisAlignment: MainAxisAlignment.center,
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            title,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: const TextStyle(
                              fontSize: 13,
                              fontWeight: FontWeight.w600,
                            ),
                          ),
                          Text(
                            question,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(
                              fontSize: 12,
                              color: context.deniaMuted,
                            ),
                          ),
                        ],
                      ),
                    ),
                    const SizedBox(width: 8),
                    Icon(
                      Icons.keyboard_arrow_up_rounded,
                      size: 20,
                      color: context.deniaMuted,
                    ),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class AskGlyph extends StatelessWidget {
  const AskGlyph({super.key});

  @override
  Widget build(BuildContext context) {
    return Container(
      width: 34,
      height: 34,
      decoration: BoxDecoration(
        color: context.deniaHoverFill,
        borderRadius: BorderRadius.circular(10),
      ),
      child: Icon(Icons.quiz_outlined, size: 18, color: context.deniaText),
    );
  }
}

class AskHistoryTile extends StatelessWidget {
  const AskHistoryTile({
    super.key,
    required this.request,
    required this.resolution,
    required this.running,
  });

  final AskRequest request;
  final AskResolution? resolution;
  final bool running;

  @override
  Widget build(BuildContext context) {
    final result = resolution;
    final status = switch (result?.outcome) {
      AskOutcome.answered => '已作答',
      AskOutcome.timedOut => '等待超时',
      AskOutcome.cancelled => '已放弃',
      AskOutcome.unavailable => '无法提问',
      null => running ? '待回答' : '未回答',
    };
    final color = switch (result?.outcome) {
      AskOutcome.answered => context.deniaSuccess,
      AskOutcome.timedOut => context.deniaWarning,
      _ => context.deniaMuted,
    };
    final title = Text(
      request.questions.first.text,
      maxLines: 1,
      overflow: TextOverflow.ellipsis,
      style: TextStyle(
        fontSize: 13,
        fontWeight: FontWeight.w500,
        color: context.deniaText,
      ),
    );
    final subtitle = Text(
      request.questions.length > 1
          ? '$status · ${request.questions.length} 个问题'
          : status,
      style: TextStyle(fontSize: 12, color: color),
    );
    final answers = {
      for (final answer in result?.answers ?? const <AskAnswer>[])
        answer.id: answer,
    };
    return Container(
      margin: const EdgeInsets.only(bottom: 8),
      decoration: BoxDecoration(
        color: context.deniaSurface,
        border: Border.all(color: context.deniaBorder),
        borderRadius: BorderRadius.circular(14),
      ),
      child: result == null
          ? ListTile(
              dense: true,
              leading: const AskGlyph(),
              title: title,
              subtitle: subtitle,
            )
          : ExpansionTile(
              key: PageStorageKey('ask-history-${request.id}'),
              shape: const Border(),
              collapsedShape: const Border(),
              leading: const AskGlyph(),
              title: title,
              subtitle: subtitle,
              expandedCrossAxisAlignment: CrossAxisAlignment.start,
              childrenPadding: const EdgeInsets.fromLTRB(16, 0, 16, 14),
              children: [
                if (result.reason != null)
                  Text(
                    result.reason!,
                    style: TextStyle(color: context.deniaMuted),
                  ),
                for (final question in request.questions)
                  _AnswerSummary(
                    question: question,
                    answer: answers[question.id],
                  ),
              ],
            ),
    );
  }
}

class _AnswerSummary extends StatelessWidget {
  const _AnswerSummary({required this.question, this.answer});

  final AskQuestion question;
  final AskAnswer? answer;

  @override
  Widget build(BuildContext context) {
    final selected = answer?.selected ?? const <String>[];
    final custom = answer?.custom;
    return Padding(
      padding: const EdgeInsets.only(top: 10),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            question.text,
            style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w500),
          ),
          const SizedBox(height: 4),
          if (answer?.skipped == true || (selected.isEmpty && custom == null))
            Text(
              answer?.skipped == true ? '已跳过' : '未回答',
              style: TextStyle(fontSize: 12, color: context.deniaMuted),
            )
          else ...[
            if (selected.isNotEmpty)
              Wrap(
                spacing: 5,
                runSpacing: 5,
                children: [
                  for (final label in selected)
                    DecoratedBox(
                      decoration: BoxDecoration(
                        borderRadius: BorderRadius.circular(8),
                        color: context.deniaLayer2,
                        border: Border.all(color: context.deniaBorder),
                      ),
                      child: Padding(
                        padding: const EdgeInsets.symmetric(
                          horizontal: 8,
                          vertical: 3,
                        ),
                        child: Text(
                          label,
                          style: const TextStyle(fontSize: 12),
                        ),
                      ),
                    ),
                ],
              ),
            if (custom != null)
              Padding(
                padding: EdgeInsets.only(top: selected.isEmpty ? 0 : 5),
                child: SelectableText(
                  custom,
                  style: TextStyle(fontSize: 13, color: context.deniaMuted),
                ),
              ),
          ],
        ],
      ),
    );
  }
}
