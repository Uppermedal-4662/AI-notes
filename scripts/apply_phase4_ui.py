#!/usr/bin/env python3
"""Idempotently wires the Phase 4 Subtitles & Hinglish STT view into `src/index.html` and `src/js/app.js`."""

from __future__ import annotations

import argparse
from pathlib import Path

SUB_CSS_LINK = '  <link rel="stylesheet" href="styles/subtitles.css" />\n'

SUB_NAV_BTN = (
    '        <button class="nav-btn" data-view="subtitles" type="button">\n'
    '          <span class="nav-icon" aria-hidden="true">&#128172;</span>\n'
    '          <span class="nav-label">Subtitles</span>\n'
    '        </button>\n'
)

SUB_VIEW_HTML = """
      <!-- VIEW: PHASE 4 HINGLISH STT, DIARIZATION & SUBTITLE PLAYER -->
      <section id="view-subtitles" class="view">
        <article class="card">
          <div class="card-header">
            <h3>Live &amp; Recorded Subtitle Overlay Player</h3>
            <span id="sub-clock" class="muted small">0:00 (offset +0.0s)</span>
          </div>

          <div class="sub-overlay-bar" aria-live="polite">
            <div id="sub-overlay-meta" class="sub-overlay-meta">PAUSED</div>
            <div id="sub-overlay-text" class="sub-overlay-text">Load a .srt/.vtt file or run STT to display subtitles here.</div>
          </div>

          <div class="sub-toolbar">
            <button id="sub-yes-sync-btn" class="primary-btn" type="button">Yes — Auto-Sync Recorded Video</button>
            <button id="sub-start-now-btn" class="secondary-btn" type="button">Video Started Now (t=0)</button>
            <button id="sub-play-btn" class="secondary-btn" type="button">Play Subtitles</button>
            <button id="sub-nudge-back" class="ghost-btn" type="button">-0.5s</button>
            <button id="sub-nudge-fwd" class="ghost-btn" type="button">+0.5s</button>
            <select id="sub-speed" aria-label="Subtitle playback speed">
              <option value="0.75">0.75x</option>
              <option value="1" selected>1.0x</option>
              <option value="1.25">1.25x</option>
              <option value="1.5">1.5x</option>
              <option value="2">2.0x</option>
            </select>
            <label class="small muted">Size <input id="sub-font-size" type="range" min="14" max="30" value="18" /></label>
          </div>

          <div class="sub-toolbar">
            <select id="sub-saved-files" style="flex:1;min-width:180px;"></select>
            <button id="sub-load-saved-btn" class="secondary-btn" type="button">Load Saved</button>
            <input id="sub-file-input" type="file" accept=".srt,.vtt" hidden />
            <button id="sub-pick-file-btn" class="ghost-btn" type="button">Open .srt / .vtt File</button>
          </div>

          <div id="sub-cue-list" class="sub-cue-list"></div>
        </article>

        <div class="grid-two">
          <form id="stt-form" class="card form-grid">
            <h3>Hinglish STT Provider (BYO-Key, Stored Locally)</h3>
            <label class="field">
              <span>Provider</span>
              <select id="stt-provider">
                <option value="sarvam">Sarvam AI (saaras:v4 — Hinglish)</option>
                <option value="groq">Groq Whisper (whisper-large-v3-turbo)</option>
                <option value="custom">Custom OpenAI-Compatible Endpoint</option>
              </select>
            </label>
            <label class="field">
              <span>API Key (never committed)</span>
              <input type="password" id="stt-api-key" placeholder="Paste your API key" />
            </label>
            <label class="field">
              <span>Sarvam Output Mode</span>
              <select id="stt-sarvam-mode">
                <option value="translit">translit (Romanized Hinglish)</option>
                <option value="codemix">codemix (English + Native Script)</option>
                <option value="transcribe">transcribe (Original Script)</option>
                <option value="translate">translate (English)</option>
              </select>
            </label>
            <label class="field">
              <span>Groq / Whisper Model</span>
              <input type="text" id="stt-groq-model" value="whisper-large-v3-turbo" />
            </label>
            <label class="field" style="grid-column: 1 / -1;">
              <span>Custom Endpoint URL (if using local whisper.cpp)</span>
              <input type="url" id="stt-custom-url" placeholder="http://127.0.0.1:8081/v1/audio/transcriptions" />
            </label>
            <div class="form-actions">
              <button class="secondary-btn" type="submit">Save STT Config</button>
            </div>
          </form>

          <article class="card form-grid">
            <h3>Transcribe &amp; Diarize Capture Session</h3>
            <p class="muted small">Runs local CPU speaker diarization + <code>[Overlap]</code> detection, aligns cues to Phase 3 <code>page_timeline.json</code>, and exports standalone <code>.srt</code> + <code>.vtt</code>.</p>
            <label class="field" style="grid-column: 1 / -1;">
              <span>Capture Session Folder Path</span>
              <input type="text" id="sub-session-dir" placeholder="recordings_tmp/sess_... (blank for dry-run demo)" />
            </label>
            <label class="field">
              <span>Standalone Export File Name</span>
              <input type="text" id="sub-export-name" value="lecture_01_subtitles" />
            </label>
            <label class="field">
              <span>Audio Chunk Length (s)</span>
              <input type="number" id="sub-chunk-sec" min="5" max="30" value="15" />
            </label>
            <div class="form-actions">
              <button id="sub-run-pipeline-btn" class="primary-btn" type="button">Run Diarization + STT &amp; Export</button>
            </div>
          </article>
        </div>
      </section>
"""


def patch_index_html(root: Path) -> None:
    p = root / "src/index.html"
    raw = p.read_text(encoding="utf-8")
    if "view-subtitles" in raw:
        print("[skip] src/index.html already includes Phase 4 Subtitles view.")
        return

    anchor_css = '  <link rel="stylesheet" href="styles/detector.css" />\n'
    if anchor_css in raw:
        raw = raw.replace(anchor_css, anchor_css + SUB_CSS_LINK, 1)
    else:
        raw = raw.replace(
            '  <link rel="stylesheet" href="styles/main.css" />\n',
            '  <link rel="stylesheet" href="styles/main.css" />\n' + SUB_CSS_LINK,
            1,
        )

    raw = raw.replace(
        '        <button class="nav-btn" data-view="inspector" type="button">',
        SUB_NAV_BTN + '        <button class="nav-btn" data-view="inspector" type="button">',
        1,
    )
    raw = raw.replace(
        "      <!-- VIEW 2: PACKAGE INSPECTOR -->",
        SUB_VIEW_HTML + "\n      <!-- VIEW 2: PACKAGE INSPECTOR -->",
        1,
    )
    p.write_text(raw, encoding="utf-8", newline="\n")
    print("[ok] Patched src/index.html with Phase 4 Subtitles view.")


def patch_app_js(root: Path) -> None:
    p = root / "src/js/app.js"
    raw = p.read_text(encoding="utf-8")
    if "initSubtitlesUi" in raw:
        print("[skip] src/js/app.js already wired for Phase 4 Subtitles.")
        return

    raw = raw.replace(
        'import { initDetectorUi } from "./detector-ui.js";\n',
        'import { initDetectorUi } from "./detector-ui.js";\n'
        'import { initSubtitlesUi } from "./subtitle-player.js";\n',
        1,
    )
    raw = raw.replace(
        '  detector: ["Page Detector", "Local board color diff, ROI page-number reading, swap-back merging & WebP compression."],\n',
        '  detector: ["Page Detector", "Local board color diff, ROI page-number reading, swap-back merging & WebP compression."],\n'
        '  subtitles: ["Subtitles & STT", "Hinglish STT, local speaker/[Overlap] diarization & Live/Recorded Auto-Sync player."],\n',
        1,
    )
    raw = raw.replace(
        '  { phase: "Phase 4", title: "Hinglish STT, Multi-Speaker & [Overlap] Diarization + Standalone Subtitle Player (Live + Recorded Auto-Sync)", status: "Planned" },',
        '  { phase: "Phase 4", title: "Hinglish STT, Multi-Speaker & [Overlap] Diarization + Standalone Subtitle Player (Live + Recorded Auto-Sync)", status: "Done" },',
        1,
    )
    raw = raw.replace(
        "  await initDetectorUi(showBanner);\n",
        "  await initDetectorUi(showBanner);\n  await initSubtitlesUi(showBanner);\n",
        1,
    )
    p.write_text(raw, encoding="utf-8", newline="\n")
    print("[ok] Patched src/js/app.js with Phase 4 Subtitles controller.")


def main() -> int:
    parser = argparse.ArgumentParser(description="Apply Phase 4 UI patches.")
    parser.add_argument("--repo-root", type=Path, default=Path(__file__).resolve().parent.parent)
    args = parser.parse_args()
    patch_index_html(args.repo_root)
    patch_app_js(args.repo_root)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
