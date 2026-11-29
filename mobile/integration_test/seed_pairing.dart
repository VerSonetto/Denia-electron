// One-off device-side pairing seed.
//
// The emulator cannot be driven through the pairing dialog reliably (the soft
// keyboard reflows the sheet and the smart-selection overlay keeps stealing
// focus), and the secure-storage key lives in the Android Keystore so it cannot
// be written from the host. Running this on the device is the only path that
// goes through the app's own storage: it writes the same record the pairing
// screen would, via the production repository.
//
// Usage (token and address are passed in, never committed):
//   flutter test integration_test/seed_pairing.dart -d emulator-5554 \
//     --dart-define=SEED_TOKEN=... --dart-define=SEED_URL=http://127.0.0.1:43656 \
//     --dart-define=SEED_SERVER_ID=... --dart-define=SEED_CLIENT_ID=...
import 'package:denia_mobile/data/key_value_store.dart';
import 'package:denia_mobile/data/server_repository.dart';
import 'package:denia_mobile/models/pairing.dart';
import 'package:denia_mobile/models/server.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';

const _token = String.fromEnvironment('SEED_TOKEN');
const _url = String.fromEnvironment('SEED_URL');
const _serverId = String.fromEnvironment('SEED_SERVER_ID');
const _clientId = String.fromEnvironment('SEED_CLIENT_ID');
const _label = String.fromEnvironment(
  'SEED_LABEL',
  defaultValue: 'DESKTOP-6KKB3QM',
);

void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('seed a paired server into secure storage', (tester) async {
    expect(_token, isNotEmpty, reason: 'SEED_TOKEN is required');
    expect(_url, isNotEmpty, reason: 'SEED_URL is required');
    expect(_serverId, isNotEmpty, reason: 'SEED_SERVER_ID is required');
    expect(_clientId, isNotEmpty, reason: 'SEED_CLIENT_ID is required');

    final repository = ServerRepository(SecureKeyValueStore());
    final existing = await repository.load();

    final candidate = PairingCandidate(
      type: 'lan',
      url: Uri.parse(_url),
      priority: 20,
    );
    final server = PairedServer(
      serverId: _serverId,
      label: _label,
      candidates: [candidate],
      token: _token,
      clientId: _clientId,
      pairedAt: DateTime.now().millisecondsSinceEpoch,
      activeUrl: _url,
    );

    // Keep any other host records the device already had.
    final others = existing.servers
        .where((entry) => entry.serverId != _serverId)
        .toList(growable: false);
    await repository.save([server, ...others], _serverId);

    // Read back through a fresh repository: this is exactly what boot does.
    final restored = await ServerRepository(SecureKeyValueStore()).load();
    expect(restored.activeServerId, _serverId);
    final active = restored.servers.firstWhere((s) => s.serverId == _serverId);
    expect(active.token, _token);
    expect(active.candidates.single.url.toString(), _url);
    debugPrint('SEED OK: ${restored.servers.length} host(s), active=$_serverId');
  });
}
