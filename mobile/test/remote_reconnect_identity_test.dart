import 'dart:convert';
import 'dart:io';

import 'package:denia_mobile/data/key_value_store.dart';
import 'package:denia_mobile/data/server_repository.dart';
import 'package:denia_mobile/models/pairing.dart';
import 'package:denia_mobile/models/server.dart';
import 'package:denia_mobile/state/app_controller.dart';
import 'package:flutter_test/flutter_test.dart';

class _RealHttp extends HttpOverrides {}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test(
    'reconnect never sends the device token to a mismatched direct host',
    () async {
      final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
      addTearDown(() => server.close(force: true));
      final headers = <String?>[];
      server.listen((request) async {
        headers.add(request.headers.value(HttpHeaders.authorizationHeader));
        request.response.headers.contentType = ContentType.json;
        request.response.write(jsonEncode({'serverId': 'other-desktop'}));
        await request.response.close();
      });
      final record = PairedServer(
        serverId: 'original-desktop',
        label: 'Original',
        candidates: [
          PairingCandidate(
            type: 'lan',
            url: Uri.parse('http://127.0.0.1:${server.port}'),
            priority: 20,
          ),
        ],
        token: 'test-device-token',
        clientId: 'phone',
        pairedAt: 1,
      );
      final repository = ServerRepository(MemoryKeyValueStore());
      await repository.save([record], record.serverId);
      final app = AppController(repository: repository);
      addTearDown(app.dispose);
      await HttpOverrides.runWithHttpOverrides(app.init, _RealHttp());
      expect(app.phase, AppPhase.offline);
      expect(headers, [null]);
    },
  );
}
