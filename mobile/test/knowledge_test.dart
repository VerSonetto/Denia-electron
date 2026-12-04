import 'package:denia_mobile/models/knowledge.dart';
import 'package:denia_mobile/models/workspace.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('markdown import batches stay under the relay request cap', () {
    final files = List.generate(
      4,
      (index) => KnowledgeMarkdownFile(name: 'doc$index.md', text: '正文' * 1400),
    );
    final batches = planKnowledgeImportBatches(files, maxRequestBytes: 12_500);
    expect(batches.length, greaterThan(1));
    expect(
      batches.expand((batch) => batch.files).map((file) => file.name).toList(),
      files.map((file) => file.name).toList(),
    );
    for (final batch in batches) {
      expect(batch.bytes, lessThanOrEqualTo(12_500));
    }
  });

  test(
    'markdown import rejects bad names, empty files and oversized files',
    () {
      expect(
        () => planKnowledgeImportBatches([
          const KnowledgeMarkdownFile(name: 'notes.txt', text: 'x'),
        ]),
        throwsA(isA<FormatException>()),
      );
      expect(
        () => planKnowledgeImportBatches([
          const KnowledgeMarkdownFile(name: 'empty.md', text: ''),
        ]),
        throwsA(isA<FormatException>()),
      );
      expect(
        () => planKnowledgeImportBatches([
          KnowledgeMarkdownFile(
            name: 'huge.md',
            text: 'x' * (kKnowledgeFileBytes + 1),
          ),
        ]),
        throwsA(isA<FormatException>()),
      );
    },
  );

  test('knowledge base JSON keeps source progress and scope', () {
    final base = KnowledgeBase.fromJson({
      'id': 'kb1',
      'name': 'Docs',
      'createdAt': 10,
      'updatedAt': 20,
      'documentCount': 3,
      'chunkCount': 9,
      'sources': [
        {
          'id': 'src1',
          'kind': 'web',
          'title': 'Docs site',
          'location': 'https://example.com/docs',
          'scope': 'section',
          'status': 'importing',
          'addedAt': 10,
          'updatedAt': 15,
          'pagesDiscovered': 8,
          'pagesIndexed': 4,
          'documents': 4,
          'chunks': 9,
        },
      ],
    });
    expect(base.sources.single.isWeb, isTrue);
    expect(base.sources.single.scope, KnowledgeScope.section);
    expect(base.sources.single.progress, 0.5);
    expect(base.importing, isTrue);
  });

  test('knowledge document preview and read page parse', () {
    final preview = KnowledgeDocumentPreview.fromJson({
      'document': {
        'id': 'doc1',
        'sourceId': 'src1',
        'title': 'Getting started',
        'charCount': 120,
        'updatedAt': 10,
        'sections': [
          {
            'id': 'sec1',
            'title': 'Install',
            'path': 'Install',
            'anchor': 'install',
            'level': 2,
          },
        ],
      },
      'source': 'docs/intro.md',
      'preview': {'text': 'Hello', 'truncated': true, 'totalChars': 120},
    });
    expect(preview.document.sections.single.title, 'Install');
    expect(preview.truncated, isTrue);
    expect(preview.text, 'Hello');

    final page = KnowledgeReadPage.fromJson({
      'title': 'Getting started',
      'heading': 'Install',
      'source': 'docs/intro.md',
      'text': 'Full section',
      'cursor': 0,
      'nextCursor': null,
      'totalChars': 12,
      'done': true,
    });
    expect(page.heading, 'Install');
    expect(page.done, isTrue);
  });

  test('directory listings join host child names into absolute paths', () {
    final windows = DirectoryListing.fromJson({
      'path': r'D:\work',
      'parent': r'D:\',
      'dirs': ['app', 'docs'],
    });
    expect(windows.entries.first.path, r'D:\work\app');

    final root = DirectoryListing.fromJson({
      'path': '',
      'parent': null,
      'dirs': [r'C:\', r'D:\'],
    });
    expect(root.isRoot, isTrue);
    expect(root.entries.first.path, r'C:\');

    final posix = DirectoryListing.fromJson({
      'path': '/home/user',
      'parent': '/home',
      'dirs': ['project'],
    });
    expect(posix.entries.single.path, '/home/user/project');
  });

  test('project listing keeps the managed root', () {
    final listing = ProjectListing.fromJson({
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
    expect(listing.managedRoot, r'D:\Denia\projects');
    expect(listing.projects.single.title, '网站');
  });
}
