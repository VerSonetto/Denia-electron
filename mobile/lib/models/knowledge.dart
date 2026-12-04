import 'dart:convert';

import '../core/json.dart';

/// One imported Markdown file, exactly as the host expects it.
class KnowledgeMarkdownFile {
  const KnowledgeMarkdownFile({required this.name, required this.text});

  final String name;
  final String text;

  int get bytes => utf8.encode(text).length;

  JsonMap toJson() => {'name': name, 'text': text};
}

/// A group of files that fits in one relay request.
class KnowledgeImportBatch {
  const KnowledgeImportBatch({required this.files, required this.bytes});

  final List<KnowledgeMarkdownFile> files;

  /// UTF-8 length of the JSON request body.
  final int bytes;
}

/// Mirrors the host's decimal limits, not MiB constants.
const int kKnowledgeFileBytes = 2 * 1000 * 1000;
const int kKnowledgeTotalBytes = 20 * 1000 * 1000;
const int kKnowledgeBatchBytes = 3_800_000;
const int kKnowledgeMaxFiles = 100;

final RegExp _markdownName = RegExp(
  r'\.(md|markdown|mdx)$',
  caseSensitive: false,
);

/// Split Markdown files into requests that stay under the encrypted relay's
/// 4 MiB body cap. Validation mirrors the host so a user gets the real reason
/// before a long upload starts.
List<KnowledgeImportBatch> planKnowledgeImportBatches(
  List<KnowledgeMarkdownFile> files, {
  int maxRequestBytes = kKnowledgeBatchBytes,
}) {
  if (files.isEmpty) throw const FormatException('请选择至少一个 Markdown 文件');
  if (files.length > kKnowledgeMaxFiles) {
    throw const FormatException('一次最多导入 100 个 Markdown 文件');
  }
  var total = 0;
  for (final file in files) {
    final name = file.name.trim();
    if (name.isEmpty || !_markdownName.hasMatch(name)) {
      throw FormatException(
        '只支持 .md / .markdown / .mdx 文件：${name.isEmpty ? '(未命名)' : name}',
      );
    }
    if (file.bytes == 0) throw FormatException('文件为空：$name');
    if (file.bytes > kKnowledgeFileBytes) {
      throw FormatException('文件超过 2 MB：$name');
    }
    total += file.bytes;
    if (total > kKnowledgeTotalBytes) {
      throw const FormatException('本次导入合计超过 20 MB');
    }
  }

  final batches = <KnowledgeImportBatch>[];
  var current = <KnowledgeMarkdownFile>[];
  var currentBytes = 0;
  int encodedBytes(List<KnowledgeMarkdownFile> entries) => utf8
      .encode(
        jsonEncode({'files': entries.map((file) => file.toJson()).toList()}),
      )
      .length;

  for (final file in files) {
    final candidate = [...current, file];
    final bytes = encodedBytes(candidate);
    if (bytes <= maxRequestBytes) {
      current = candidate;
      currentBytes = bytes;
      continue;
    }
    if (current.isNotEmpty) {
      batches.add(KnowledgeImportBatch(files: current, bytes: currentBytes));
      current = [file];
      currentBytes = encodedBytes(current);
      if (currentBytes > maxRequestBytes) {
        throw FormatException('单个文件内容过长，无法通过远程连接导入：${file.name}');
      }
      continue;
    }
    throw FormatException('单个文件内容过长，无法通过远程连接导入：${file.name}');
  }
  if (current.isNotEmpty) {
    batches.add(KnowledgeImportBatch(files: current, bytes: currentBytes));
  }
  return batches;
}

enum KnowledgeScope {
  auto('auto', '自动识别'),
  page('page', '仅当前页'),
  section('section', '当前章节');

  const KnowledgeScope(this.wire, this.label);

  final String wire;
  final String label;

  static KnowledgeScope parse(String? raw) {
    for (final value in KnowledgeScope.values) {
      if (value.wire == raw) return value;
    }
    return KnowledgeScope.auto;
  }
}

enum KnowledgeSourceStatus {
  importing('importing', '导入中'),
  ready('ready', '已完成'),
  partial('partial', '部分完成'),
  error('error', '失败');

  const KnowledgeSourceStatus(this.wire, this.label);

  final String wire;
  final String label;

  static KnowledgeSourceStatus parse(String? raw) {
    for (final value in KnowledgeSourceStatus.values) {
      if (value.wire == raw) return value;
    }
    return KnowledgeSourceStatus.error;
  }
}

class KnowledgeSource {
  const KnowledgeSource({
    required this.id,
    required this.kind,
    required this.title,
    required this.location,
    required this.status,
    required this.addedAt,
    required this.updatedAt,
    required this.pagesDiscovered,
    required this.pagesIndexed,
    required this.documents,
    required this.chunks,
    this.scope,
    this.error,
  });

  final String id;
  final String kind;
  final String title;
  final String location;
  final KnowledgeScope? scope;
  final KnowledgeSourceStatus status;
  final String? error;
  final int addedAt;
  final int updatedAt;
  final int pagesDiscovered;
  final int pagesIndexed;
  final int documents;
  final int chunks;

  bool get isWeb => kind == 'web';
  bool get importing => status == KnowledgeSourceStatus.importing;
  bool get canRetry =>
      status == KnowledgeSourceStatus.error ||
      status == KnowledgeSourceStatus.partial;

  double get progress {
    if (pagesDiscovered <= 0) {
      return status == KnowledgeSourceStatus.importing ? 0.16 : 1;
    }
    return (pagesIndexed / pagesDiscovered).clamp(0.0, 1.0);
  }

  static KnowledgeSource fromJson(JsonMap map) {
    return KnowledgeSource(
      id: asString(map['id']),
      kind: asString(map['kind'], 'markdown'),
      title: asString(map['title'], '未命名来源'),
      location: asString(map['location']),
      scope: map['scope'] == null
          ? null
          : KnowledgeScope.parse(asString(map['scope'])),
      status: KnowledgeSourceStatus.parse(asStringOrNull(map['status'])),
      error: asStringOrNull(map['error']),
      addedAt: asInt(map['addedAt']),
      updatedAt: asInt(map['updatedAt']),
      pagesDiscovered: asInt(map['pagesDiscovered']),
      pagesIndexed: asInt(map['pagesIndexed']),
      documents: asInt(map['documents']),
      chunks: asInt(map['chunks']),
    );
  }
}

class KnowledgeBase {
  const KnowledgeBase({
    required this.id,
    required this.name,
    required this.createdAt,
    required this.updatedAt,
    required this.sources,
    required this.documentCount,
    required this.chunkCount,
  });

  final String id;
  final String name;
  final int createdAt;
  final int updatedAt;
  final List<KnowledgeSource> sources;
  final int documentCount;
  final int chunkCount;

  bool get importing => sources.any((source) => source.importing);

  static KnowledgeBase fromJson(JsonMap map) {
    return KnowledgeBase(
      id: asString(map['id']),
      name: asString(map['name'], '未命名知识库'),
      createdAt: asInt(map['createdAt']),
      updatedAt: asInt(map['updatedAt']),
      sources: asMapList(map['sources'])
          .map(KnowledgeSource.fromJson)
          .toList(growable: false),
      documentCount: asInt(map['documentCount']),
      chunkCount: asInt(map['chunkCount']),
    );
  }
}

class KnowledgeSectionSummary {
  const KnowledgeSectionSummary({
    required this.id,
    required this.title,
    required this.path,
    required this.anchor,
    required this.level,
  });

  final String id;
  final String title;
  final String path;
  final String anchor;
  final int level;

  static KnowledgeSectionSummary fromJson(JsonMap map) {
    return KnowledgeSectionSummary(
      id: asString(map['id']),
      title: asString(map['title']),
      path: asString(map['path']),
      anchor: asString(map['anchor']),
      level: asInt(map['level'], 1),
    );
  }
}

class KnowledgeDocumentSummary {
  const KnowledgeDocumentSummary({
    required this.id,
    required this.sourceId,
    required this.title,
    required this.charCount,
    required this.sections,
    required this.updatedAt,
    this.url,
    this.path,
  });

  final String id;
  final String sourceId;
  final String title;
  final String? url;
  final String? path;
  final int charCount;
  final int sections;
  final int updatedAt;

  String get source => url ?? path ?? '';

  static KnowledgeDocumentSummary fromJson(JsonMap map) {
    return KnowledgeDocumentSummary(
      id: asString(map['id']),
      sourceId: asString(map['sourceId']),
      title: asString(map['title'], '未命名文档'),
      url: asStringOrNull(map['url']),
      path: asStringOrNull(map['path']),
      charCount: asInt(map['charCount']),
      sections: asInt(map['sections']),
      updatedAt: asInt(map['updatedAt']),
    );
  }
}

class KnowledgePreviewDocument {
  const KnowledgePreviewDocument({
    required this.id,
    required this.sourceId,
    required this.title,
    required this.charCount,
    required this.updatedAt,
    required this.sections,
    this.url,
    this.path,
  });

  final String id;
  final String sourceId;
  final String title;
  final String? url;
  final String? path;
  final int charCount;
  final int updatedAt;
  final List<KnowledgeSectionSummary> sections;

  static KnowledgePreviewDocument fromJson(JsonMap map) {
    return KnowledgePreviewDocument(
      id: asString(map['id']),
      sourceId: asString(map['sourceId']),
      title: asString(map['title'], '未命名文档'),
      url: asStringOrNull(map['url']),
      path: asStringOrNull(map['path']),
      charCount: asInt(map['charCount']),
      updatedAt: asInt(map['updatedAt']),
      sections: asMapList(map['sections'])
          .map(KnowledgeSectionSummary.fromJson)
          .toList(growable: false),
    );
  }
}

class KnowledgeDocumentPreview {
  const KnowledgeDocumentPreview({
    required this.document,
    required this.source,
    required this.text,
    required this.truncated,
    required this.totalChars,
  });

  final KnowledgePreviewDocument document;
  final String source;
  final String text;
  final bool truncated;
  final int totalChars;

  static KnowledgeDocumentPreview fromJson(JsonMap map) {
    final preview = asMap(map['preview']);
    return KnowledgeDocumentPreview(
      document: KnowledgePreviewDocument.fromJson(asMap(map['document'])),
      source: asString(map['source']),
      text: asString(preview['text']),
      truncated: asBool(preview['truncated']),
      totalChars: asInt(preview['totalChars']),
    );
  }
}

class KnowledgeReadPage {
  const KnowledgeReadPage({
    required this.title,
    required this.heading,
    required this.source,
    required this.text,
    required this.cursor,
    required this.nextCursor,
    required this.totalChars,
    required this.done,
  });

  final String title;
  final String heading;
  final String source;
  final String text;
  final int cursor;
  final int? nextCursor;
  final int totalChars;
  final bool done;

  static KnowledgeReadPage fromJson(JsonMap map) {
    return KnowledgeReadPage(
      title: asString(map['title']),
      heading: asString(map['heading']),
      source: asString(map['source']),
      text: asString(map['text']),
      cursor: asInt(map['cursor']),
      nextCursor: asIntOrNull(map['nextCursor']),
      totalChars: asInt(map['totalChars']),
      done: asBool(map['done'], true),
    );
  }
}
