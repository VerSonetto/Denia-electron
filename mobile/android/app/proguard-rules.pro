# Release builds run R8. Flutter's embedding is reached from JNI and from the
# generated plugin registrant, so keep the surfaces R8 cannot see.

# Plugins are instantiated reflectively by the generated registrant; a
# shrinking-only keep leaves obfuscation available.
-if class * implements io.flutter.embedding.engine.plugins.FlutterPlugin
-keep,allowshrinking,allowobfuscation class <1>

# JNI entry points referenced by native code.
-keep class io.flutter.embedding.engine.FlutterJNI { *; }
-keep class io.flutter.plugin.common.** { *; }
-keep class io.flutter.plugin.platform.** { *; }

# The host verifies the pairing payload in Dart; nothing reflects into app code,
# but the activity is instantiated by the framework.
-keep class dev.denia.mobile.MainActivity { *; }

# Provided by the OS at runtime, and by plugins that are libraries here.
-dontwarn android.**
-dontwarn io.flutter.plugin.**
