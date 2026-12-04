import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:denia_mobile/core/errors.dart';
import 'package:denia_mobile/data/api_client.dart';
import 'package:denia_mobile/models/knowledge.dart';
import 'package:denia_mobile/models/session.dart';
import 'package:flutter_test/flutter_test.dart';

typedef Handler = Future<void> Function(HttpRequest request);

Future<HttpServer> _serve(Handler handler) async {
  final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
  server.listen((request) {
    unawaited(() async {
      try {
        await handler(request);
      } catch (error) {
        request.response.statusCode = 500;
        request.response.headers.contentType = ContentType.json;
        request.response.write(
          jsonEncode({
            'error': {'code': 'test/failure', 'message': '$error'},
          }),
        );
        await request.response.close();
      }
    }());
  });
  return server;
}

String _base(HttpServer server) => 'http://127.0.0.1:${server.port}';

Future<void> _json(HttpRequest request, int status, Object body) async {
  request.response.statusCode = status;
  request.response.headers.contentType = ContentType.json;
  request.response.write(jsonEncode(body));
  await request.response.close();
}

void main() {
  test('workspace, knowledge and optimizer requests round-trip', () async {
    Map<String, dynamic>? promptBody;
    Map<String, dynamic>? optimizeBody;
    Map<String, dynamic>? projectBody;
    Map<String, dynamic>? mkdirBody;
    Map<String, dynamic>? markdownBody;

    final server = await _serve((request) async {
      final path = request.uri.path;
      final method = request.method;
      if (path == '/api/projects' && method == 'GET') {
        await _json(request, 200, {
          'managedRoot': r'D:\Denia\projects',
          'projects': [
            {
              'id': 'p1',
              'title': '网站',
              'dirs': [r'D:\work\site'],
              'sessionIds': ['s1'],
            },
          ],
        });
        return;
      }
      if (path == '/api/projects' && method == 'POST') {
        projectBody = jsonDecode(
          await utf8.decodeStream(request),
        ) as Map<String, dynamic>;
        await _json(request, 201, {
          'project': {
            'id': 'p2',
            'title': projectBody?['title'] ?? '新项目',
            'dirs': [r'D:\work\new'],
            'sessionIds': <String>[],
          },
        });
        return;
      }
      if (path == '/api/fs/dirs') {
        final target = request.uri.queryParameters['path'] ?? '';
        await _json(request, 200, {
          'path': target,
          'parent': target.isEmpty ? null : r'D:\',
          'dirs': ['app', 'docs'],
        });
        return;
      }
      if (path == '/api/fs/mkdir' && method == 'POST') {
        mkdirBody = jsonDecode(
          await utf8.decodeStream(request),
        ) as Map<String, dynamic>;
        await _json(request, 200, {
          'path': '${mkdirBody?['path']}\\${mkdirBody?['name']}',
        });
        return;
      }
      if (path == '/api/knowledge' && method == 'GET') {
        await _json(request, 200, {
          'bases': [
            {
              'id': 'kb1',
              'name': 'Docs',
              'createdAt': 10,
              'updatedAt': 20,
              'documentCount': 1,
              'chunkCount': 3,
              'sources': <Object>[],
            },
          ],
        });
        return;
      }
      if (path == '/api/knowledge' && method == 'POST') {
        await _json(request, 201, {
          'base': {
            'id': 'kb2',
            'name': 'New',
            'createdAt': 10,
            'updatedAt': 10,
            'documentCount': 0,
            'chunkCount': 0,
            'sources': <Object>[],
          },
        });
        return;
      }
      if (path == '/api/knowledge/kb1/markdown' && method == 'POST') {
        markdownBody = jsonDecode(
          await utf8.decodeStream(request),
        ) as Map<String, dynamic>;
        await _json(request, 202, {
          'sources': [
            {
              'id': 'src1',
              'kind': 'markdown',
              'title': 'intro.md',
              'location': 'intro.md',
              'status': 'importing',
              'addedAt': 10,
              'updatedAt': 10,
              'pagesDiscovered': 0,
              'pagesIndexed': 0,
              'documents': 0,
              'chunks': 0,
            },
          ],
        });
        return;
      }
      if (path == '/api/knowledge/kb1/documents' && method == 'GET') {
        await _json(request, 200, {
          'documents': [
            {
              'id': 'doc1',
              'sourceId': 'src1',
              'title': 'Intro',
              'path': 'intro.md',
              'charCount': 40,
              'sections': 2,
              'updatedAt': 10,
            },
          ],
        });
        return;
      }
      if (path == '/api/knowledge/kb1/documents/doc1' && method == 'GET') {
        await _json(request, 200, {
          'document': {
            'id': 'doc1',
            'sourceId': 'src1',
            'title': 'Intro',
            'charCount': 40,
            'updatedAt': 10,
            'sections': [
              {
                'id': 'sec1',
                'title': 'Start',
                'path': 'Start',
                'anchor': '',
                'level': 2,
              },
            ],
          },
          'source': 'intro.md',
          'preview': {
            'text': 'Hello knowledge',
            'truncated': false,
            'totalChars': 15,
          },
        });
        return;
      }
      if (path == '/api/knowledge/kb1/documents/doc1/read') {
        await _json(request, 200, {
          'title': 'Intro',
          'heading': 'Start',
          'source': 'intro.md',
          'text': 'Full section',
          'cursor': 0,
          'nextCursor': null,
          'totalChars': 12,
          'done': true,
        });
        return;
      }
      if (path == '/api/llm/prompt-optimize' && method == 'POST') {
        optimizeBody = jsonDecode(
          await utf8.decodeStream(request),
        ) as Map<String, dynamic>;
        await _json(request, 200, {'prompt': '优化后的提示词'});
        return;
      }
      if (path == '/api/sessions/s1/prompt' && method == 'POST') {
        promptBody = jsonDecode(
          await utf8.decodeStream(request),
        ) as Map<String, dynamic>;
        await _json(request, 202, {'accepted': true});
        return;
      }
      await _json(request, 404, {
        'error': {'code': 'test/not-found', 'message': path},
      });
    });
    addTearDown(() => server.close(force: true));
    final api = DeniaApi(baseUrl: _base(server), token: 'good');
    addTearDown(api.dispose);

    final listing = await api.projectListing();
    expect(listing.managedRoot, r'D:\Denia\projects');
    expect(listing.projects.single.title, '网站');

    final created = await api.createProject(
      title: '新工作区',
      dirs: [r'D:\work\new'],
    );
    expect(created.id, 'p2');
    expect(projectBody?['title'], '新工作区');
    expect(projectBody?['dirs'], [r'D:\work\new']);

    final dirs = await api.listDirectories(path: r'D:\work');
    expect(dirs.entries.map((entry) => entry.path), [
      r'D:\work\app',
      r'D:\work\docs',
    ]);
    final made = await api.createDirectory(parent: r'D:\work', name: '新目录');
    expect(made, r'D:\work\新目录');
    expect(mkdirBody?['name'], '新目录');

    final bases = await api.listKnowledgeBases();
    expect(bases.single.name, 'Docs');
    final base = await api.createKnowledgeBase('New');
    expect(base.id, 'kb2');
    final sources = await api.importKnowledgeMarkdown('kb1', [
      const KnowledgeMarkdownFile(name: 'intro.md', text: '# Intro'),
    ]);
    expect(sources.single.status, KnowledgeSourceStatus.importing);
    expect((markdownBody?['files'] as List).single['name'], 'intro.md');

    final documents = await api.listKnowledgeDocuments('kb1');
    expect(documents.single.title, 'Intro');
    final preview = await api.getKnowledgeDocument('kb1', 'doc1');
    expect(preview.text, 'Hello knowledge');
    expect(preview.document.sections.single.title, 'Start');
    final page = await api.readKnowledgeSection(
      'kb1',
      'doc1',
      sectionId: 'sec1',
    );
    expect(page.text, 'Full section');

    await api.sendPrompt('s1', 'hello', knowledgeBaseIds: const ['kb1', 'kb2']);
    expect(promptBody?['knowledgeBaseIds'], ['kb1', 'kb2']);

    final optimization = await api
        .optimizePrompt(
          prompt: '帮我整理',
          sessionId: 's1',
          selection: const ModelChoice(
            provider: 'openai',
            model: 'gpt-5',
            reasoningEffort: 'high',
          ),
        )
        .result;
    expect(optimization, '优化后的提示词');
    expect(optimizeBody?['prompt'], '帮我整理');
    expect(optimizeBody?['sessionId'], 's1');
    expect(optimizeBody?['provider'], 'openai');
    expect(optimizeBody?['reasoningEffort'], 'high');
  });

  test('prompt optimization can be cancelled before the response', () async {
    final server = await _serve((request) async {
      if (request.uri.path == '/api/llm/prompt-optimize') {
        await Future<void>.delayed(const Duration(seconds: 2));
        await _json(request, 200, {'prompt': 'late'});
        return;
      }
      await _json(request, 404, {
        'error': {'code': 'test/not-found', 'message': 'not found'},
      });
    });
    addTearDown(() => server.close(force: true));
    final api = DeniaApi(baseUrl: _base(server), token: 'good');
    addTearDown(api.dispose);

    final optimization = api.optimizePrompt(
      prompt: '慢一点',
      selection: const ModelChoice(provider: 'openai', model: 'gpt-5'),
    );
    optimization.cancel();
    await expectLater(optimization.result, throwsA(isA<TransportException>()));
  });
}
