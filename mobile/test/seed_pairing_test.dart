// Guards the stored payload shape that pairing writes and startup reads.
//
// The phone's "pairing" state lives entirely in secure storage as one JSON blob;
// if the field names in `PairedServer.toJson` and the reader drift apart, a
// device silently boots back to the pairing screen. This test pins the round
// trip through the production repository instead of a re-declared schema.
import 'dart:convert';

import 'package:denia_mobile/data/key_value_store.dart';
import 'package:denia_mobile/data/server_repository.dart';
import 'package:denia_mobile/models/pairing.dart';
import 'package:denia_mobile/models/server.dart';
import 'package:flutter_test/flutter_test.dart';

PairedServer _server() => PairedServer(
  serverId: 'abc123def456',
  label: 'DESKTOP-TEST',
  fingerprint: 'AAAA-BBBB',
  candidates: [
    PairingCandidate(
      type: 'lan',
      url: Uri.parse('http://127.0.0.1:43656'),
      priority: 20,
    ),
    PairingCandidate(
      type: 'tunnel',
      url: Uri.parse('https://example.trycloudflare.com'),
      priority: 30,
    ),
  ],
  token: 'test-token-not-real',
  clientId: 'client-id',
  pairedAt: 1,
  activeUrl: 'http://127.0.0.1:43656',
);

void main() {
  group('stored pairing record', () {
    test('survives a write/read round trip through the repository', () async {
      final store = MemoryKeyValueStore();
      final server = _server();
      await ServerRepository(store).save([server], server.serverId);

      final snapshot = await ServerRepository(store).load();
      expect(snapshot.activeServerId, 'abc123def456');
      expect(snapshot.servers, hasLength(1));
      final restored = snapshot.servers.single;
      expect(restored.token, 'token-value');
      expect(restored.clientId, 'client-id');
      expect(restored.label, 'DESKTOP-TEST');
      expect(restored.activeUrl, 'http://127.0.0.1:43656');
      expect(restored.candidates.map((c) => c.url.toString()), [
        'http://127.0.0.1:43656',
        'https://example.trycloudflare.com',
      ]);
      // The startup path needs a non-empty identity too.
      expect(snapshot.installId.trim(), isNotEmpty);
    });

    test('the raw key and JSON shape are what boot expects', () async {
      // Pins the literal storage key: an external seeder or a migration must be
      // able to find the record without importing Dart constants.
      expect(ServerRepository.serversKey, 'denia.mobile.servers.v1');

      final store = MemoryKeyValueStore();
      final server = _server();
      await ServerRepository(store).save([server], server.serverId);

      final raw = store.values[ServerRepository.serversKey];
      expect(raw, isNotNull);
      final decoded = jsonDecode(raw!) as Map<String, dynamic>;
      expect(decoded['version'], 1);
      expect(decoded['activeServerId'], 'abc123def456');
      final entries = decoded['servers'] as List<dynamic>;
      final entry = entries.single as Map<String, dynamic>;
      for (final key in ['serverId', 'label', 'candidates', 'token', 'clientId']) {
        expect(entry.containsKey(key), isTrue, reason: 'missing $key');
      }
    });

    test('a corrupt record falls back to unpaired instead of throwing', () async {
      final store = MemoryKeyValueStore({
        ServerRepository.serversKey: '{not json',
      });
      final snapshot = await ServerRepository(store).load();
      expect(snapshot.servers, isEmpty);
      expect(snapshot.activeServerId, isNull);
      expect(snapshot.installId.trim(), isNotEmpty);
    });

    test('an active id that is not in the list is repaired, not trusted', () async {
      final store = MemoryKeyValueStore();
      final server = _server();
      await ServerRepository(store).save([server], 'some-other-host');

      final snapshot = await ServerRepository(store).load();
      expect(snapshot.activeServerId, 'abc123def456');
    });
  });
}
