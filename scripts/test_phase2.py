#!/usr/bin/env python3
"""Automated Phase 2 verification suite (Python 3 stdlib only)."""

from __future__ import annotations

import py_compile
import subprocess
import sys
import tempfile
from pathlib import Path
import xml.etree.ElementTree as ET

ROOT = Path(__file__).resolve().parent.parent


def check_balance(path: Path) -> None:
    text = path.read_text(encoding="utf-8")
    stack = []
    pairs = {"(": ")", "[": "]", "{": "}"}
    closing = {v: k for k, v in pairs.items()}
    i = 0
    in_str = None
    in_line_comment = False
    in_block_comment = False
    while i < len(text):
        ch = text[i]
        nxt = text[i + 1] if i + 1 < len(text) else ""
        if in_line_comment:
            if ch == "\n":
                in_line_comment = False
        elif in_block_comment:
            if ch == "*" and nxt == "/":
                in_block_comment = False
                i += 1
        elif in_str:
            if ch == "\\":
                i += 1
            elif ch == in_str:
                in_str = None
        else:
            if ch == "/" and nxt == "/":
                in_line_comment = True
                i += 1
            elif ch == "/" and nxt == "*":
                in_block_comment = True
                i += 1
            elif ch in ("'", '"', "`"):
                in_str = ch
            elif ch in pairs:
                stack.append(ch)
            elif ch in closing:
                assert stack and stack[-1] == closing[ch], f"Unmatched {ch} in {path}"
                stack.pop()
        i += 1
    assert not stack, f"Unclosed {stack[-1]} in {path}"
    print(f"[ok] Delimiter balance: {path.name}")


def test_android_capture_patcher() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        mock_android = Path(tmp) / "gen/android"
        m_dir = mock_android / "app/src/main"
        kt_dir = m_dir / "java/io/autonotes/app"
        kt_dir.mkdir(parents=True)

        (m_dir / "AndroidManifest.xml").write_text(
            '<manifest xmlns:android="http://schemas.android.com/apk/res/android">\n'
            '  <application android:label="AutoNotes">\n'
            '    <activity android:name=".MainActivity" android:exported="true">\n'
            '      <intent-filter><action android:name="android.intent.action.MAIN" /></intent-filter>\n'
            "    </activity>\n"
            "  </application>\n"
            "</manifest>\n",
            encoding="utf-8",
        )
        (kt_dir / "MainActivity.kt").write_text(
            "package io.autonotes.app\n\n"
            "import android.os.Bundle\n\n"
            "class MainActivity : TauriActivity() {\n"
            "  override fun onCreate(savedInstanceState: Bundle?) {\n"
            "    super.onCreate(savedInstanceState)\n"
            "  }\n"
            "}\n",
            encoding="utf-8",
        )

        patcher = ROOT / "scripts/patch_android_capture.py"
        subprocess.run([sys.executable, str(patcher), "--android-dir", str(mock_android)], check=True)
        subprocess.run([sys.executable, str(patcher), "--android-dir", str(mock_android)], check=True)

        xml_text = (m_dir / "AndroidManifest.xml").read_text(encoding="utf-8")
        ET.fromstring(xml_text)
        assert xml_text.count("AUTONOTES_CAPTURE_PERMISSIONS") == 1
        assert xml_text.count("AUTONOTES_CAPTURE_SERVICE") == 1
        assert "FOREGROUND_SERVICE_MEDIA_PROJECTION" in xml_text
        assert 'android:foregroundServiceType="mediaProjection"' in xml_text

        svc_text = (kt_dir / "AutoNotesCaptureService.kt").read_text(encoding="utf-8")
        svc_code = "\n".join(line for line in svc_text.splitlines() if not line.lstrip().startswith("//"))
        assert svc_code.index("startForeground(") < svc_code.index("getMediaProjection(")
        assert svc_code.index("registerCallback(") < svc_code.index("createVirtualDisplay(")
        assert "AudioPlaybackCaptureConfiguration" in svc_text
        assert "pauseVideo" in svc_text and "pauseAudio" in svc_text

        kt_text = (kt_dir / "MainActivity.kt").read_text(encoding="utf-8")
        assert kt_text.count("AUTONOTES_CAPTURE_BRIDGE") == 1
        assert "startCaptureControlWatcher()" in kt_text
        print("[ok] Android Phase 2 patcher & Android 14+ ordering verified")


def test_rust_and_js_files() -> None:
    for py_file in [
        ROOT / "scripts/patch_android_capture.py",
        ROOT / "scripts/apply_phase2_ui.py",
        ROOT / "scripts/test_phase2.py",
    ]:
        py_compile.compile(str(py_file), doraise=True)
        print(f"[ok] Python syntax: {py_file.name}")

    for js_file in [ROOT / "src/js/capture-ui.js", ROOT / "src/js/bridge.js"]:
        check_balance(js_file)

    lib_rs = (ROOT / "src-tauri/src/lib.rs").read_text(encoding="utf-8")
    for cmd in [
        "list_capture_targets",
        "start_capture_session",
        "set_capture_pause",
        "mark_manual_page",
        "get_capture_status",
        "stop_capture_session",
    ]:
        assert cmd in lib_rs, f"Missing IPC command in lib.rs: {cmd}"
    print("[ok] Rust Phase 2 IPC commands registered")

    cargo = (ROOT / "src-tauri/Cargo.toml").read_text(encoding="utf-8")
    assert '[target.\'cfg(target_os = "windows")\'.dependencies]' in cargo
    assert 'cpal = "0.18"' in cargo
    assert 'xcap = { version = "0.9", features = ["wgc"] }' in cargo
    print("[ok] Cargo.toml Windows-only native capture deps verified")


def main() -> int:
    test_rust_and_js_files()
    test_android_capture_patcher()
    print("\nAll Phase 2 automated checks passed.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
