#!/usr/bin/env python3
"""Idempotently wires the Phase 2 Capture view into `src/index.html` and `src/js/app.js`
after extracting the Phase 2 delta over Phase 1.

Usage:
    python3 scripts/apply_phase2_ui.py [--repo-root .]
"""

from __future__ import annotations

import argparse
from pathlib import Path

CAPTURE_CSS_LINK = '  <link rel="stylesheet" href="styles/capture.css" />\n'

CAPTURE_NAV_BTN = (
    '        <button class="nav-btn" data-view="capture" type="button">\n'
    '          <span class="nav-icon" aria-hidden="true">&#9210;</span>\n'
    '          <span class="nav-label">Capture</span>\n'
    '        </button>\n'
)

CAPTURE_VIEW_HTML = """
      <!-- VIEW: PHASE 2 OS-LEVEL CAPTURE -->
      <section id="view-capture" class="view">
        <article class="card hero-card">
          <div class="card-header">
            <div>
              <span id="cap-state-badge" class="badge badge-outline">Idle</span>
              <h3 style="margin-top:0.35rem;">Live Lecture Capture Controls</h3>
            </div>
            <div class="capture-controls">
              <button id="cap-pause-video-btn" class="secondary-btn" type="button" disabled>Pause Video</button>
              <button id="cap-pause-audio-btn" class="secondary-btn" type="button" disabled>Pause Audio</button>
              <button id="cap-pause-both-btn" class="secondary-btn" type="button" disabled>Pause Both</button>
              <button id="cap-mark-page-btn" class="ghost-btn" type="button" disabled>Mark Page Flip (Ctrl+Shift+M)</button>
              <button id="cap-stop-btn" class="danger-btn" type="button" disabled>Stop Session</button>
            </div>
          </div>

          <div class="stat-strip">
            <div class="stat-box"><div class="stat-val" id="cap-elapsed">0:00</div><div class="stat-lbl">Elapsed</div></div>
            <div class="stat-box"><div class="stat-val" id="cap-frames">0</div><div class="stat-lbl">Frames Saved (1 fps)</div></div>
            <div class="stat-box"><div class="stat-val" id="cap-audio">0</div><div class="stat-lbl">16 kHz WAV Chunks</div></div>
            <div class="stat-box"><div class="stat-val" id="cap-marks">0</div><div class="stat-lbl">Manual Page Marks</div></div>
          </div>
          <p class="muted small">Backend: <code id="cap-backend">—</code> · Session: <code id="cap-session-dir">—</code></p>
        </article>

        <form id="capture-form" class="card form-grid">
          <h3>New Lecture Session Metadata</h3>
          <p class="muted small">Works with any unencrypted live or recorded browser class. Pause Video when switching windows; Pause Audio during incoming calls.</p>

          <label class="field" style="grid-column: 1 / -1;">
            <span>Capture Target (Monitor / Browser Window / Android Screen)</span>
            <div class="target-row">
              <select id="cap-target"></select>
              <button id="cap-refresh-targets" class="ghost-btn" type="button">Refresh</button>
            </div>
          </label>

          <label class="field">
            <span>Batch Name</span>
            <input type="text" id="cap-batch" placeholder="e.g., Pre-Aarambh 9th" required />
          </label>

          <label class="field">
            <span>Class Number</span>
            <input type="number" id="cap-class-no" min="1" placeholder="e.g., 12" />
          </label>

          <label class="field">
            <span>Subject</span>
            <input type="text" id="cap-subject" placeholder="e.g., Physics" required />
          </label>

          <label class="field">
            <span>Lecture Topic / Title</span>
            <input type="text" id="cap-topic" placeholder="e.g., Work-Energy Theorem" required />
          </label>

          <label class="field">
            <span>Teacher Name</span>
            <input type="text" id="cap-teacher" placeholder="e.g., Instructor Name" required />
          </label>

          <label class="field">
            <span>Class Date</span>
            <input type="date" id="cap-date" required />
          </label>

          <label class="field">
            <span>Platform Label</span>
            <input type="text" id="cap-platform" placeholder="e.g., Browser Live Class" />
          </label>

          <label class="field">
            <span>Audio Chunk Length (seconds)</span>
            <input type="number" id="cap-chunk-sec" min="5" max="60" value="15" />
          </label>

          <div class="form-actions">
            <button id="cap-start-btn" class="primary-btn" type="submit">Start OS Capture</button>
          </div>
        </form>
      </section>
"""


def patch_index_html(root: Path) -> None:
    p = root / "src/index.html"
    raw = p.read_text(encoding="utf-8")
    if "view-capture" in raw:
        print("[skip] src/index.html already includes Phase 2 Capture view.")
        return

    assert 'styles/main.css' in raw, "Expected styles/main.css link in index.html"
    raw = raw.replace(
        '  <link rel="stylesheet" href="styles/main.css" />\n',
        '  <link rel="stylesheet" href="styles/main.css" />\n' + CAPTURE_CSS_LINK,
        1,
    )
    raw = raw.replace(
        '        <button class="nav-btn" data-view="inspector" type="button">',
        CAPTURE_NAV_BTN + '        <button class="nav-btn" data-view="inspector" type="button">',
        1,
    )
    raw = raw.replace(
        "      <!-- VIEW 2: PACKAGE INSPECTOR -->",
        CAPTURE_VIEW_HTML + "\n      <!-- VIEW 2: PACKAGE INSPECTOR -->",
        1,
    )
    p.write_text(raw, encoding="utf-8", newline="\n")
    print("[ok] Patched src/index.html with Phase 2 Capture view.")


def patch_app_js(root: Path) -> None:
    p = root / "src/js/app.js"
    raw = p.read_text(encoding="utf-8")
    if "initCaptureUi" in raw:
        print("[skip] src/js/app.js already wired for Phase 2 Capture.")
        return

    raw = raw.replace(
        'import { formatBytes, formatDisplayTitle, formatDuration } from "./snote-schema.js";\n',
        'import { formatBytes, formatDisplayTitle, formatDuration } from "./snote-schema.js";\n'
        'import { initCaptureUi } from "./capture-ui.js";\n',
        1,
    )
    raw = raw.replace(
        '  library: ["Library & .snote Loader", "Open any Smart or Personal .snote package directly offline."],\n',
        '  library: ["Library & .snote Loader", "Open any Smart or Personal .snote package directly offline."],\n'
        '  capture: ["Live Capture", "OS-level screen & playback audio capture with independent pause controls."],\n',
        1,
    )
    raw = raw.replace(
        '  { phase: "Phase 2", title: "OS-Level Capture Engine (Windows Graphics Capture + WASAPI loopback; Android MediaProjection + AudioPlaybackCapture; independent audio/video pause)", status: "Planned" },',
        '  { phase: "Phase 2", title: "OS-Level Capture Engine (Windows Graphics Capture + WASAPI loopback; Android MediaProjection + AudioPlaybackCapture; independent audio/video pause)", status: "Done" },',
        1,
    )
    raw = raw.replace("    const done = idx === 0;", '    const done = item.status === "Done";', 1)
    raw = raw.replace(
        "  wireEvents();\n",
        "  wireEvents();\n  await initCaptureUi(showBanner, loadSettings);\n",
        1,
    )
    p.write_text(raw, encoding="utf-8", newline="\n")
    print("[ok] Patched src/js/app.js with Phase 2 Capture controller.")


def main() -> int:
    parser = argparse.ArgumentParser(description="Apply Phase 2 UI patches to Phase 1 files.")
    parser.add_argument("--repo-root", type=Path, default=Path(__file__).resolve().parent.parent)
    args = parser.parse_args()
    patch_index_html(args.repo_root)
    patch_app_js(args.repo_root)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
