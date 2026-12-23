#!/usr/bin/env python3
"""Automated Phase 6 verification suite (Python 3 stdlib only)."""

from __future__ import annotations

import py_compile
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
    for py in [ROOT / "scripts/apply_phase6_ui.py", ROOT / "scripts/test_phase6.py"]:
        py_compile.compile(str(py), doraise=True)
        print(f"[ok] Python syntax: {py.name}")

    for js in [
        ROOT / "src/js/math-renderer.js",
        ROOT / "src/js/diagram-renderer.js",
        ROOT / "src/js/theme-studio.js",
        ROOT / "src/js/note-viewer.js",
    ]:
        check_balance(js)

    math_js = (ROOT / "src/js/math-renderer.js").read_text(encoding="utf-8")
    assert "window.katex" in math_js and "\\frac{" in math_js and "\\sqrt{" in math_js
    print("[ok] Offline math renderer + local KaTeX bridge verified")

    ts_js = (ROOT / "src/js/theme-studio.js").read_text(encoding="utf-8")
    for preset in ["obsidian_ink", "warm_paper", "matcha_studio", "amoled_pitch", "nord_slate", "high_contrast"]:
        assert preset in ts_js, f"Missing theme preset: {preset}"
    print("[ok] All 6 post-install Theme Studio presets verified")

    viewer_js = (ROOT / "src/js/note-viewer.js").read_text(encoding="utf-8")
    for feat in ["openBoxOverlayModal", "openTermPopover", "renderPersonalInterleaved", "renderSmartSections", "renderNextClassChecklist"]:
        assert feat in viewer_js, f"Missing viewer feature: {feat}"
    print("[ok] Interactive Note Viewer features verified")

    print("\nAll Phase 6 automated checks passed.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
