#!/usr/bin/env python3
"""Idempotently patches Tauri v2's generated Android project (`src-tauri/gen/android`)
to support tapping `.snote` files from Android Files, Telegram, or WhatsApp.

Injects:
1. `<intent-filter>` entries inside `MainActivity` in `AndroidManifest.xml` for:
   - Custom MIME type `application/x-snote`
   - Generic file-extension matches ending in `.snote`
2. `handleIncomingSnoteIntent(intent)` in `MainActivity.kt` which copies `content://`
   or `file://` streams into `cacheDir/incoming/` and writes the path to
   `cacheDir/incoming_open.txt` so the Rust backend opens it reliably without
   depending on unstable mobile `RunEvent::Opened` variants.

Safely handles both minimal `MainActivity.kt` and Tauri 2.x templates that already
define `override fun onCreate(...)` (e.g., calling `enableEdgeToEdge()`).

Usage:
    python3 scripts/patch_android_manifest.py [--android-dir src-tauri/gen/android]
"""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path
import xml.etree.ElementTree as ET

ANDROID_NS = "http://schemas.android.com/apk/res/android"
ET.register_namespace("android", ANDROID_NS)

INTENT_MARKER = "<!-- AUTONOTES_SNOTE_INTENT_FILTER -->"
KT_MARKER = "// AUTONOTES_SNOTE_INTENT_BRIDGE"

INTENT_FILTER_XML = (
    f"            {INTENT_MARKER}\n"
    '            <intent-filter>\n'
    '                <action android:name="android.intent.action.VIEW" />\n'
    '                <category android:name="android.intent.category.DEFAULT" />\n'
    '                <category android:name="android.intent.category.BROWSABLE" />\n'
    '                <data android:scheme="content" />\n'
    '                <data android:scheme="file" />\n'
    '                <data android:mimeType="application/x-snote" />\n'
    '            </intent-filter>\n'
    '            <intent-filter>\n'
    '                <action android:name="android.intent.action.VIEW" />\n'
    '                <category android:name="android.intent.category.DEFAULT" />\n'
    '                <category android:name="android.intent.category.BROWSABLE" />\n'
    '                <data android:scheme="content" />\n'
    '                <data android:scheme="file" />\n'
    '                <data android:host="*" />\n'
    '                <data android:mimeType="*/*" />\n'
    r'                <data android:pathPattern=".*\.snote" />' + "\n"
    r'                <data android:pathPattern=".*\..*\.snote" />' + "\n"
    r'                <data android:pathPattern=".*\..*\..*\.snote" />' + "\n"
    '            </intent-filter>\n'
)

KOTLIN_IMPORTS = [
    "import android.content.Intent",
    "import android.net.Uri",
    "import android.os.Bundle",
    "import android.provider.OpenableColumns",
    "import java.io.File",
    "import java.io.FileOutputStream",
    "import androidx.core.view.ViewCompat",
    "import androidx.core.view.WindowInsetsCompat",
]

ON_CREATE_BLOCK = (
    "  override fun onCreate(savedInstanceState: Bundle?) {\n"
    "    super.onCreate(savedInstanceState)\n"
    "    applySafeSystemBarInsets()\n"
    "    handleIncomingSnoteIntent(intent)\n"
    "  }\n\n"
)

ON_NEW_INTENT_BLOCK = (
    "  override fun onNewIntent(intent: Intent) {\n"
    "    super.onNewIntent(intent)\n"
    "    setIntent(intent)\n"
    "    handleIncomingSnoteIntent(intent)\n"
    "  }\n\n"
)

HELPER_BLOCK = (
    f"  {KT_MARKER}\n"
    "  private fun applySafeSystemBarInsets() {\n"
    "    try {\n"
    "      val root = findViewById<android.view.View>(android.R.id.content) ?: return\n"
    "      ViewCompat.setOnApplyWindowInsetsListener(root) { v, insets ->\n"
    "        val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())\n"
    "        v.setPadding(bars.left, bars.top, bars.right, bars.bottom)\n"
    "        insets\n"
    "      }\n"
    "      ViewCompat.requestApplyInsets(root)\n"
    "    } catch (_: Exception) {}\n"
    "  }\n\n"
    "  private fun handleIncomingSnoteIntent(incoming: Intent?) {\n"
    "    if (incoming?.action != Intent.ACTION_VIEW) return\n"
    "    val uri: Uri = incoming.data ?: return\n"
    "    try {\n"
    '      var displayName = "incoming.snote"\n'
    "      contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->\n"
    "        if (cursor.moveToFirst()) {\n"
    "          val raw = cursor.getString(0)\n"
    "          if (!raw.isNullOrBlank()) displayName = raw\n"
    "        }\n"
    "      }\n"
    '      val safeName = displayName.replace(Regex("[^A-Za-z0-9._-]"), "_")\n'
    '      val finalName = if (safeName.lowercase().endsWith(".snote")) safeName else "$safeName.snote"\n'
    '      val incomingDir = File(cacheDir, "incoming").apply { mkdirs() }\n'
    "      val target = File(incomingDir, finalName)\n\n"
    "      contentResolver.openInputStream(uri)?.use { input ->\n"
    "        FileOutputStream(target).use { output ->\n"
    "          input.copyTo(output)\n"
    "        }\n"
    "      } ?: return\n\n"
    '      File(cacheDir, "incoming_open.txt").writeText(target.absolutePath + "\\n")\n'
    "    } catch (_: Exception) {\n"
    "      // Ignore malformed external intents safely so app launch is never blocked.\n"
    "    }\n"
    "  }\n"
)


def patch_manifest(manifest_path: Path) -> bool:
    raw = manifest_path.read_text(encoding="utf-8")
    if INTENT_MARKER in raw:
        print(f"[skip] Manifest already patched: {manifest_path}")
        return False

    anchor = "</activity>"
    idx = raw.find(anchor)
    if idx == -1:
        raise RuntimeError(f"Could not find </activity> tag in {manifest_path}")

    updated = raw[:idx] + INTENT_FILTER_XML + "        " + raw[idx:]
    ET.fromstring(updated)
    manifest_path.write_text(updated, encoding="utf-8", newline="\n")
    print(f"[ok] Patched AndroidManifest.xml: {manifest_path}")
    return True


def patch_main_activity(kt_path: Path) -> bool:
    raw = kt_path.read_text(encoding="utf-8")
    if KT_MARKER in raw:
        print(f"[skip] MainActivity already patched: {kt_path}")
        return False

    lines = raw.splitlines()
    insert_import_at = 0
    for i, line in enumerate(lines):
        if line.startswith("package "):
            insert_import_at = i + 1
            break

    existing_imports = set(lines)
    extra_imports = [imp for imp in KOTLIN_IMPORTS if imp not in existing_imports]
    if extra_imports:
        lines = lines[:insert_import_at] + [""] + extra_imports + lines[insert_import_at:]
    merged = "\n".join(lines) + "\n"

    to_append = "\n"

    # Handle existing onCreate() without causing duplicate override compile errors.
    if re.search(r"override\s+fun\s+onCreate\s*\(", merged):
        merged, count = re.subn(
            r"(super\.onCreate\s*\(\s*savedInstanceState\s*\))",
            r"\1\n    applySafeSystemBarInsets()\n    handleIncomingSnoteIntent(intent)",
            merged,
            count=1,
        )
        if count == 0:
            raise RuntimeError(
                f"Existing onCreate() found in {kt_path} without recognizable super.onCreate(savedInstanceState)."
            )
    else:
        to_append += ON_CREATE_BLOCK

    # Handle existing onNewIntent() safely as well.
    if re.search(r"override\s+fun\s+onNewIntent\s*\(", merged):
        merged, count = re.subn(
            r"(super\.onNewIntent\s*\(\s*intent\s*\))",
            r"\1\n    setIntent(intent)\n    handleIncomingSnoteIntent(intent)",
            merged,
            count=1,
        )
        if count == 0:
            raise RuntimeError(
                f"Existing onNewIntent() found in {kt_path} without recognizable super.onNewIntent(intent)."
            )
    else:
        to_append += ON_NEW_INTENT_BLOCK

    to_append += HELPER_BLOCK

    last_brace = merged.rfind("}")
    if last_brace == -1:
        raise RuntimeError(f"Could not locate closing brace in {kt_path}")

    updated = merged[:last_brace] + to_append + "}\n"
    kt_path.write_text(updated, encoding="utf-8", newline="\n")
    print(f"[ok] Patched MainActivity.kt: {kt_path}")
    return True


def main() -> int:
    parser = argparse.ArgumentParser(description="Patch Tauri v2 Android project for .snote file opening.")
    parser.add_argument(
        "--android-dir",
        type=Path,
        default=Path("src-tauri/gen/android"),
        help="Path to Tauri-generated Android directory.",
    )
    args = parser.parse_args()

    manifest = args.android_dir / "app/src/main/AndroidManifest.xml"
    if not manifest.is_file():
        print(
            f"[error] AndroidManifest.xml not found at {manifest}. Run `npx tauri android init --ci` first.",
            file=sys.stderr,
        )
        return 1

    kt_matches = list((args.android_dir / "app/src/main/java").rglob("MainActivity.kt"))
    if not kt_matches:
        print(
            f"[error] MainActivity.kt not found under {args.android_dir}/app/src/main/java.",
            file=sys.stderr,
        )
        return 1

    patch_manifest(manifest)
    patch_main_activity(kt_matches[0])
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
