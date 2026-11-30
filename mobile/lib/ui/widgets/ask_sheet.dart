import 'dart:async';

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import '../../models/ask.dart';
import '../../theme.dart';
import 'ask_entry.dart';
import 'markdown_view.dart';

/// Lives with the request, rather than the bottom sheet route.
class AskDraft {
  int page = 0;
  final Map<String, _DraftAnswer> _answers = {};

  _DraftAnswer _for(AskQuestion question) =>
      _answers.putIfAbsent(question.id, _DraftAnswer.new);

  List<AskAnswer> _serialize(List<AskQuestion> questions) => [
    for (final question in questions) _for(question).toAnswer(question),
  ];
}

class _DraftAnswer {
  final Set<String> selected = {};
  String custom = '';
  bool customOpen = false;
  bool skipped = false;

  bool get handled =>
      skipped || selected.isNotEmpty || custom.trim().isNotEmpty;

  AskAnswer toAnswer(AskQuestion question) {
    final text = custom.trim();
    return AskAnswer(
      id: question.id,
      selected: skipped || (!question.multiSelect && text.isNotEmpty)
          ? const []
          : selected.toList(growable: false),
      custom: !skipped && text.isNotEmpty ? text : null,
      skipped: skipped,
    );
  }
}

class AskAnswerSheet extends StatefulWidget {
  const AskAnswerSheet({
    super.key,
    required this.request,
    required this.draft,
    required this.pending,
    required this.busy,
    required this.onSettle,
  });

  final AskRequest request;
  final AskDraft draft;
  final bool pending;
  final bool busy;
  final Future<String?> Function(List<AskAnswer> answers, bool cancel) onSettle;

  @override
  State<AskAnswerSheet> createState() => _AskAnswerSheetState();
}

class _AskAnswerSheetState extends State<AskAnswerSheet> {
  final _scroll = ScrollController();
  final _focus = FocusNode();
  late final TextEditingController _text;
  late final Timer _timer;
  bool _confirming = false;
  bool _sending = false;
  String? _error;

  List<AskQuestion> get _questions => widget.request.questions;
  int get _page => widget.draft.page;
  AskQuestion get _question => _questions[_page];
  _DraftAnswer get _draft => widget.draft._for(_question);
  bool get _busy => _sending || widget.busy || !widget.pending;
  bool get _expired => !DateTime.now().isBefore(widget.request.deadline);
  bool get _canEdit => !_busy && !_expired && !_confirming;

  @override
  void initState() {
    super.initState();
    _text = TextEditingController(text: _draft.custom);
    _timer = Timer.periodic(const Duration(seconds: 1), (timer) {
      if (_expired) timer.cancel();
      setState(() {});
    });
    _closeIfSettled();
  }

  @override
  void didUpdateWidget(covariant AskAnswerSheet oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.pending && !widget.pending) _closeIfSettled();
  }

  void _closeIfSettled() {
    if (widget.pending) return;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted &&
          !widget.pending &&
          ModalRoute.of(context)?.isCurrent == true) {
        Navigator.of(context).pop();
      }
    });
  }

  @override
  void dispose() {
    _timer.cancel();
    _text.dispose();
    _focus.dispose();
    _scroll.dispose();
    super.dispose();
  }

  void _goTo(int page) {
    if (page == _page || page < 0 || page >= _questions.length || _confirming) {
      return;
    }
    _focus.unfocus();
    if (_scroll.hasClients) _scroll.jumpTo(0);
    setState(() {
      widget.draft.page = page;
      _text.text = _draft.custom;
    });
  }

  void _pick(String label) {
    HapticFeedback.selectionClick();
    setState(() {
      final draft = _draft..skipped = false;
      if (_question.multiSelect) {
        if (!draft.selected.add(label)) draft.selected.remove(label);
      } else {
        draft.selected
          ..clear()
          ..add(label);
        draft.custom = '';
        draft.customOpen = false;
        _text.clear();
        _focus.unfocus();
      }
    });
  }

  void _toggleCustom() {
    final opening = !_draft.customOpen;
    if (!opening) _focus.unfocus();
    setState(() {
      _draft
        ..customOpen = opening
        ..skipped = false;
      if (!_question.multiSelect) _draft.selected.clear();
    });
    if (opening) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted && _draft.customOpen && _canEdit) _focus.requestFocus();
      });
    }
  }

  void _skip() {
    _focus.unfocus();
    HapticFeedback.selectionClick();
    setState(() {
      _draft
        ..skipped = !_draft.skipped
        ..custom = ''
        ..customOpen = false
        ..selected.clear();
      _text.clear();
    });
  }

  void _advance() {
    if (!_canEdit || !_draft.handled) return;
    for (var offset = 1; offset < _questions.length; offset++) {
      final index = (_page + offset) % _questions.length;
      if (!widget.draft._for(_questions[index]).handled) {
        _goTo(index);
        return;
      }
    }
    unawaited(_settle(cancel: false));
  }

  Future<void> _settle({required bool cancel}) async {
    if (_busy || (!cancel && _expired)) return;
    _focus.unfocus();
    setState(() {
      _confirming = false;
      _sending = true;
      _error = null;
    });
    final error = await widget.onSettle(
      cancel ? const [] : widget.draft._serialize(_questions),
      cancel,
    );
    if (!mounted) return;
    setState(() {
      _sending = false;
      _error = error;
    });
  }

  String get _clock {
    final ms = widget.request.deadline
        .difference(DateTime.now())
        .inMilliseconds;
    if (ms <= 0) return '已超时';
    final seconds = (ms + 999) ~/ 1000;
    return '${seconds ~/ 60}:${(seconds % 60).toString().padLeft(2, '0')}';
  }

  @override
  Widget build(BuildContext context) {
    final keyboard = MediaQuery.viewInsetsOf(context).bottom;
    final done = _questions
        .where((question) => widget.draft._for(question).handled)
        .length;
    return AnimatedPadding(
      duration: const Duration(milliseconds: 160),
      curve: Curves.easeOut,
      padding: EdgeInsets.only(bottom: keyboard),
      child: FractionallySizedBox(
        heightFactor: keyboard > 0 ? 1 : 0.84,
        child: Material(
          color: context.deniaSurface,
          borderRadius: const BorderRadius.vertical(top: Radius.circular(24)),
          clipBehavior: Clip.antiAlias,
          child: LayoutBuilder(
            builder: (context, limits) => Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                if (limits.maxHeight >= 188) _header(context, done),
                Expanded(child: _body(context)),
                _footer(context, done == _questions.length),
              ],
            ),
          ),
        ),
      ),
    );
  }

  Widget _header(BuildContext context, int done) {
    return Column(
      children: [
        const SizedBox(height: 8),
        Container(
          width: 28,
          height: 4,
          decoration: BoxDecoration(
            color: context.deniaBorderStrong,
            borderRadius: BorderRadius.circular(4),
          ),
        ),
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 3, 8, 6),
          child: Row(
            children: [
              const AskGlyph(),
              const SizedBox(width: 10),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    const Text(
                      '向你提问',
                      style: TextStyle(
                        fontSize: 15,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                    Text(
                      '已处理 $done/${_questions.length}',
                      style: TextStyle(fontSize: 12, color: context.deniaMuted),
                    ),
                  ],
                ),
              ),
              Icon(
                Icons.schedule_rounded,
                size: 15,
                color: _expired ? context.deniaWarning : context.deniaMuted,
              ),
              const SizedBox(width: 4),
              Text(
                _clock,
                style: TextStyle(
                  fontSize: 12,
                  color: _expired ? context.deniaWarning : context.deniaMuted,
                ),
              ),
              IconButton(
                tooltip: '收起提问',
                onPressed: () => Navigator.of(context).pop(),
                icon: const Icon(Icons.keyboard_arrow_down_rounded),
              ),
            ],
          ),
        ),
        Divider(height: 1, color: context.deniaBorder),
      ],
    );
  }

  Widget _body(BuildContext context) {
    final question = _question;
    final draft = _draft;
    final options = question.options;
    return ListView(
      controller: _scroll,
      padding: const EdgeInsets.fromLTRB(16, 14, 16, 16),
      children: [
        if (_questions.length > 1) ...[
          SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            child: Row(
              children: [
                for (var index = 0; index < _questions.length; index++)
                  Padding(
                    padding: const EdgeInsets.only(right: 4),
                    child: _step(context, index),
                  ),
              ],
            ),
          ),
          const SizedBox(height: 14),
        ],
        Wrap(
          spacing: 8,
          runSpacing: 4,
          crossAxisAlignment: WrapCrossAlignment.center,
          children: [
            if (question.header != null)
              Text(
                question.header!,
                style: TextStyle(
                  fontSize: 12,
                  color: context.deniaMuted,
                  fontWeight: FontWeight.w600,
                ),
              ),
            _tag(
              context,
              options.isEmpty
                  ? '自由填写'
                  : question.multiSelect
                  ? '可多选'
                  : '单选',
            ),
            if (draft.skipped) _tag(context, '已跳过'),
          ],
        ),
        const SizedBox(height: 5),
        Text(
          question.text,
          style: const TextStyle(
            fontSize: 20,
            height: 1.3,
            fontWeight: FontWeight.w600,
          ),
        ),
        if (question.detail != null) ...[
          const SizedBox(height: 6),
          MarkdownView(question.detail!, compact: true),
        ],
        const SizedBox(height: 14),
        for (final option in options)
          _choice(
            context,
            label: option.label,
            description: option.description,
            recommended: option.recommended,
            selected: draft.selected.contains(option.label),
            multi: question.multiSelect,
            onTap: _canEdit ? () => _pick(option.label) : null,
          ),
        if (options.isNotEmpty)
          _choice(
            context,
            label: '自己填写',
            description: !draft.customOpen && draft.custom.trim().isNotEmpty
                ? draft.custom
                : null,
            selected: draft.customOpen || draft.custom.trim().isNotEmpty,
            multi: question.multiSelect,
            custom: true,
            onTap: _canEdit ? _toggleCustom : null,
          ),
        if (options.isEmpty || draft.customOpen)
          TextField(
            controller: _text,
            focusNode: _focus,
            enabled: _canEdit,
            minLines: 2,
            maxLines: 5,
            textInputAction: TextInputAction.newline,
            keyboardType: TextInputType.multiline,
            decoration: const InputDecoration(
              labelText: '你的回答',
              alignLabelWithHint: true,
            ),
            onChanged: (value) => setState(() {
              if (!question.multiSelect) draft.selected.clear();
              draft
                ..custom = value
                ..skipped = false;
            }),
          ),
      ],
    );
  }

  Widget _step(BuildContext context, int index) {
    final answer = widget.draft._for(_questions[index]);
    final current = index == _page;
    final label = answer.skipped
        ? '已跳过'
        : answer.handled
        ? '已作答'
        : '待回答';
    return Semantics(
      label: '第 ${index + 1} 题，$label',
      selected: current,
      button: true,
      child: InkWell(
        onTap: _confirming ? null : () => _goTo(index),
        borderRadius: BorderRadius.circular(12),
        child: Container(
          constraints: const BoxConstraints(minWidth: 44, minHeight: 44),
          alignment: Alignment.center,
          decoration: BoxDecoration(
            color: current ? context.deniaActiveFill : context.deniaLayer2,
            border: Border.all(
              color: current ? context.deniaText : context.deniaBorder,
            ),
            borderRadius: BorderRadius.circular(12),
          ),
          child: ExcludeSemantics(
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                Text(
                  '${index + 1}',
                  style: TextStyle(
                    fontSize: 13,
                    color: current ? context.deniaText : context.deniaMuted,
                  ),
                ),
                if (answer.handled)
                  Icon(
                    answer.skipped ? Icons.remove_rounded : Icons.check_rounded,
                    size: 13,
                    color: answer.skipped
                        ? context.deniaMuted
                        : context.deniaSuccess,
                  ),
              ],
            ),
          ),
        ),
      ),
    );
  }

  Widget _tag(BuildContext context, String label, {bool recommended = false}) {
    return DecoratedBox(
      decoration: BoxDecoration(
        color: context.deniaHoverFill,
        borderRadius: BorderRadius.circular(10),
      ),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 2),
        child: Text(
          label,
          style: TextStyle(
            fontSize: 11,
            fontWeight: recommended ? FontWeight.w600 : FontWeight.w500,
            color: recommended ? context.deniaText : context.deniaMuted,
          ),
        ),
      ),
    );
  }

  Widget _choice(
    BuildContext context, {
    required String label,
    required bool selected,
    required bool multi,
    required VoidCallback? onTap,
    String? description,
    bool recommended = false,
    bool custom = false,
  }) {
    final symbol = custom
        ? Icons.edit_outlined
        : multi
        ? (selected
              ? Icons.check_box_rounded
              : Icons.check_box_outline_blank_rounded)
        : (selected
              ? Icons.radio_button_checked_rounded
              : Icons.radio_button_unchecked_rounded);
    return Padding(
      padding: const EdgeInsets.only(bottom: 7),
      child: Semantics(
        button: true,
        selected: selected,
        child: Material(
          color: selected ? context.deniaActiveFill : context.deniaLayer2,
          shape: RoundedRectangleBorder(
            side: BorderSide(
              color: selected ? context.deniaText : context.deniaBorder,
            ),
            borderRadius: BorderRadius.circular(12),
          ),
          clipBehavior: Clip.antiAlias,
          child: InkWell(
            onTap: onTap,
            child: Container(
              constraints: const BoxConstraints(minHeight: 50),
              padding: const EdgeInsets.symmetric(vertical: 11, horizontal: 12),
              child: Row(
                children: [
                  Icon(
                    symbol,
                    size: 19,
                    color: selected ? context.deniaText : context.deniaMuted,
                  ),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Wrap(
                          spacing: 7,
                          runSpacing: 3,
                          crossAxisAlignment: WrapCrossAlignment.center,
                          children: [
                            Text(
                              label,
                              style: const TextStyle(
                                fontSize: 14,
                                fontWeight: FontWeight.w500,
                              ),
                            ),
                            if (recommended)
                              _tag(context, '推荐', recommended: true),
                          ],
                        ),
                        if (description != null)
                          Text(
                            description,
                            maxLines: custom ? 2 : null,
                            overflow: custom ? TextOverflow.ellipsis : null,
                            style: TextStyle(
                              fontSize: 13,
                              height: 1.4,
                              color: context.deniaMuted,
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
      ),
    );
  }

  Widget _footer(BuildContext context, bool ready) {
    return DecoratedBox(
      decoration: BoxDecoration(
        border: Border(top: BorderSide(color: context.deniaBorder)),
      ),
      child: SafeArea(
        top: false,
        minimum: const EdgeInsets.fromLTRB(12, 6, 12, 8),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            if (_confirming)
              const Padding(
                padding: EdgeInsets.symmetric(horizontal: 4, vertical: 4),
                child: Text(
                  '确定放弃这组问题？未提交的回答将不会发送。',
                  style: TextStyle(fontSize: 13),
                ),
              )
            else if (_error != null)
              Semantics(
                liveRegion: true,
                child: Padding(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 4,
                    vertical: 4,
                  ),
                  child: Text(
                    '发送失败。草稿已保留，请重试。',
                    style: TextStyle(fontSize: 13, color: context.deniaDanger),
                  ),
                ),
              ),
            OverflowBar(
              alignment: MainAxisAlignment.end,
              overflowAlignment: OverflowBarAlignment.end,
              spacing: 4,
              children: _confirming
                  ? [
                      TextButton(
                        onPressed: () => setState(() => _confirming = false),
                        child: const Text('继续作答'),
                      ),
                      TextButton(
                        onPressed: _busy
                            ? null
                            : () => unawaited(_settle(cancel: true)),
                        style: TextButton.styleFrom(
                          foregroundColor: context.deniaDanger,
                        ),
                        child: const Text('确认放弃'),
                      ),
                    ]
                  : [
                      TextButton(
                        onPressed: _busy
                            ? null
                            : () {
                                _focus.unfocus();
                                setState(() => _confirming = true);
                              },
                        child: const Text('放弃'),
                      ),
                      TextButton(
                        onPressed: _canEdit ? _skip : null,
                        child: Text(_draft.skipped ? '取消跳过' : '跳过'),
                      ),
                      if (_questions.length > 1)
                        IconButton(
                          tooltip: '上一题',
                          onPressed: _page > 0 ? () => _goTo(_page - 1) : null,
                          icon: const Icon(Icons.arrow_back_rounded, size: 18),
                        ),
                      FilledButton(
                        onPressed: _canEdit && _draft.handled ? _advance : null,
                        child: Text(
                          _busy
                              ? '正在发送…'
                              : ready || _questions.length == 1
                              ? '提交回答'
                              : '下一题',
                        ),
                      ),
                    ],
            ),
          ],
        ),
      ),
    );
  }
}
