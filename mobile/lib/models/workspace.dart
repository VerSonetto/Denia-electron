import '../core/json.dart';
import 'session.dart';

/// One folder row in the host directory browser.
class DirectoryEntry {
  const DirectoryEntry({required this.name, required this.path});

  final String name;

  /// Absolute path on the connected desktop.
  final String path;
}

/// Host-side directory listing used by the workspace creator.
///
/// The host returns child *names* plus the current absolute `path`; the mobile
/// client joins them so every later request carries a full path.
class DirectoryListing {
  const DirectoryListing({
    required this.path,
    required this.parent,
    required this.entries,
  });

  /// Empty string is the drive/root picker.
  final String path;
  final String? parent;
  final List<DirectoryEntry> entries;

  bool get isRoot => path.isEmpty;

  static DirectoryListing fromJson(JsonMap map) {
    final rawPath = asString(map['path']);
    final separator = _separatorFor(rawPath);
    final entries = <DirectoryEntry>[];
    for (final name in asStringList(map['dirs'])) {
      if (name.trim().isEmpty) continue;
      entries.add(
        DirectoryEntry(
          name: name,
          path: rawPath.isEmpty ? name : _join(rawPath, name, separator),
        ),
      );
    }
    return DirectoryListing(
      path: rawPath,
      parent: asStringOrNull(map['parent']),
      entries: entries,
    );
  }

  static String _separatorFor(String path) {
    if (path.contains(r'\') || RegExp(r'^[A-Za-z]:').hasMatch(path)) {
      return r'\';
    }
    return '/';
  }

  static String _join(String parent, String child, String separator) {
    if (parent.endsWith(r'\') || parent.endsWith('/')) return '$parent$child';
    if (separator == '/' && parent.isEmpty) return '/$child';
    return '$parent$separator$child';
  }
}

/// `/api/projects` payload: the project list plus the managed directory root.
class ProjectListing {
  const ProjectListing({required this.projects, this.managedRoot});

  final List<ProjectRecord> projects;
  final String? managedRoot;

  static ProjectListing fromJson(JsonMap map) {
    return ProjectListing(
      projects: asMapList(map['projects'])
          .map(ProjectRecord.fromJson)
          .toList(growable: false),
      managedRoot: asStringOrNull(map['managedRoot']),
    );
  }
}
