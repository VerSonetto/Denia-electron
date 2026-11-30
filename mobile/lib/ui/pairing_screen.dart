import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import '../core/constants.dart';
import '../core/errors.dart';
import '../models/server.dart';
import '../state/app_controller.dart';
import '../theme.dart';
import 'scanner_screen.dart';
import 'widgets/denia_logo.dart';
import 'widgets/input_surface.dart';

class PairingScreen extends StatefulWidget {
  const PairingScreen({super.key, required this.app, this.embedded = false});

  final AppController app;
  final bool embedded;

  @override
  State<PairingScreen> createState() => _PairingScreenState();
}

class _PairingScreenState extends State<PairingScreen> {
  final TextEditingController _deviceName = TextEditingController(text: '我的手机');
  bool _busy = false;
  String _busyText = '';
  String? _error;

  @override
  void dispose() {
    _deviceName.dispose();
    super.dispose();
  }

  Future<void> _scan() async {
    final link = await Navigator.of(context).push<String>(
      MaterialPageRoute<String>(builder: (_) => const ScannerScreen()),
    );
    if (link == null || !mounted) return;
    await _runPair(
      () => widget.app.pairWithLink(
        link: link,
        deviceName: _deviceName.text.trim(),
      ),
      '正在验证电脑…',
    );
  }

  Future<void> _pasteLink() async {
    final link = await showModalBottomSheet<String>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (_) => const _PasteLinkSheet(),
    );
    if (link == null || !mounted) return;
    await _runPair(
      () => widget.app.pairWithLink(
        link: link,
        deviceName: _deviceName.text.trim(),
      ),
      '正在验证电脑…',
    );
  }

  Future<void> _manualCode() async {
    final result = await showModalBottomSheet<({String address, String code})>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (_) => const _ManualCodeSheet(),
    );
    if (result == null || !mounted) return;
    await _runPair(
      () => widget.app.pairWithCode(
        address: result.address,
        code: result.code,
        deviceName: _deviceName.text.trim(),
      ),
      '正在兑换配对码…',
    );
  }

  Future<void> _runPair(Future<void> Function() action, String label) async {
    if (_busy) return;
    setState(() {
      _busy = true;
      _busyText = label;
      _error = null;
    });
    try {
      await action();
      if (!mounted) return;
      if (widget.app.phase == AppPhase.online) {
        setState(() => _busy = false);
        if (widget.embedded) {
          Navigator.of(context).pop();
        } else {
          ScaffoldMessenger.of(context).showSnackBar(
            SnackBar(
              content: Text('已连接到「${widget.app.activeServer?.label ?? '桌面端'}」'),
            ),
          );
        }
      } else {
        setState(() {
          _busy = false;
          _error = widget.app.lastError ?? '配对已完成，但暂时连接不上桌面端。';
        });
      }
    } on PairingException catch (error) {
      if (!mounted) return;
      setState(() {
        _busy = false;
        _error = error.message;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _busy = false;
        _error = describeFailure(error);
      });
    }
  }

  Future<void> _connectExisting(String serverId) async {
    if (_busy) return;
    if (widget.app.phase == AppPhase.authLost) {
      setState(() => _error = '这台电脑的授权已失效，请重新扫描二维码或输入新的配对码。');
      return;
    }
    setState(() {
      _busy = true;
      _busyText = '正在连接…';
    });
    await widget.app.switchServer(serverId);
    if (!mounted) return;
    setState(() {
      _busy = false;
      _error = widget.app.phase == AppPhase.online
          ? null
          : widget.app.lastError;
    });
    if (widget.embedded && widget.app.phase == AppPhase.online) {
      Navigator.of(context).pop();
    }
  }

  @override
  Widget build(BuildContext context) {
    final authLost = widget.app.phase == AppPhase.authLost;
    return AnnotatedRegion<SystemUiOverlayStyle>(
      value: context.deniaSystemUi,
      child: Scaffold(
        backgroundColor: Colors.transparent,
        appBar: widget.embedded
            ? AppBar(
                backgroundColor: Colors.transparent,
                title: const Text('添加电脑'),
                centerTitle: false,
                systemOverlayStyle: context.deniaSystemUi,
              )
            : null,
        body: DeniaBackdrop(
          heroGlow: true,
          child: Stack(
            children: [
              SafeArea(
                child: Center(
                  child: SingleChildScrollView(
                    padding: EdgeInsets.fromLTRB(
                      22,
                      widget.embedded ? 12 : 36,
                      22,
                      32,
                    ),
                    child: ConstrainedBox(
                      constraints: const BoxConstraints(maxWidth: 420),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                          if (!widget.embedded) ...[
                            const Center(child: DeniaLogo(size: 46)),
                            const SizedBox(height: 18),
                            const Text(
                              '连接你的 Denia',
                              textAlign: TextAlign.center,
                              style: TextStyle(
                                fontSize: 25,
                                fontWeight: FontWeight.w600,
                                letterSpacing: -0.5,
                              ),
                            ),
                            const SizedBox(height: 8),
                            Text(
                              '扫码或输入配对码，随时在手机上查看并继续电脑上的会话。',
                              textAlign: TextAlign.center,
                              style: TextStyle(
                                fontSize: 13,
                                height: 1.6,
                                color: context.deniaMuted,
                              ),
                            ),
                            const SizedBox(height: 26),
                          ],
                          if (authLost || _error != null) ...[
                            _ErrorBanner(
                              text:
                                  _error ??
                                  widget.app.lastError ??
                                  '设备授权已失效，请重新配对。',
                            ),
                            const SizedBox(height: 14),
                          ],
                          InputSurface(
                            radius: 24,
                            padding: const EdgeInsets.fromLTRB(18, 16, 18, 18),
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.stretch,
                              children: [
                                Row(
                                  children: [
                                    Icon(
                                      Icons.smartphone_rounded,
                                      size: 16,
                                      color: context.deniaTertiary,
                                    ),
                                    const SizedBox(width: 8),
                                    Text(
                                      '设备名称',
                                      style: TextStyle(
                                        fontSize: 12,
                                        color: context.deniaTertiary,
                                      ),
                                    ),
                                    const SizedBox(width: 12),
                                    Expanded(
                                      child: TextField(
                                        controller: _deviceName,
                                        textAlign: TextAlign.right,
                                        textInputAction: TextInputAction.done,
                                        style: const TextStyle(
                                          fontSize: 14,
                                          fontWeight: FontWeight.w500,
                                        ),
                                        decoration: const InputDecoration(
                                          isDense: true,
                                          filled: false,
                                          contentPadding: EdgeInsets.symmetric(
                                            vertical: 6,
                                          ),
                                          border: InputBorder.none,
                                          enabledBorder: InputBorder.none,
                                          focusedBorder: InputBorder.none,
                                          hintText: '我的手机',
                                        ),
                                      ),
                                    ),
                                  ],
                                ),
                                Padding(
                                  padding: const EdgeInsets.only(
                                    top: 6,
                                    bottom: 16,
                                  ),
                                  child: Divider(
                                    height: 1,
                                    color: context.deniaBorderSubtle,
                                  ),
                                ),
                                FilledButton.icon(
                                  onPressed: _busy ? null : _scan,
                                  icon: const Icon(
                                    Icons.qr_code_scanner_rounded,
                                    size: 18,
                                  ),
                                  label: const Text('扫描配对二维码'),
                                ),
                                const SizedBox(height: 10),
                                Row(
                                  children: [
                                    Expanded(
                                      child: _GhostPillAction(
                                        icon: Icons.link_rounded,
                                        label: '粘贴链接',
                                        onTap: _busy ? null : _pasteLink,
                                      ),
                                    ),
                                    const SizedBox(width: 8),
                                    Expanded(
                                      child: _GhostPillAction(
                                        icon: Icons.keyboard_alt_outlined,
                                        label: '输入配对码',
                                        onTap: _busy ? null : _manualCode,
                                      ),
                                    ),
                                  ],
                                ),
                              ],
                            ),
                          ),
                          if (widget.app.servers.isNotEmpty) ...[
                            const SizedBox(height: 22),
                            Padding(
                              padding: const EdgeInsets.only(
                                left: 4,
                                bottom: 8,
                              ),
                              child: Text(
                                '已配对的电脑',
                                style: TextStyle(
                                  fontSize: 12,
                                  fontWeight: FontWeight.w500,
                                  color: context.deniaTertiary,
                                ),
                              ),
                            ),
                            Container(
                              decoration: BoxDecoration(
                                color: context.deniaSurface,
                                borderRadius: BorderRadius.circular(20),
                                border: Border.all(
                                  color: context.deniaBorderSubtle,
                                ),
                              ),
                              clipBehavior: Clip.antiAlias,
                              child: Column(
                                children: [
                                  for (
                                    var index = 0;
                                    index < widget.app.servers.length;
                                    index += 1
                                  ) ...[
                                    if (index > 0)
                                      Divider(
                                        height: 1,
                                        color: context.deniaBorderSubtle,
                                      ),
                                    _ServerTile(
                                      server: widget.app.servers[index],
                                      active:
                                          widget.app.activeServer?.serverId ==
                                          widget.app.servers[index].serverId,
                                      onTap: () => _connectExisting(
                                        widget.app.servers[index].serverId,
                                      ),
                                    ),
                                  ],
                                ],
                              ),
                            ),
                          ],
                          const SizedBox(height: 22),
                          Text(
                            '设备令牌仅保存在系统安全存储 · 私有中继全程端到端加密\nDenia Mobile v$kAppVersion',
                            textAlign: TextAlign.center,
                            style: TextStyle(
                              fontSize: 11.5,
                              height: 1.7,
                              color: context.deniaTertiary,
                            ),
                          ),
                        ],
                      ),
                    ),
                  ),
                ),
              ),
              if (_busy)
                Positioned.fill(
                  child: ColoredBox(
                    color: context.deniaBg.withValues(alpha: 0.72),
                    child: Center(
                      child: InputSurface(
                        radius: 20,
                        padding: const EdgeInsets.symmetric(
                          horizontal: 24,
                          vertical: 20,
                        ),
                        child: Column(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            const DeniaInkMark(size: 28),
                            const SizedBox(height: 12),
                            Text(
                              _busyText,
                              style: TextStyle(
                                fontSize: 13,
                                color: context.deniaMuted,
                              ),
                            ),
                          ],
                        ),
                      ),
                    ),
                  ),
                ),
            ],
          ),
        ),
      ),
    );
  }
}

class _GhostPillAction extends StatelessWidget {
  const _GhostPillAction({
    required this.icon,
    required this.label,
    required this.onTap,
  });

  final IconData icon;
  final String label;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    return Material(
      color: context.deniaHoverFill,
      shape: StadiumBorder(
        side: BorderSide(color: context.deniaBorderSubtle),
      ),
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: onTap,
        child: SizedBox(
          height: 42,
          child: Row(
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              Icon(icon, size: 16, color: context.deniaMuted),
              const SizedBox(width: 6),
              Text(
                label,
                style: TextStyle(
                  fontSize: 13,
                  fontWeight: FontWeight.w500,
                  color: context.deniaText,
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _PasteLinkSheet extends StatefulWidget {
  const _PasteLinkSheet();

  @override
  State<_PasteLinkSheet> createState() => _PasteLinkSheetState();
}

class _PasteLinkSheetState extends State<_PasteLinkSheet> {
  final TextEditingController _controller = TextEditingController();

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  Future<void> _readClipboard() async {
    final data = await Clipboard.getData(Clipboard.kTextPlain);
    if (!mounted || data?.text == null) return;
    setState(() => _controller.text = data!.text!.trim());
  }

  @override
  Widget build(BuildContext context) {
    final bottom = MediaQuery.viewInsetsOf(context).bottom;
    return Padding(
      padding: EdgeInsets.only(bottom: bottom),
      child: SafeArea(
        child: Padding(
          padding: const EdgeInsets.fromLTRB(20, 2, 20, 20),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Row(
                children: [
                  const Expanded(
                    child: Text(
                      '粘贴配对链接',
                      style: TextStyle(
                        fontSize: 17,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                  ),
                  TextButton.icon(
                    onPressed: _readClipboard,
                    icon: const Icon(Icons.content_paste_rounded, size: 15),
                    label: const Text('剪贴板'),
                  ),
                ],
              ),
              const SizedBox(height: 10),
              TextField(
                controller: _controller,
                autofocus: true,
                minLines: 2,
                maxLines: 4,
                style: monoStyle(context, size: 13),
                decoration: const InputDecoration(
                  hintText: 'denia://connect?v=2&p=…',
                ),
              ),
              const SizedBox(height: 14),
              ValueListenableBuilder<TextEditingValue>(
                valueListenable: _controller,
                builder: (context, value, _) {
                  final text = value.text.trim();
                  return FilledButton(
                    onPressed: text.isEmpty
                        ? null
                        : () => Navigator.pop(context, text),
                    child: const Text('连接'),
                  );
                },
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _ManualCodeSheet extends StatefulWidget {
  const _ManualCodeSheet();

  @override
  State<_ManualCodeSheet> createState() => _ManualCodeSheetState();
}

class _ManualCodeSheetState extends State<_ManualCodeSheet> {
  final TextEditingController _address = TextEditingController();
  final TextEditingController _code = TextEditingController();

  @override
  void dispose() {
    _address.dispose();
    _code.dispose();
    super.dispose();
  }

  void _submit() {
    final addr = _address.text.trim();
    final pin = _code.text.trim();
    if (addr.isEmpty || pin.isEmpty) return;
    Navigator.pop(context, (address: addr, code: pin));
  }

  @override
  Widget build(BuildContext context) {
    final bottom = MediaQuery.viewInsetsOf(context).bottom;
    return Padding(
      padding: EdgeInsets.only(bottom: bottom),
      child: SafeArea(
        child: SingleChildScrollView(
          padding: const EdgeInsets.fromLTRB(20, 2, 20, 20),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              const Text(
                '输入配对码',
                style: TextStyle(fontSize: 17, fontWeight: FontWeight.w600),
              ),
              const SizedBox(height: 14),
              TextField(
                controller: _address,
                autofocus: true,
                keyboardType: TextInputType.url,
                autocorrect: false,
                style: monoStyle(context, size: 13.5),
                decoration: const InputDecoration(
                  labelText: '桌面端地址',
                  hintText: '192.168.1.8:43656',
                ),
              ),
              const SizedBox(height: 10),
              TextField(
                controller: _code,
                autocorrect: false,
                textAlign: TextAlign.center,
                textCapitalization: TextCapitalization.characters,
                onSubmitted: (_) => _submit(),
                style: monoStyle(
                  context,
                  size: 16,
                  weight: FontWeight.w600,
                  letterSpacing: 2.8,
                ),
                decoration: const InputDecoration(
                  labelText: '8 位配对码',
                  hintText: 'ABCD-EFGH',
                ),
              ),
              const SizedBox(height: 10),
              Text(
                '桌面端「远程访问」页面会同时显示监听地址与配对码。',
                style: TextStyle(
                  fontSize: 11.5,
                  height: 1.5,
                  color: context.deniaTertiary,
                ),
              ),
              const SizedBox(height: 16),
              AnimatedBuilder(
                animation: Listenable.merge([_address, _code]),
                builder: (context, _) {
                  final valid =
                      _address.text.trim().isNotEmpty &&
                      _code.text.trim().isNotEmpty;
                  return FilledButton(
                    onPressed: valid ? _submit : null,
                    child: const Text('连接'),
                  );
                },
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _ServerTile extends StatelessWidget {
  const _ServerTile({
    required this.server,
    required this.active,
    required this.onTap,
  });

  final PairedServer server;
  final bool active;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return InkWell(
      onTap: onTap,
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 15, vertical: 12),
        child: Row(
          children: [
            Icon(
              Icons.computer_outlined,
              size: 18,
              color: active ? context.deniaText : context.deniaTertiary,
            ),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    server.label,
                    style: const TextStyle(
                      fontSize: 14,
                      fontWeight: FontWeight.w500,
                    ),
                  ),
                  const SizedBox(height: 2),
                  Text(
                    server.fingerprint ?? server.activeUrl ?? server.shortId,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: monoStyle(
                      context,
                      size: 11,
                      color: context.deniaTertiary,
                    ),
                  ),
                ],
              ),
            ),
            if (active)
              Icon(Icons.check_rounded, size: 17, color: context.deniaText)
            else
              Icon(
                Icons.chevron_right_rounded,
                size: 18,
                color: context.deniaFaint,
              ),
          ],
        ),
      ),
    );
  }
}

class _ErrorBanner extends StatelessWidget {
  const _ErrorBanner({required this.text});

  final String text;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
      decoration: BoxDecoration(
        color: context.deniaDanger.withValues(alpha: 0.10),
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: context.deniaDanger.withValues(alpha: 0.32)),
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Icon(
            Icons.error_outline_rounded,
            size: 16,
            color: context.deniaDanger,
          ),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              text,
              style: TextStyle(
                fontSize: 12.5,
                height: 1.5,
                color: context.deniaDanger,
              ),
            ),
          ),
        ],
      ),
    );
  }
}
