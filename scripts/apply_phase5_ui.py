#!/usr/bin/env python3
"""Idempotently wires the Phase 5 Note Builder, Auto-Checkpoint & Study Dictionary view
into `src/index.html` and `src/js/app.js`."""

from __future__ import annotations

import argparse
from pathlib import Path

BUILDER_NAV_BTN = (
    '        <button class="nav-btn" data-view="builder" type="button">\n'
    '          <span class="nav-icon" aria-hidden="true">&#9889;</span>\n'
    '          <span class="nav-label">Builder</span>\n'
    '        </button>\n'
)

BUILDER_VIEW_HTML = """
      <!-- VIEW: PHASE 5 AI NOTE BUILDER, 10-15 MIN CHECKPOINTS & STUDY DICTIONARY -->
      <section id="view-builder" class="view">
        <div class="grid-two">
          <form id="openrouter-form" class="card form-grid">
            <h3>OpenRouter BYO-Key (Zero-Hallucination Grounded)</h3>
            <p class="muted small">Uses <code>openrouter/free</code> by default (auto-routes to free vision &amp; structured-output models). Key stays strictly on this device.</p>

            <label class="field" style="grid-column: 1 / -1;">
              <span>OpenRouter API Key</span>
              <input type="password" id="or-api-key" placeholder="sk-or-v1-... (optional for offline deterministic mode)" />
            </label>

            <label class="field">
              <span>Model Slug</span>
              <input type="text" id="or-model" value="openrouter/free" />
            </label>

            <label class="field">
              <span>Checkpoint Interval (min)</span>
              <input type="number" id="or-checkpoint-min" min="5" max="30" value="12" />
            </label>

            <label class="field" style="grid-column: 1 / -1;">
              <span>API Base URL</span>
              <input type="url" id="or-base-url" value="https://openrouter.ai/api/v1" />
            </label>

            <label class="small" style="grid-column: 1 / -1; display:flex; align-items:center; gap:0.5rem;">
              <input type="checkbox" id="or-send-images" checked />
              Send compressed board WebP images alongside subtitles (multimodal vision)
            </label>

            <div class="form-actions">
              <button class="secondary-btn" type="submit">Save OpenRouter Config</button>
            </div>
          </form>

          <article class="card form-grid">
            <h3>Build Smart &amp; Personal <code>.snote</code> Packages</h3>
            <p class="muted small" id="pipe-cp-status">Outputs source-locked <code>.snote</code> ZIPs with <code>fallback.pdf</code> and <code>index.html</code> backup.</p>

            <label class="field" style="grid-column: 1 / -1;">
              <span>Session Folder Path (leave blank for offline demo build)</span>
              <input type="text" id="pipe-session-dir" placeholder="recordings_tmp/sess_..." />
            </label>

            <label class="field">
              <span>Notes Mode</span>
              <select id="pipe-mode">
                <option value="both" selected>Both Smart &amp; Personal .snote</option>
                <option value="smart">Smart Notes Only (Long Theory)</option>
                <option value="personal">Personal Notes Only (Short + Interleaved Pages)</option>
              </select>
            </label>

            <label class="field">
              <span>Learning Policy</span>
              <select id="pipe-learning-policy">
                <option value="offline_app_only">Offline Immutable (app learns globally)</option>
                <option value="cloud_sync_mutable">Cloud-Ready (mutable learning)</option>
              </select>
            </label>

            <label class="field"><span>Fallback Batch</span><input type="text" id="pipe-batch" placeholder="Pre-Aarambh 9th" /></label>
            <label class="field"><span>Class No.</span><input type="number" id="pipe-class-no" min="1" placeholder="4" /></label>
            <label class="field"><span>Subject</span><input type="text" id="pipe-subject" placeholder="Physics" /></label>
            <label class="field"><span>Topic</span><input type="text" id="pipe-topic" placeholder="Work-Energy Theorem" /></label>
            <label class="field" style="grid-column: 1 / -1;"><span>Teacher</span><input type="text" id="pipe-teacher" placeholder="Instructor Name" /></label>

            <label class="small" style="grid-column: 1 / -1; display:flex; align-items:center; gap:0.5rem;">
              <input type="checkbox" id="pipe-use-ai" checked />
              Use OpenRouter AI when key is present (uncheck for instant offline deterministic build)
            </label>

            <div class="form-actions">
              <button id="pipe-build-btn" class="primary-btn" type="button">Build .snote Package(s) Now</button>
              <button id="pipe-checkpoint-toggle" class="secondary-btn" type="button">Start Auto-Checkpoint (10–15 min)</button>
            </div>
          </article>
        </div>

        <article class="card">
          <h3>Generated <code>.snote</code> Packages</h3>
          <div id="pipe-output-list" class="timeline-list">
            <p class="muted small">Click "Build .snote Package(s) Now" to generate Smart and Personal notes.</p>
          </div>
        </article>

        <article class="card">
          <div class="card-header">
            <h3>Persistent Study Dictionary (Zero Redundant AI Lookups)</h3>
            <span id="dict-count-badge" class="badge badge-outline">0 cached term(s)</span>
          </div>
          <form id="dict-add-form" class="form-grid" style="margin-bottom:0.9rem;">
            <label class="field"><span>Term</span><input type="text" id="dict-term" placeholder="e.g., Snell's Law" required /></label>
            <label class="field"><span>Subject</span><input type="text" id="dict-subject" placeholder="Physics" /></label>
            <label class="field" style="grid-column: 1 / -1;"><span>Base Definition</span><input type="text" id="dict-def" placeholder="Cached base definition reused across lectures" required /></label>
            <label class="field" style="grid-column: 1 / -1;"><span>Short Summary / Formula</span><input type="text" id="dict-short" placeholder="n1 sin(theta1) = n2 sin(theta2)" /></label>
            <div class="form-actions"><button class="secondary-btn" type="submit">Add to Study Dictionary</button></div>
          </form>
          <div id="dict-list" class="timeline-list"></div>
        </article>
      </section>
"""


def patch_index_html(root: Path) -> None:
    p = root / "src/index.html"
    raw = p.read_text(encoding="utf-8")
    if "view-builder" in raw:
        print("[skip] src/index.html already includes Phase 5 Builder view.")
        return

    raw = raw.replace(
        '        <button class="nav-btn" data-view="inspector" type="button">',
        BUILDER_NAV_BTN + '        <button class="nav-btn" data-view="inspector" type="button">',
        1,
    )
    raw = raw.replace(
        "      <!-- VIEW 2: PACKAGE INSPECTOR -->",
        BUILDER_VIEW_HTML + "\n      <!-- VIEW 2: PACKAGE INSPECTOR -->",
        1,
    )
    p.write_text(raw, encoding="utf-8", newline="\n")
    print("[ok] Patched src/index.html with Phase 5 Builder view.")


def patch_app_js(root: Path) -> None:
    p = root / "src/js/app.js"
    raw = p.read_text(encoding="utf-8")
    if "initPipelineUi" in raw:
        print("[skip] src/js/app.js already wired for Phase 5 Builder.")
        return

    raw = raw.replace(
        'import { initSubtitlesUi } from "./subtitle-player.js";\n',
        'import { initSubtitlesUi } from "./subtitle-player.js";\n'
        'import { initPipelineUi } from "./pipeline-ui.js";\n',
        1,
    )
    raw = raw.replace(
        '  subtitles: ["Subtitles & STT", "Hinglish STT, local speaker/[Overlap] diarization & Live/Recorded Auto-Sync player."],\n',
        '  subtitles: ["Subtitles & STT", "Hinglish STT, local speaker/[Overlap] diarization & Live/Recorded Auto-Sync player."],\n'
        '  builder: ["AI Note Builder", "Source-locked Smart & Personal .snote generator, 10–15 min checkpoints & Study Dictionary."],\n',
        1,
    )
    raw = raw.replace(
        '  { phase: "Phase 5", title: "Post-Class & 10-15 Min Checkpoint AI Pipeline (Source-Locked Smart + Personal .snote Builder, Study Dictionary, Fallback PDF)", status: "Planned" },',
        '  { phase: "Phase 5", title: "Post-Class & 10-15 Min Checkpoint AI Pipeline (Source-Locked Smart + Personal .snote Builder, Study Dictionary, Fallback PDF)", status: "Done" },',
        1,
    )
    raw = raw.replace(
        "  await initSubtitlesUi(showBanner);\n",
        "  await initSubtitlesUi(showBanner);\n  await initPipelineUi(showBanner, loadSettings);\n",
        1,
    )
    p.write_text(raw, encoding="utf-8", newline="\n")
    print("[ok] Patched src/js/app.js with Phase 5 Builder controller.")


def main() -> int:
    parser = argparse.ArgumentParser(description="Apply Phase 5 UI patches.")
    parser.add_argument("--repo-root", type=Path, default=Path(__file__).resolve().parent.parent)
    args = parser.parse_args()
    patch_index_html(args.repo_root)
    patch_app_js(args.repo_root)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
