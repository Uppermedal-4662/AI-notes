#!/usr/bin/env python3
"""Idempotently wires Phase 6 Interactive Note Reader & Post-Install Theme Studio
into `src/index.html` and `src/js/app.js`."""

from __future__ import annotations

import argparse
from pathlib import Path

P6_CSS_LINKS = (
    '  <link rel="stylesheet" href="styles/viewer.css" />\n'
    '  <link rel="stylesheet" href="styles/theme-studio.css" />\n'
)

READER_NAV_BTN = (
    '        <button class="nav-btn" data-view="reader" type="button">\n'
    '          <span class="nav-icon" aria-hidden="true">&#128214;</span>\n'
    '          <span class="nav-label">Reader</span>\n'
    '        </button>\n'
)

READER_VIEW_HTML = """
      <!-- VIEW: PHASE 6 INTERACTIVE NOTE READER -->
      <section id="view-reader" class="view">
        <div id="reader-empty" class="card empty-state">
          <h3>No note open in Reader</h3>
          <p class="muted">Open any Smart or Personal <code>.snote</code> package from Library to read it with interactive math, dynamic bounding boxes, procedural diagrams, and click-to-define terms.</p>
        </div>

        <div id="reader-content" hidden>
          <article class="card hero-card">
            <div class="card-header">
              <div>
                <div class="badge-row">
                  <span id="reader-mode-badge" class="badge">Smart Notes</span>
                  <span id="reader-source-badge" class="badge badge-outline">Source-Locked</span>
                </div>
                <h2 id="reader-title" style="margin:0.2rem 0 0;">—</h2>
                <p id="reader-meta" class="muted small"></p>
              </div>
              <button id="reader-open-inspector-btn" class="ghost-btn small" type="button">Raw Inspector</button>
            </div>
          </article>
          <div id="reader-body" style="display:flex;flex-direction:column;gap:1rem;"></div>
        </div>
      </section>
"""

MODALS_HTML = """
  <!-- Phase 6 Dynamic Bounding-Box Overlay Modal -->
  <div id="box-modal" class="modal-backdrop" hidden>
    <div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="box-modal-title">
      <div class="card-header">
        <h3 id="box-modal-title">Board Slide</h3>
        <button id="box-modal-close" class="ghost-btn small" type="button">Close</button>
      </div>
      <div id="box-modal-stage"></div>
      <div id="box-modal-legend" class="chip-row" style="margin-top:0.75rem;"></div>
    </div>
  </div>

  <!-- Phase 6 Click-to-Define Study Dictionary Popover -->
  <div id="term-popover" class="term-popover" role="dialog" hidden>
    <div class="term-pop-head">
      <strong id="term-pop-title">Term</strong>
      <button id="term-pop-close" class="ghost-btn small" type="button">x</button>
    </div>
    <div id="term-pop-def" class="small"></div>
    <div id="term-pop-summary" class="small" style="margin-top:0.45rem;font-weight:600;" hidden></div>
    <div id="term-pop-context" class="muted small" style="margin-top:0.45rem;" hidden></div>
  </div>
"""

THEME_STUDIO_CARD = """
        <article class="card" id="theme-studio-card">
          <h3>Theme &amp; Layout Studio (Editable Anytime After Install)</h3>
          <p class="muted small">Customize colors, typography, spacing, and card radius directly on your Windows PC or Android phone—export or import JSON presets anytime.</p>

          <div id="ts-presets" class="preset-grid"></div>

          <div class="form-grid">
            <label class="color-field"><span>Background</span><input type="color" id="ts-bg" /></label>
            <label class="color-field"><span>Card Surface</span><input type="color" id="ts-surface" /></label>
            <label class="color-field"><span>Accent Color</span><input type="color" id="ts-accent" /></label>
            <label class="color-field"><span>Text Color</span><input type="color" id="ts-text" /></label>
            <label class="color-field"><span>Border Color</span><input type="color" id="ts-border" /></label>

            <label class="field">
              <span>Font Family</span>
              <select id="ts-font">
                <option value="clean">System Clean (Sans)</option>
                <option value="serif">Editorial Serif</option>
                <option value="mono">Technical Mono</option>
              </select>
            </label>

            <label class="field">
              <span>Base Font Size (<strong id="ts-font-size-val">15px</strong>)</span>
              <input type="range" id="ts-font-size" min="13" max="20" step="1" />
            </label>

            <label class="field">
              <span>Card Corner Radius (<strong id="ts-radius-val">12px</strong>)</span>
              <input type="range" id="ts-radius" min="0" max="20" step="1" />
            </label>

            <label class="field">
              <span>Content Width</span>
              <select id="ts-width">
                <option value="compact">Compact (860px)</option>
                <option value="balanced">Balanced (1120px)</option>
                <option value="wide">Wide (1440px)</option>
              </select>
            </label>

            <label class="field">
              <span>Layout Density</span>
              <select id="ts-density">
                <option value="comfortable">Comfortable</option>
                <option value="compact">Compact</option>
              </select>
            </label>

            <div class="form-actions">
              <button id="ts-export-btn" class="secondary-btn" type="button">Export Theme JSON</button>
              <input id="ts-import-input" type="file" accept=".json" hidden />
              <button id="ts-import-btn" class="ghost-btn" type="button">Import Theme JSON</button>
              <button id="ts-reset-btn" class="ghost-btn" type="button">Reset Default Theme</button>
            </div>
          </div>
        </article>
"""


def patch_index_html(root: Path) -> None:
    p = root / "src/index.html"
    raw = p.read_text(encoding="utf-8")
    if "view-reader" in raw:
        print("[skip] src/index.html already includes Phase 6 Reader & Theme Studio.")
        return

    anchor_css = '  <link rel="stylesheet" href="styles/subtitles.css" />\n'
    if anchor_css in raw:
        raw = raw.replace(anchor_css, anchor_css + P6_CSS_LINKS, 1)
    else:
        raw = raw.replace(
            '  <link rel="stylesheet" href="styles/main.css" />\n',
            '  <link rel="stylesheet" href="styles/main.css" />\n' + P6_CSS_LINKS,
            1,
        )

    raw = raw.replace(
        '        <button class="nav-btn" data-view="inspector" type="button">',
        READER_NAV_BTN + '        <button class="nav-btn" data-view="inspector" type="button">',
        1,
    )
    raw = raw.replace(
        "      <!-- VIEW 2: PACKAGE INSPECTOR -->",
        READER_VIEW_HTML + "\n      <!-- VIEW 2: PACKAGE INSPECTOR -->",
        1,
    )
    # Add button inside Inspector hero to jump to Interactive Reader
    raw = raw.replace(
        '<h2 id="pkg-display-title">—</h2>',
        '<div style="display:flex;justify-content:space-between;align-items:center;gap:.6rem;flex-wrap:wrap;"><h2 id="pkg-display-title">—</h2><button id="inspector-open-reader-btn" class="primary-btn small" type="button">Open in Interactive Reader</button></div>',
        1,
    )
    # Add Theme Studio card inside Settings view
    raw = raw.replace(
        '      <!-- VIEW 4: SETTINGS -->\n      <section id="view-settings" class="view">',
        '      <!-- VIEW 4: SETTINGS -->\n      <section id="view-settings" class="view">' + THEME_STUDIO_CARD,
        1,
    )
    # Append modals before closing body script
    raw = raw.replace(
        '  <script type="module" src="js/app.js"></script>',
        MODALS_HTML + '\n  <script type="module" src="js/app.js"></script>',
        1,
    )
    p.write_text(raw, encoding="utf-8", newline="\n")
    print("[ok] Patched src/index.html with Phase 6 Interactive Reader & Theme Studio.")


def patch_app_js(root: Path) -> None:
    p = root / "src/js/app.js"
    raw = p.read_text(encoding="utf-8")
    if "initNoteReaderUi" in raw:
        print("[skip] src/js/app.js already wired for Phase 6.")
        return

    raw = raw.replace(
        'import { initPipelineUi } from "./pipeline-ui.js";\n',
        'import { initPipelineUi } from "./pipeline-ui.js";\n'
        'import { initNoteReaderUi, renderNoteInReader } from "./note-viewer.js";\n'
        'import { initThemeStudio } from "./theme-studio.js";\n',
        1,
    )
    raw = raw.replace(
        '  builder: ["AI Note Builder", "Source-locked Smart & Personal .snote generator, 10–15 min checkpoints & Study Dictionary."],\n',
        '  builder: ["AI Note Builder", "Source-locked Smart & Personal .snote generator, 10–15 min checkpoints & Study Dictionary."],\n'
        '  reader: ["Note Reader", "Interactive Smart & Personal notes with math, bounding boxes, diagrams & click-to-define."],\n',
        1,
    )
    raw = raw.replace(
        '  { phase: "Phase 6", title: "Full Interactive Note Viewer (KaTeX, Manim-style Canvas/SVG diagrams, Click-to-Define Popovers, Dynamic Bounding-Box Overlays)", status: "Planned" },',
        '  { phase: "Phase 6", title: "Full Interactive Note Viewer (KaTeX/Offline Math, Manim-style Diagrams, Click-to-Define, Bounding Boxes & Theme Studio)", status: "Done" },',
        1,
    )
    raw = raw.replace(
        '  recordRecent(preview);\n  await renderPayloadEntry(activePayloadEntry);\n  switchView("inspector");',
        '  recordRecent(preview);\n  await renderPayloadEntry(activePayloadEntry);\n  await renderNoteInReader(preview);\n  switchView("reader");',
        1,
    )
    raw = raw.replace(
        "  await initPipelineUi(showBanner, loadSettings);\n",
        "  await initPipelineUi(showBanner, loadSettings);\n  initNoteReaderUi(switchView);\n  initThemeStudio(showBanner);\n",
        1,
    )
    p.write_text(raw, encoding="utf-8", newline="\n")
    print("[ok] Patched src/js/app.js with Phase 6 Reader & Theme Studio.")


def main() -> int:
    parser = argparse.ArgumentParser(description="Apply Phase 6 UI patches.")
    parser.add_argument("--repo-root", type=Path, default=Path(__file__).resolve().parent.parent)
    args = parser.parse_args()
    patch_index_html(args.repo_root)
    patch_app_js(args.repo_root)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
