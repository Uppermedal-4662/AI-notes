#!/usr/bin/env python3
"""Idempotently wires the Phase 3 Page Detector view into `src/index.html` and `src/js/app.js`.

Usage:
    python3 scripts/apply_phase3_ui.py [--repo-root .]
"""

from __future__ import annotations

import argparse
from pathlib import Path

DETECTOR_CSS_LINK = '  <link rel="stylesheet" href="styles/detector.css" />\n'

DETECTOR_NAV_BTN = (
    '        <button class="nav-btn" data-view="detector" type="button">\n'
    '          <span class="nav-icon" aria-hidden="true">&#128444;</span>\n'
    '          <span class="nav-label">Pages</span>\n'
    '        </button>\n'
)

DETECTOR_VIEW_HTML = """
      <!-- VIEW: PHASE 3 PAGE-CHANGE DETECTOR & ROI EDITOR -->
      <section id="view-detector" class="view">
        <article class="card">
          <div class="card-header">
            <h3>Page-Number ROI Crop Box</h3>
            <button id="det-load-frame-btn" class="secondary-btn" type="button">Load Frame #1 from Session</button>
          </div>
          <p class="muted small">Drag over the bottom/corner where your teacher's slide number appears. Local 5x7 digit matching runs privately on CPU with zero heavy OCR bloat.</p>
          <div class="roi-stage">
            <canvas id="roi-canvas" width="640" height="360"></canvas>
          </div>
          <div class="roi-coords">
            <span>ROI Box: <code id="roi-readout">x=0.86, y=0.90, w=0.12, h=0.08</code></span>
          </div>
        </article>

        <form id="detector-form" class="card form-grid">
          <h3>Run Local Page Detection &amp; WebP Compression</h3>
          <p class="muted small">Filters accidental flips via debounce, merges <code>5 &rarr; 6 &rarr; 5</code> and visual dHash swap-backs, and saves final clean <code>pages/pXX.webp</code> slides.</p>

          <label class="field" style="grid-column: 1 / -1;">
            <span>Capture Session Folder Path</span>
            <input type="text" id="det-session-dir" placeholder="Paste recordings_tmp/sess_... path (leave blank for browser dry-run)" />
          </label>

          <label class="field">
            <span>Accidental Flip Debounce (seconds)</span>
            <input type="number" id="det-debounce" min="0" max="15" value="4" />
          </label>

          <label class="field">
            <span>Rolling Buffer Size (frames @ 1 fps)</span>
            <input type="number" id="det-buffer" min="2" max="30" value="10" />
          </label>

          <label class="field">
            <span>New Page dHash Threshold (bits / 64)</span>
            <input type="number" id="det-flip-hash" min="4" max="32" value="14" />
          </label>

          <label class="field">
            <span>Swap-Back Revisit dHash Threshold (bits / 64)</span>
            <input type="number" id="det-revisit-hash" min="1" max="20" value="8" />
          </label>

          <div class="form-actions">
            <button class="primary-btn" type="submit">Analyze Session &amp; Build Page Timeline</button>
          </div>
        </form>

        <article id="det-results" class="card" hidden>
          <h3>Detected Page Timeline</h3>
          <div class="stat-strip">
            <div class="stat-box"><div class="stat-val" id="det-stat-frames">0</div><div class="stat-lbl">Frames Analyzed</div></div>
            <div class="stat-box"><div class="stat-val" id="det-stat-pages">0</div><div class="stat-lbl">Unique Pages</div></div>
            <div class="stat-box"><div class="stat-val" id="det-stat-debounced">0</div><div class="stat-lbl">Accidental Flips Ignored</div></div>
            <div class="stat-box"><div class="stat-val" id="det-stat-merges">0</div><div class="stat-lbl">Revisit Merges</div></div>
          </div>
          <h4 style="margin:1rem 0 0.25rem;">Timestamp Spans (for Phase 4 Subtitles)</h4>
          <div id="det-spans-list" class="timeline-list"></div>
          <h4 style="margin:1rem 0 0.25rem;">Compressed Final Board Pages (WebP)</h4>
          <div id="det-pages-list" class="timeline-list"></div>
        </article>
      </section>
"""


def patch_index_html(root: Path) -> None:
    p = root / "src/index.html"
    raw = p.read_text(encoding="utf-8")
    if "view-detector" in raw:
        print("[skip] src/index.html already includes Phase 3 Page Detector view.")
        return

    anchor_css = '  <link rel="stylesheet" href="styles/capture.css" />\n'
    if anchor_css in raw:
        raw = raw.replace(anchor_css, anchor_css + DETECTOR_CSS_LINK, 1)
    else:
        raw = raw.replace(
            '  <link rel="stylesheet" href="styles/main.css" />\n',
            '  <link rel="stylesheet" href="styles/main.css" />\n' + DETECTOR_CSS_LINK,
            1,
        )

    raw = raw.replace(
        '        <button class="nav-btn" data-view="inspector" type="button">',
        DETECTOR_NAV_BTN + '        <button class="nav-btn" data-view="inspector" type="button">',
        1,
    )
    raw = raw.replace(
        "      <!-- VIEW 2: PACKAGE INSPECTOR -->",
        DETECTOR_VIEW_HTML + "\n      <!-- VIEW 2: PACKAGE INSPECTOR -->",
        1,
    )
    p.write_text(raw, encoding="utf-8", newline="\n")
    print("[ok] Patched src/index.html with Phase 3 Page Detector view.")


def patch_app_js(root: Path) -> None:
    p = root / "src/js/app.js"
    raw = p.read_text(encoding="utf-8")
    if "initDetectorUi" in raw:
        print("[skip] src/js/app.js already wired for Phase 3 Page Detector.")
        return

    raw = raw.replace(
        'import { initCaptureUi } from "./capture-ui.js";\n',
        'import { initCaptureUi } from "./capture-ui.js";\n'
        'import { initDetectorUi } from "./detector-ui.js";\n',
        1,
    )
    raw = raw.replace(
        '  capture: ["Live Capture", "OS-level screen & playback audio capture with independent pause controls."],\n',
        '  capture: ["Live Capture", "OS-level screen & playback audio capture with independent pause controls."],\n'
        '  detector: ["Page Detector", "Local board color diff, ROI page-number reading, swap-back merging & WebP compression."],\n',
        1,
    )
    raw = raw.replace(
        '  { phase: "Phase 3", title: "Intelligent Page-Change Detector (base color diff, page-number ROI OCR, perceptual hash swap-back, rolling 10s buffer + WebP compression)", status: "Planned" },',
        '  { phase: "Phase 3", title: "Intelligent Page-Change Detector (base color diff, page-number ROI OCR, perceptual hash swap-back, rolling 10s buffer + WebP compression)", status: "Done" },',
        1,
    )
    raw = raw.replace(
        "  await initCaptureUi(showBanner, loadSettings);\n",
        "  await initCaptureUi(showBanner, loadSettings);\n  await initDetectorUi(showBanner);\n",
        1,
    )
    p.write_text(raw, encoding="utf-8", newline="\n")
    print("[ok] Patched src/js/app.js with Phase 3 Page Detector controller.")


def main() -> int:
    parser = argparse.ArgumentParser(description="Apply Phase 3 UI patches.")
    parser.add_argument("--repo-root", type=Path, default=Path(__file__).resolve().parent.parent)
    args = parser.parse_args()
    patch_index_html(args.repo_root)
    patch_app_js(args.repo_root)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
