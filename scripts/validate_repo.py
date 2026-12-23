#!/usr/bin/env python3
"""Phase 1 repository self-check.
Verifies:
- All JSON files parse cleanly (package.json, tauri.conf.json, capabilities, schemas)
- Icon files referenced by tauri.conf.json exist on disk
- Python scripts compile without syntax errors
- Sample `.snote` generation succeeds and validates internally
- `patch_android_manifest.py` is idempotent on a temporary fixture
"""

from __future__ import annotations

import json
import py_compile
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def check_json_files() -> None:
    json_files = [
        ROOT / "package.json",
        ROOT / "src-tauri/tauri.conf.json",
        ROOT / "src-tauri/capabilities/default.json",
        *sorted((ROOT / "schemas").glob("*.json")),
    ]
    for path in json_files:
        data = json.loads(path.read_text(encoding="utf-8"))
        assert isinstance(data, dict), f"Expected JSON object in {path}"
        print(f"[ok] JSON: {path.relative_to(ROOT)}")


def check_icons() -> None:
    conf = json.loads((ROOT / "src-tauri/tauri.conf.json").read_text(encoding="utf-8"))
    for rel in conf["bundle"]["icon"]:
        icon_path = ROOT / "src-tauri" / rel
        assert icon_path.is_file() and icon_path.stat().st_size > 0, f"Missing icon: {icon_path}"
        print(f"[ok] Icon: {icon_path.relative_to(ROOT)} ({icon_path.stat().st_size} bytes)")


def check_python_syntax() -> None:
    for py_file in sorted([*(ROOT / "scripts").glob("*.py"), *(ROOT / "tools").glob("*.py")]):
        py_compile.compile(str(py_file), doraise=True)
        print(f"[ok] Python syntax: {py_file.relative_to(ROOT)}")


def check_sample_snote_and_patcher() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        tmp_path = Path(tmp)
        sample_dir = tmp_path / "samples"
        subprocess.run(
            [sys.executable, str(ROOT / "tools/make_sample_snote.py"), "--out-dir", str(sample_dir)],
            check=True,
        )
        for name in ["sample_smart_snote.snote", "sample_personal_snote.snote"]:
            archive = sample_dir / name
            with zipfile.ZipFile(archive, "r") as zf:
                names = set(zf.namelist())
                required = {
                    "manifest.json",
                    "note.json",
                    "dict_refs.json",
                    "search_index.json",
                    "subtitles.srt",
                    "index.html",
                    "fallback.pdf",
                }
                missing = required - names
                assert not missing, f"{name} missing: {missing}"
                manifest = json.loads(zf.read("manifest.json").decode("utf-8"))
                assert manifest["schema_version"] == "1.0"
                assert zf.read("fallback.pdf").startswith(b"%PDF-1.4")
            print(f"[ok] Archive verified: {name}")

        # Test Android patcher idempotency on a temp project tree
        mock_android = tmp_path / "gen/android"
        manifest_dir = mock_android / "app/src/main"
        kt_dir = manifest_dir / "java/io/autonotes/app"
        kt_dir.mkdir(parents=True)
        (manifest_dir / "AndroidManifest.xml").write_text(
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
            "package io.autonotes.app\n\nclass MainActivity : TauriActivity() {\n}\n",
            encoding="utf-8",
        )
        patcher = str(ROOT / "scripts/patch_android_manifest.py")
        subprocess.run([sys.executable, patcher, "--android-dir", str(mock_android)], check=True)
        subprocess.run([sys.executable, patcher, "--android-dir", str(mock_android)], check=True)
        patched_xml = (manifest_dir / "AndroidManifest.xml").read_text(encoding="utf-8")
        patched_kt = (kt_dir / "MainActivity.kt").read_text(encoding="utf-8")
        assert patched_xml.count("AUTONOTES_SNOTE_INTENT_FILTER") == 1
        assert patched_kt.count("AUTONOTES_SNOTE_INTENT_BRIDGE") == 1
        print("[ok] Android patcher idempotent")


def main() -> int:
    check_json_files()
    check_icons()
    check_python_syntax()
    check_sample_snote_and_patcher()
    print("\nAll Phase 1 repository checks passed.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
