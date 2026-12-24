#!/usr/bin/env python3
"""Idempotently patches Tauri v2's generated Android project (`src-tauri/gen/android`)
with OS-level lecture capture + draggable Floating Control Bubble support (Android 10+ / API 29+):

1. Injects required permissions (`FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_MEDIA_PROJECTION`,
   `RECORD_AUDIO`, `POST_NOTIFICATIONS`, `SYSTEM_ALERT_WINDOW`) and Foreground Service into `AndroidManifest.xml`.
2. Renders `scripts/templates/AutoNotesCaptureService.kt.tpl` into the Android package.
3. Wires serialized runtime permission flow (Notifications + Audio -> MediaProjection consent)
   and Android overlay-settings launcher into `MainActivity.kt`.
"""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path
import xml.etree.ElementTree as ET

ANDROID_NS = "http://schemas.android.com/apk/res/android"
ET.register_namespace("android", ANDROID_NS)

SCRIPT_DIR = Path(__file__).resolve().parent
SERVICE_TPL = SCRIPT_DIR / "templates/AutoNotesCaptureService.kt.tpl"

PERM_MARKER = "<!-- AUTONOTES_CAPTURE_PERMISSIONS -->"
SVC_MARKER = "<!-- AUTONOTES_CAPTURE_SERVICE -->"
KT_CAPTURE_MARKER = "// AUTONOTES_CAPTURE_BRIDGE"

PERMISSIONS_XML = (
    f"    {PERM_MARKER}\n"
    '    <uses-permission android:name="android.permission.FOREGROUND_SERVICE" />\n'
    '    <uses-permission android:name="android.permission.FOREGROUND_SERVICE_MEDIA_PROJECTION" />\n'
    '    <uses-permission android:name="android.permission.RECORD_AUDIO" />\n'
    '    <uses-permission android:name="android.permission.POST_NOTIFICATIONS" />\n'
    '    <uses-permission android:name="android.permission.SYSTEM_ALERT_WINDOW" />\n'
    '    <uses-permission android:name="android.permission.READ_EXTERNAL_STORAGE" android:maxSdkVersion="32" />\n'
    '    <uses-permission android:name="android.permission.WRITE_EXTERNAL_STORAGE" android:maxSdkVersion="29" />\n'
)

SERVICE_XML = (
    f"        {SVC_MARKER}\n"
    '        <service\n'
    '            android:name=".AutoNotesCaptureService"\n'
    '            android:enabled="true"\n'
    '            android:exported="false"\n'
    '            android:foregroundServiceType="mediaProjection" />\n'
)

MAIN_ACTIVITY_IMPORTS = [
    "import android.Manifest",
    "import android.app.Activity",
    "import android.content.Context",
    "import android.content.Intent",
    "import android.content.pm.PackageManager",
    "import android.media.projection.MediaProjectionManager",
    "import android.net.Uri",
    "import android.os.Build",
    "import android.provider.Settings",
    "import androidx.activity.result.contract.ActivityResultContracts",
    "import androidx.core.content.ContextCompat",
    "import java.io.File",
    "import org.json.JSONObject",
]

MAIN_ACTIVITY_CAPTURE_BLOCK = (
    f"\n  {KT_CAPTURE_MARKER}\n"
    "  private var pendingCaptureSessionDir: String? = null\n"
    "  private var pendingCaptureChunkSeconds: Int = 15\n"
    "  private var captureWatcherRunning = false\n\n"
    "  private val runtimePermsLauncher = registerForActivityResult(\n"
    "    ActivityResultContracts.RequestMultiplePermissions()\n"
    "  ) { _ ->\n"
    "    launchMediaProjectionConsent()\n"
    "  }\n\n"
    "  private val mediaProjectionLauncher = registerForActivityResult(\n"
    "    ActivityResultContracts.StartActivityForResult()\n"
    "  ) { result ->\n"
    "    val sessionDir = pendingCaptureSessionDir\n"
    "    if (result.resultCode == Activity.RESULT_OK && result.data != null && !sessionDir.isNullOrBlank()) {\n"
    "      val svcIntent = Intent(this, AutoNotesCaptureService::class.java).apply {\n"
    "        putExtra(AutoNotesCaptureService.EXTRA_RESULT_CODE, result.resultCode)\n"
    "        putExtra(AutoNotesCaptureService.EXTRA_RESULT_DATA, result.data)\n"
    "        putExtra(AutoNotesCaptureService.EXTRA_SESSION_DIR, sessionDir)\n"
    "        putExtra(AutoNotesCaptureService.EXTRA_CHUNK_SECONDS, pendingCaptureChunkSeconds)\n"
    "      }\n"
    "      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {\n"
    "        startForegroundService(svcIntent)\n"
    "      } else {\n"
    "        startService(svcIntent)\n"
    "      }\n"
    "    } else {\n"
    '      writeCaptureError("Screen capture permission was cancelled or denied by Android.")\n'
    "    }\n"
    "  }\n\n"
    "  private fun writeCaptureError(msg: String) {\n"
    "    try {\n"
    "      val obj = JSONObject().apply {\n"
    '        put("active", false)\n'
    '        put("frames_saved", 0)\n'
    '        put("audio_chunks_saved", 0)\n'
    '        put("last_error", msg)\n'
    "      }\n"
    '      File(cacheDir, "capture_status.json").writeText(obj.toString())\n'
    "    } catch (_: Exception) {}\n"
    "  }\n\n"
    "  private fun openOverlayPermissionSettings() {\n"
    "    try {\n"
    "      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && !Settings.canDrawOverlays(this)) {\n"
    '        val i = Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:$packageName"))\n'
    "        startActivity(i)\n"
    "      }\n"
    "    } catch (_: Exception) {}\n"
    "  }\n\n"
    "  private fun startCaptureControlWatcher() {\n"
    "    if (captureWatcherRunning) return\n"
    "    captureWatcherRunning = true\n"
    '    val controlFile = File(cacheDir, "capture_control.json")\n'
    '    val overlayReqFile = File(cacheDir, "overlay_request.txt")\n'
    "    Thread({\n"
    "      var lastStartedDir: String? = null\n"
    "      var lastOverlayReq: String? = null\n"
    "      while (captureWatcherRunning) {\n"
    "        try {\n"
    "          if (overlayReqFile.isFile) {\n"
    "            val tok = overlayReqFile.readText().trim()\n"
    "            if (tok.isNotEmpty() && tok != lastOverlayReq) {\n"
    "              lastOverlayReq = tok\n"
    "              overlayReqFile.delete()\n"
    "              runOnUiThread { openOverlayPermissionSettings() }\n"
    "            }\n"
    "          }\n"
    "          if (controlFile.isFile) {\n"
    "            val obj = JSONObject(controlFile.readText())\n"
    '            if (obj.optString("command") == "start") {\n'
    '              val dir = obj.optString("session_dir", "")\n'
    "              if (dir.isNotBlank() && dir != lastStartedDir) {\n"
    "                lastStartedDir = dir\n"
    "                pendingCaptureSessionDir = dir\n"
    '                pendingCaptureChunkSeconds = obj.optInt("chunk_seconds", 15)\n'
    "                runOnUiThread { requestCapturePermissionsAndLaunch() }\n"
    "              }\n"
    "            }\n"
    "          }\n"
    "        } catch (_: Exception) {\n"
    "        }\n"
    "        Thread.sleep(350L)\n"
    "      }\n"
    '    }, "autonotes-activity-watch").start()\n'
    "  }\n\n"
    "  private fun requestCapturePermissionsAndLaunch() {\n"
    "    val needed = mutableListOf<String>()\n"
    "    if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {\n"
    "      needed.add(Manifest.permission.RECORD_AUDIO)\n"
    "    }\n"
    "    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&\n"
    "      ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED\n"
    "    ) {\n"
    "      needed.add(Manifest.permission.POST_NOTIFICATIONS)\n"
    "    }\n"
    "    if (needed.isNotEmpty()) {\n"
    "      runtimePermsLauncher.launch(needed.toTypedArray())\n"
    "    } else {\n"
    "      launchMediaProjectionConsent()\n"
    "    }\n"
    "  }\n\n"
    "  private fun launchMediaProjectionConsent() {\n"
    "    try {\n"
    "      val mgr = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager\n"
    "      mediaProjectionLauncher.launch(mgr.createScreenCaptureIntent())\n"
    "    } catch (e: Exception) {\n"
    '      writeCaptureError("Failed launching screen capture dialog: ${e.message}")\n'
    "    }\n"
    "  }\n"
)


def patch_manifest(manifest_path: Path) -> bool:
    raw = manifest_path.read_text(encoding="utf-8")
    changed = False

    if PERM_MARKER not in raw:
        app_idx = raw.find("<application")
        if app_idx == -1:
            raise RuntimeError(f"Could not find <application> in {manifest_path}")
        raw = raw[:app_idx] + PERMISSIONS_XML + "  " + raw[app_idx:]
        changed = True

    if SVC_MARKER not in raw:
        close_app = raw.find("</application>")
        if close_app == -1:
            raise RuntimeError(f"Could not find </application> in {manifest_path}")
        raw = raw[:close_app] + SERVICE_XML + "  " + raw[close_app:]
        changed = True

    if changed:
        ET.fromstring(raw)
        manifest_path.write_text(raw, encoding="utf-8", newline="\n")
        print(f"[ok] Patched AndroidManifest.xml with capture service & overlay perm: {manifest_path}")
    else:
        print(f"[skip] Capture service already in manifest: {manifest_path}")
    return changed


def patch_main_activity_and_write_service(kt_path: Path) -> bool:
    raw = kt_path.read_text(encoding="utf-8")
    pkg_match = re.search(r"^package\s+([A-Za-z0-9_.]+)", raw, re.MULTILINE)
    if not pkg_match:
        raise RuntimeError(f"Could not find package declaration in {kt_path}")
    pkg_name = pkg_match.group(1)

    svc_source = SERVICE_TPL.read_text(encoding="utf-8").replace("__PACKAGE_NAME__", pkg_name)
    svc_path = kt_path.parent / "AutoNotesCaptureService.kt"
    svc_path.write_text(svc_source, encoding="utf-8", newline="\n")
    print(f"[ok] Wrote {svc_path}")

    if KT_CAPTURE_MARKER in raw:
        print(f"[skip] MainActivity already patched for capture: {kt_path}")
        return False

    lines = raw.splitlines()
    insert_at = 0
    for i, line in enumerate(lines):
        if line.startswith("package "):
            insert_at = i + 1
            break

    existing = set(lines)
    extra = [imp for imp in MAIN_ACTIVITY_IMPORTS if imp not in existing]
    if extra:
        lines = lines[:insert_at] + [""] + extra + lines[insert_at:]
    merged = "\n".join(lines) + "\n"

    if re.search(r"override\s+fun\s+onCreate\s*\(", merged):
        merged, count = re.subn(
            r"(super\.onCreate\s*\(\s*savedInstanceState\s*\))",
            r"\1\n    startCaptureControlWatcher()",
            merged,
            count=1,
        )
        if count == 0:
            raise RuntimeError("onCreate() found without super.onCreate(savedInstanceState)")
    else:
        raise RuntimeError(
            "Run scripts/patch_android_manifest.py before scripts/patch_android_capture.py."
        )

    last_brace = merged.rfind("}")
    if last_brace == -1:
        raise RuntimeError(f"Could not find closing brace in {kt_path}")

    updated = merged[:last_brace] + MAIN_ACTIVITY_CAPTURE_BLOCK + "}\n"
    kt_path.write_text(updated, encoding="utf-8", newline="\n")
    print(f"[ok] Patched MainActivity.kt with serialized permissions, MediaProjection & Overlay launcher: {kt_path}")
    return True


def main() -> int:
    parser = argparse.ArgumentParser(description="Patch Tauri v2 Android project with OS capture & floating bubble.")
    parser.add_argument("--android-dir", type=Path, default=Path("src-tauri/gen/android"))
    args = parser.parse_args()

    manifest = args.android_dir / "app/src/main/AndroidManifest.xml"
    if not manifest.is_file():
        print(f"[error] AndroidManifest.xml not found at {manifest}", file=sys.stderr)
        return 1

    kt_matches = list((args.android_dir / "app/src/main/java").rglob("MainActivity.kt"))
    if not kt_matches:
        print(f"[error] MainActivity.kt not found under {args.android_dir}/app/src/main/java", file=sys.stderr)
        return 1

    patch_manifest(manifest)
    patch_main_activity_and_write_service(kt_matches[0])
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
