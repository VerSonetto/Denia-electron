import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import '../state/app_controller.dart';
import '../theme.dart';
import 'pairing_screen.dart';
import 'widgets/denia_logo.dart';
import 'widgets/input_surface.dart';

class SplashScreen extends StatelessWidget {
  const SplashScreen({super.key, this.message});

  final String? message;

  @override
  Widget build(BuildContext context) {
    return AnnotatedRegion<SystemUiOverlayStyle>(
      value: context.deniaSystemUi,
      child: Scaffold(
        backgroundColor: Colors.transparent,
        body: DeniaBackdrop(
          heroGlow: true,
          child: Center(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                const DeniaInkMark(size: 52),
                if (message != null) ...[
                  const SizedBox(height: 20),
                  Text(
                    message!,
                    style: TextStyle(
                      fontSize: 13,
                      color: context.deniaTertiary,
                    ),
                  ),
                ],
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class OfflineScreen extends StatefulWidget {
  const OfflineScreen({super.key, required this.app});

  final AppController app;

  @override
  State<OfflineScreen> createState() => _OfflineScreenState();
}

class _OfflineScreenState extends State<OfflineScreen> {
  bool _retrying = false;

  Future<void> _retry() async {
    if (_retrying) return;
    setState(() => _retrying = true);
    await widget.app.retryConnection();
    if (mounted) setState(() => _retrying = false);
  }

  @override
  Widget build(BuildContext context) {
    final server = widget.app.activeServer;
    final candidates = server?.tryOrder ?? const [];
    return AnnotatedRegion<SystemUiOverlayStyle>(
      value: context.deniaSystemUi,
      child: Scaffold(
        backgroundColor: Colors.transparent,
        body: DeniaBackdrop(
          heroGlow: true,
          child: SafeArea(
            child: Center(
              child: SingleChildScrollView(
                padding: const EdgeInsets.symmetric(
                  horizontal: 22,
                  vertical: 32,
                ),
                child: ConstrainedBox(
                  constraints: const BoxConstraints(maxWidth: 420),
                  child: InputSurface(
                    radius: 24,
                    padding: const EdgeInsets.fromLTRB(24, 28, 24, 20),
                    child: Column(
                      mainAxisSize: MainAxisSize.min,
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        Center(
                          child: Opacity(
                            opacity: 0.9,
                            child: const DeniaLogo(size: 40),
                          ),
                        ),
                        const SizedBox(height: 16),
                        Text(
                          '连接不到${server == null ? '桌面端' : '「${server.label}」'}',
                          textAlign: TextAlign.center,
                          style: const TextStyle(
                            fontSize: 18,
                            fontWeight: FontWeight.w600,
                            letterSpacing: -0.3,
                          ),
                        ),
                        const SizedBox(height: 8),
                        Text(
                          widget.app.lastError ??
                              '请确认电脑开机、Denia 正在运行，并且已开启远程访问。',
                          textAlign: TextAlign.center,
                          style: TextStyle(
                            fontSize: 13,
                            height: 1.6,
                            color: context.deniaMuted,
                          ),
                        ),
                        if (candidates.isNotEmpty) ...[
                          const SizedBox(height: 18),
                          Container(
                            decoration: BoxDecoration(
                              color: context.deniaLayer2,
                              borderRadius: BorderRadius.circular(14),
                              border: Border.all(
                                color: context.deniaBorderSubtle,
                              ),
                            ),
                            child: Column(
                              children: [
                                for (
                                  var index = 0;
                                  index < candidates.length;
                                  index += 1
                                ) ...[
                                  if (index > 0)
                                    Divider(
                                      height: 1,
                                      color: context.deniaBorderSubtle,
                                    ),
                                  Padding(
                                    padding: const EdgeInsets.symmetric(
                                      horizontal: 12,
                                      vertical: 9.5,
                                    ),
                                    child: Row(
                                      children: [
                                        Icon(
                                          candidates[index].isRelay
                                              ? Icons.vpn_lock_outlined
                                              : candidates[index].isTunnel
                                              ? Icons.cloud_outlined
                                              : Icons.lan_outlined,
                                          size: 15,
                                          color: context.deniaTertiary,
                                        ),
                                        const SizedBox(width: 8),
                                        Expanded(
                                          child: Text(
                                            candidates[index].url.toString(),
                                            style: monoStyle(
                                              context,
                                              size: 11.5,
                                              color: context.deniaMuted,
                                            ),
                                            maxLines: 1,
                                            overflow: TextOverflow.ellipsis,
                                          ),
                                        ),
                                        const SizedBox(width: 8),
                                        Container(
                                          padding: const EdgeInsets.symmetric(
                                            horizontal: 7,
                                            vertical: 2,
                                          ),
                                          decoration: BoxDecoration(
                                            color: context.deniaHoverFill,
                                            borderRadius: BorderRadius.circular(
                                              999,
                                            ),
                                          ),
                                          child: Text(
                                            candidates[index].displayKind,
                                            style: TextStyle(
                                              fontSize: 10.5,
                                              color: context.deniaTertiary,
                                            ),
                                          ),
                                        ),
                                      ],
                                    ),
                                  ),
                                ],
                              ],
                            ),
                          ),
                        ],
                        const SizedBox(height: 20),
                        FilledButton(
                          onPressed: _retrying ? null : _retry,
                          child: _retrying
                              ? SizedBox(
                                  width: 17,
                                  height: 17,
                                  child: CircularProgressIndicator(
                                    strokeWidth: 2,
                                    color: context.scheme.onPrimary,
                                  ),
                                )
                              : const Text('重试连接'),
                        ),
                        const SizedBox(height: 8),
                        OutlinedButton(
                          onPressed: () => _showServerSheet(context),
                          child: const Text('切换或重新配对'),
                        ),
                        if (server != null) ...[
                          const SizedBox(height: 4),
                          TextButton(
                            onPressed: () =>
                                _confirmUnpair(context, server.serverId),
                            child: Text(
                              '解除当前配对',
                              style: TextStyle(
                                fontSize: 12.5,
                                color: context.deniaTertiary,
                              ),
                            ),
                          ),
                        ],
                      ],
                    ),
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }

  Future<void> _showServerSheet(BuildContext context) async {
    final action = await showModalBottomSheet<String>(
      context: context,
      showDragHandle: true,
      builder: (sheet) => SafeArea(
        child: Padding(
          padding: const EdgeInsets.fromLTRB(16, 0, 16, 16),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              const Padding(
                padding: EdgeInsets.fromLTRB(6, 2, 6, 12),
                child: Text(
                  '已配对的电脑',
                  style: TextStyle(fontSize: 16, fontWeight: FontWeight.w600),
                ),
              ),
              for (final server in widget.app.servers)
                Padding(
                  padding: const EdgeInsets.only(bottom: 6),
                  child: Material(
                    color: widget.app.activeServer?.serverId == server.serverId
                        ? context.deniaActiveFill
                        : context.deniaHoverFill,
                    borderRadius: BorderRadius.circular(14),
                    clipBehavior: Clip.antiAlias,
                    child: InkWell(
                      onTap: () =>
                          Navigator.pop(sheet, 'switch:${server.serverId}'),
                      child: Padding(
                        padding: const EdgeInsets.symmetric(
                          horizontal: 14,
                          vertical: 12,
                        ),
                        child: Row(
                          children: [
                            Icon(
                              Icons.computer_outlined,
                              size: 18,
                              color: context.deniaMuted,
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
                                    server.fingerprint ?? server.shortId,
                                    style: monoStyle(
                                      context,
                                      size: 11,
                                      color: context.deniaTertiary,
                                    ),
                                  ),
                                ],
                              ),
                            ),
                            if (widget.app.activeServer?.serverId ==
                                server.serverId)
                              Icon(
                                Icons.check_rounded,
                                size: 17,
                                color: context.deniaText,
                              ),
                          ],
                        ),
                      ),
                    ),
                  ),
                ),
              const SizedBox(height: 6),
              OutlinedButton.icon(
                onPressed: () => Navigator.pop(sheet, 'pair'),
                icon: const Icon(Icons.qr_code_scanner_rounded, size: 17),
                label: const Text('重新配对 / 添加电脑'),
              ),
            ],
          ),
        ),
      ),
    );
    if (!context.mounted || action == null) return;
    if (action == 'pair') {
      if (context.mounted) {
        Navigator.of(context).push(
          MaterialPageRoute<void>(
            builder: (_) => PairingScreen(app: widget.app, embedded: true),
          ),
        );
      }
    } else if (action.startsWith('switch:')) {
      await widget.app.switchServer(action.substring('switch:'.length));
    }
  }

  Future<void> _confirmUnpair(BuildContext context, String serverId) async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialog) => AlertDialog(
        title: const Text('解除配对'),
        content: const Text('这台手机上的设备令牌会被删除，桌面端也会撤销对应设备。'),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(dialog, false),
            child: const Text('取消'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(dialog, true),
            style: FilledButton.styleFrom(
              backgroundColor: context.deniaDanger,
              foregroundColor: context.isDark ? Colors.black : Colors.white,
            ),
            child: const Text('解除'),
          ),
        ],
      ),
    );
    if (confirmed == true) await widget.app.unpair(serverId);
  }
}
