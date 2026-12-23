#!/usr/bin/env python3
"""Idempotently wires Phase 8 Built-in Obsidian Studio, Local/Global Knowledge Graphs,
and Multi-Provider Per-Task/Per-Subject AI Router into `src/index.html`, `src/js/app.js`,
and `src/js/pipeline-ui.js`."""

from __future__ import annotations

import argparse
from pathlib import Path

P8_CSS_LINK = '  <link rel="stylesheet" href="styles/obsidian-graph.css" />\n'

P8_NAV_BTNS = (
    '        <button class="nav-btn" data-view="obsidian" type="button">\n'
    '          <span class="nav-icon" aria-hidden="true">&#128221;</span>\n'
    '          <span class="nav-label">Obsidian</span>\n'
    '        </button>\n'
    '        <button class="nav-btn" data-view="graph" type="button">\n'
    '          <span class="nav-icon" aria-hidden="true">&#128376;</span>\n'
    '          <span class="nav-label">Graph</span>\n'
    '        </button>\n'
)

P8_VIEWS_HTML = """
      <!-- VIEW: PHASE 8 BUILT-IN OBSIDIAN STUDIO -->
      <section id="view-obsidian" class="view">
        <article class="card">
          <div class="card-header">
            <h3>Built-in Obsidian Markdown Studio (<code>[[Wikilinks]]</code>, Callouts &amp; Math)</h3>
            <div class="capture-controls">
              <button id="obs-new-btn" class="ghost-btn small" type="button">New .md Note</button>
              <button id="obs-export-snote-btn" class="secondary-btn small" type="button">Convert Open .snote &rarr; .md</button>
              <button id="obs-save-btn" class="primary-btn small" type="button">Save Note</button>
            </div>
          </div>

          <div class="obs-layout">
            <aside>
              <div class="small muted" style="margin-bottom:0.45rem;">Vault Notes (<code>vault/*.md</code>)</div>
              <div id="obs-notes-list" class="obs-sidebar-list"></div>
            </aside>

            <div>
              <label class="field" style="margin-bottom:0.65rem;">
                <span>Note Slug / Filename</span>
                <input type="text" id="obs-slug-input" placeholder="e.g., work-energy-theorem" />
              </label>

              <div class="obs-split">
                <textarea id="obs-editor" class="obs-textarea" placeholder="# Title&#10;&#10;Write Obsidian Markdown with [[Wikilinks]], > [!tip] callouts, #tags, and $$LaTeX$$..."></textarea>
                <div id="obs-preview" class="obs-preview-pane"></div>
              </div>

              <div style="margin-top:0.75rem;">
                <span class="small muted">Incoming Backlinks: </span>
                <span id="obs-backlinks"></span>
              </div>
            </div>
          </div>
        </article>
      </section>

      <!-- VIEW: PHASE 8 LOCAL & GLOBAL KNOWLEDGE GRAPH -->
      <section id="view-graph" class="view">
        <article class="card">
          <div class="card-header">
            <h3>Interactive Knowledge Graph (Local &amp; Global)</h3>
            <div class="tab-pills">
              <button id="graph-mode-global" class="pill is-active" type="button">Global Graph (All .snote + Vault)</button>
              <button id="graph-mode-local" class="pill" type="button">Local Graph (Current .snote)</button>
              <button id="graph-refresh-btn" class="ghost-btn small" type="button">Refresh</button>
            </div>
          </div>

          <div class="sub-toolbar" style="margin-top:0;margin-bottom:0.75rem;">
            <input type="search" id="graph-filter-input" placeholder="Filter nodes by topic, tag, or subject..." style="flex:1;min-width:180px;padding:0.45rem 0.7rem;border-radius:8px;border:1px solid var(--border);background:var(--bg);color:var(--text);" />
            <label class="small muted">Zoom <input id="graph-zoom" type="range" min="0.5" max="2.0" step="0.1" value="1.0" /></label>
            <span class="small muted">Nodes: <strong id="graph-stat-nodes">0</strong> · Edges: <strong id="graph-stat-edges">0</strong></span>
          </div>

          <div class="graph-stage">
            <canvas id="graph-canvas" width="960" height="500"></canvas>
          </div>
          <p id="graph-selected-info" class="muted small" style="margin-top:0.55rem;">Drag any node to rearrange. Colors: Blue = .snote, Green = Obsidian .md, Yellow = #tag, Purple = Subject.</p>
        </article>
      </section>
"""

AI_ROUTER_CARD_HTML = """
        <article class="card" id="ai-router-card">
          <div class="card-header">
            <h3>Multi-Provider AI Model Router (Per-Task &amp; Per-Subject)</h3>
            <button id="air-save-all-btn" class="primary-btn small" type="button">Save All Providers &amp; Task Routes</button>
          </div>
          <p class="muted small">Plug in any provider (OpenRouter, Google Gemini, Groq, DeepSeek, Qwen/DashScope, Moonshot Kimi, Zhipu GLM, SiliconFlow, or Custom Local URL) and assign different models for every task and every subject/track.</p>

          <h4 style="margin:0.8rem 0 0.45rem;">1. Providers &amp; API Keys (Stored Locally Only)</h4>
          <div id="air-providers-list" class="air-providers-grid"></div>

          <h4 style="margin:0.9rem 0 0.45rem;">2. Per-Task Model Assignment</h4>
          <div id="air-task-routes" class="timeline-list"></div>

          <h4 style="margin:1rem 0 0.45rem;">3. Subject &amp; Exam-Track Overrides (Physics, Chem, JEE, Olympiad Maths/Physics, etc.)</h4>
          <form id="air-subj-form" class="form-grid" style="margin-bottom:0.75rem;">
            <label class="field">
              <span>Subject / Track</span>
              <input type="text" id="air-subj-name" list="air-subj-presets" placeholder="e.g., Olympiad Maths, Chemistry, Formal JEE" required />
              <datalist id="air-subj-presets"></datalist>
            </label>
            <label class="field">
              <span>Scope</span>
              <select id="air-subj-task-scope"></select>
            </label>
            <label class="field">
              <span>Provider</span>
              <select id="air-subj-prov"></select>
            </label>
            <label class="field">
              <span>Model ID</span>
              <input type="text" id="air-subj-model" placeholder="e.g., deepseek-v4-pro, qwen3.7-plus, gemini-2.5-pro" />
            </label>
            <div class="form-actions">
              <button class="secondary-btn" type="submit">Add / Update Subject Override</button>
            </div>
          </form>
          <div id="air-subject-routes" class="timeline-list"></div>

          <div class="sub-toolbar" style="margin-top:0.85rem;padding-top:0.7rem;border-top:1px solid var(--border);">
            <span class="small muted">Route Tester:</span>
            <select id="air-test-task"></select>
            <select id="air-test-subj"></select>
            <code id="air-test-out" class="small"></code>
          </div>
        </article>
"""


def patch_index_html(root: Path) -> None:
    p = root / "src/index.html"
    raw = p.read_text(encoding="utf-8")
    if "view-obsidian" in raw:
        print("[skip] src/index.html already includes Phase 8 Obsidian, Graph & AI Router.")
        return

    anchor_css = '  <link rel="stylesheet" href="styles/search.css" />\n'
    if anchor_css in raw:
        raw = raw.replace(anchor_css, anchor_css + P8_CSS_LINK, 1)
    else:
        raw = raw.replace(
            '  <link rel="stylesheet" href="styles/main.css" />\n',
            '  <link rel="stylesheet" href="styles/main.css" />\n' + P8_CSS_LINK,
            1,
        )

    raw = raw.replace(
        '        <button class="nav-btn" data-view="inspector" type="button">',
        P8_NAV_BTNS + '        <button class="nav-btn" data-view="inspector" type="button">',
        1,
    )
    raw = raw.replace(
        "      <!-- VIEW 2: PACKAGE INSPECTOR -->",
        P8_VIEWS_HTML + "\n      <!-- VIEW 2: PACKAGE INSPECTOR -->",
        1,
    )
    # Insert Multi-Provider AI Router card inside Builder view
    raw = raw.replace(
        '      <!-- VIEW: PHASE 5 AI NOTE BUILDER, 10-15 MIN CHECKPOINTS & STUDY DICTIONARY -->\n      <section id="view-builder" class="view">',
        '      <!-- VIEW: PHASE 5 AI NOTE BUILDER, 10-15 MIN CHECKPOINTS & STUDY DICTIONARY -->\n      <section id="view-builder" class="view">' + AI_ROUTER_CARD_HTML,
        1,
    )
    p.write_text(raw, encoding="utf-8", newline="\n")
    print("[ok] Patched src/index.html with Phase 8 Obsidian Studio, Graph & AI Router.")


def patch_app_js(root: Path) -> None:
    p = root / "src/js/app.js"
    raw = p.read_text(encoding="utf-8")
    if "initObsidianStudioUi" in raw:
        print("[skip] src/js/app.js already wired for Phase 8.")
        return

    raw = raw.replace(
        'import { initSearchUi, notifySearchOfOpenedNote } from "./search-ui.js";\n',
        'import { initSearchUi, notifySearchOfOpenedNote } from "./search-ui.js";\n'
        'import { initAiRouterUi } from "./ai-router-ui.js";\n'
        'import { initObsidianStudioUi, setActiveSnoteForObsidianExport } from "./obsidian-editor.js";\n'
        'import { initGraphViewUi, setActiveSnoteForGraph } from "./graph-view.js";\n',
        1,
    )
    raw = raw.replace(
        '  search: ["Hybrid Search & RAG", "Offline BM25 + Factual Multi-Tags + Local Vector + Auto-Learning across 100s of .snote files."],\n',
        '  search: ["Hybrid Search & RAG", "Offline BM25 + Factual Multi-Tags + Local Vector + Auto-Learning across 100s of .snote files."],\n'
        '  obsidian: ["Obsidian Studio", "Built-in Markdown editor with [[wikilinks]], backlinks, callouts, math & .snote conversion."],\n'
        '  graph: ["Knowledge Graph", "Interactive Local (single .snote) & Global (all .snote + vault) concept graph."],\n',
        1,
    )
    raw = raw.replace(
        '  { phase: "Phase 8", title: "Local + Global Obsidian-Style Knowledge Graphs, Packaging Polish, F-Droid Audit & Final Release", status: "Planned" },',
        '  { phase: "Phase 8", title: "Built-in Obsidian Studio, Local + Global Knowledge Graphs, Multi-Provider AI Router, F-Droid Metadata & v1.0.0 Release", status: "Done" },',
        1,
    )
    raw = raw.replace(
        '  await renderNoteInReader(preview);\n',
        '  await renderNoteInReader(preview);\n  setActiveSnoteForObsidianExport(preview);\n  setActiveSnoteForGraph(preview);\n',
        1,
    )
    raw = raw.replace(
        "  await initSearchUi(showBanner, switchView);\n",
        "  await initSearchUi(showBanner, switchView);\n  initAiRouterUi(showBanner);\n  await initObsidianStudioUi(showBanner);\n  await initGraphViewUi(showBanner);\n",
        1,
    )
    p.write_text(raw, encoding="utf-8", newline="\n")
    print("[ok] Patched src/js/app.js with Phase 8 Obsidian Studio, Graph & AI Router.")


def patch_pipeline_ui(root: Path) -> None:
    p = root / "src/js/pipeline-ui.js"
    raw = p.read_text(encoding="utf-8")
    if "hasConfiguredRouteForBuild" in raw:
        return
    raw = raw.replace(
        "  generateNotesViaOpenRouter,\n",
        "  generateNotesViaOpenRouter,\n  hasConfiguredRouteForBuild,\n",
        1,
    )
    raw = raw.replace(
        "if (useAi && orCfg.api_key) {",
        "if (useAi && hasConfiguredRouteForBuild(mode, meta.subject)) {",
        1,
    )
    raw = raw.replace(
        "        config: orCfg,\n      });",
        "        config: orCfg,\n        subjectTrack: meta.subject,\n      });",
        1,
    )
    p.write_text(raw, encoding="utf-8", newline="\n")
    print("[ok] Updated src/js/pipeline-ui.js to route via Multi-Provider AI Router.")


def main() -> int:
    parser = argparse.ArgumentParser(description="Apply Phase 8 UI patches.")
    parser.add_argument("--repo-root", type=Path, default=Path(__file__).resolve().parent.parent)
    args = parser.parse_args()
    patch_index_html(args.repo_root)
    patch_app_js(args.repo_root)
    patch_pipeline_ui(args.repo_root)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
