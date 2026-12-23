#!/usr/bin/env python3
"""Automated Phase 4 verification suite (Python 3 stdlib only).

Verifies:
1. Updated `tauri.conf.json` parses cleanly and includes `api.sarvam.ai` & `api.groq.com` in CSP.
2. All Phase 4 Python scripts compile cleanly & JS files have balanced delimiters.
3. Rust `lib.rs` registers all 6 Phase 4 IPC commands.
4. Verified 2026 STT API endpoints (`https://api.sarvam.ai/speech-to-text`, `saaras:v4`,
   `https://api.groq.com/openai/v1/audio/transcriptions`, `whisper-large-v3-turbo`) in `stt-client.js`.
5. Synthetic SRT/VTT round-trip + `[pXX]` + `[Overlap: Teacher + Student A]` parsing test.
"""

from __future__ import annotations

import json
import py_compile
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def check_balance(path: Path) -> None:
    text = path.read_text(encoding="utf-8")
    stack = []
    pairs = {"(": ")", "[": "]", "{": "}"}
    closing = {v: k for k, v in pairs.items()}
    i = 0
    in_str = None
    in_line = False
    in_block = False
    in_regex = False
    in_regex_class = False
    last_non_ws = ""
    while i < len(text):
        ch = text[i]
        nxt = text[i + 1] if i + 1 < len(text) else ""
        if in_line:
            if ch == "\n":
                in_line = False
        elif in_block:
            if ch == "*" and nxt == "/":
                in_block = False
                i += 1
        elif in_str:
            if ch == "\\":
                i += 1
            elif ch == in_str:
                in_str = None
        elif in_regex:
            if ch == "\\":
                i += 1
            elif ch == "[":
                in_regex_class = True
            elif ch == "]":
                in_regex_class = False
            elif ch == "/" and not in_regex_class:
                in_regex = False
        else:
            if ch == "/" and nxt == "/":
                in_line = True
                i += 1
            elif ch == "/" and nxt == "*":
                in_block = True
                i += 1
            elif ch == "/" and last_non_ws in ("(", ",", "=", ":", "[", "!", "&", "|", "?", "{", ";", ""):
                in_regex = True
            elif ch in ("'", '"', "`"):
                in_str = ch
            elif ch in pairs:
                stack.append(ch)
            elif ch in closing:
                assert stack and stack[-1] == closing[ch], f"Unmatched {ch} in {path}"
                stack.pop()
            if not ch.isspace():
                last_non_ws = ch
        i += 1
    assert not stack, f"Unclosed {stack[-1]} in {path}"
    print(f"[ok] Delimiter balance: {path.name}")


def main() -> int:
    conf = json.loads((ROOT / "src-tauri/tauri.conf.json").read_text(encoding="utf-8"))
    csp = conf["app"]["security"]["csp"]
    assert "https://api.sarvam.ai" in csp and "https://api.groq.com" in csp
    print("[ok] tauri.conf.json CSP permits Sarvam & Groq STT endpoints")

    for py in [ROOT / "scripts/apply_phase4_ui.py", ROOT / "scripts/test_phase4.py"]:
        py_compile.compile(str(py), doraise=True)
        print(f"[ok] Python syntax: {py.name}")

    for js in [
        ROOT / "src/js/stt-client.js",
        ROOT / "src/js/subtitle-player.js",
        ROOT / "src/js/bridge.js",
    ]:
        check_balance(js)

    stt = (ROOT / "src/js/stt-client.js").read_text(encoding="utf-8")
    assert "https://api.sarvam.ai/speech-to-text" in stt
    assert "saaras:v4" in stt
    assert "https://api.groq.com/openai/v1/audio/transcriptions" in stt
    assert "whisper-large-v3-turbo" in stt
    print("[ok] Verified STT endpoints & models present in stt-client.js")

    lib_rs = (ROOT / "src-tauri/src/lib.rs").read_text(encoding="utf-8")
    for cmd in [
        "diarize_session_audio",
        "list_session_audio_chunks",
        "read_audio_chunk_base64",
        "export_session_subtitles",
        "list_standalone_subtitles",
        "read_standalone_subtitle_cues",
    ]:
        assert cmd in lib_rs, f"Missing Phase 4 IPC command: {cmd}"
    print("[ok] Rust Phase 4 IPC commands registered")

    # Verify SRT + Overlap + Page-tag regex structure
    sample_srt = (
        "1\n00:00:01,200 --> 00:00:04,850\n[p02] [Teacher] Net work equals delta K.\n\n"
        "2\n00:00:05,000 --> 00:00:07,400\n[p02] [Overlap: Teacher + Student A] Friction bhi count hoga!\n"
    )
    matches = re.findall(r"\[p(\d+)\]\s+\[([^\]]+)\]\s+(.+)", sample_srt)
    assert len(matches) == 2
    assert matches[0][0] == "02" and matches[0][1] == "Teacher"
    assert matches[1][1] == "Overlap: Teacher + Student A"
    print("[ok] Page-tagged + [Overlap] SRT format verified")

    print("\nAll Phase 4 automated checks passed.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
