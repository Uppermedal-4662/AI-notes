#!/usr/bin/env python3
"""Idempotently wires Phase 7 3-Layer Hybrid Search & RAG view into `src/index.html` and `src/js/app.js`."""

from __future__ import annotations

import argparse
from pathlib import Path

SEARCH_CSS_LINK = '  <link rel="stylesheet" href="styles/search.css" />\n'

SEARCH_NAV_BTN = (
    '        <button class="nav-btn" data-view="search" type="button">\n'
    '          <span class="nav-icon" aria-hidden="true">&#128270;</span>\n'
    '          <span class="nav-label">Search / RAG</span>\n'
    '        </button>\n'
)

SEARCH_VIEW_HTML = """
      <!-- VIEW: PHASE 7 EXAM-DAY 3-LAYER HYBRID SEARCH & RAG -->
      <section id="view-search" class="view">
        <article class="card">
          <div class="card-header">
            <h3>Offline 3-Layer Hybrid Search &amp; Auto-Learning RAG (Ctrl+K)</h3>
            <button id="rag-rebuild-btn" class="secondary-btn small" type="button">Rebuild Vault Index</button>
          </div>
          <p class="muted small">Combines <strong>BM25 Keyword</strong> + <strong>Factual Line Multi-Tags</strong> + <strong>Local 128-dim Vector</strong> + <strong>Fuzzy Typo Recovery</strong> via RRF. Offline <code>.snote</code> files stay untouched; global app learning boosts your best matches.</p>

          <form id="rag-search-form">
            <div class="rag-search-bar">
              <input type="search" id="rag-query-input" placeholder="Search 1 to 100s of .snote files (e.g., snells ocnjecture, work energy friction)..." />
              <button class="primary-btn" type="submit">Search</button>
            </div>
            <div class="rag-filters">
              <select id="rag-scope">
                <option value="vault" selected>All Notes in Vault (100s of .snote)</option>
                <option value="current" id="rag-scope-current-label">Current Open Note Only</option>
              </select>
              <select id="rag-mode-filter">
                <option value="all">Smart + Personal</option>
                <option value="smart">Smart Notes Only</option>
                <option value="personal">Personal Notes Only</option>
              </select>
              <select id="rag-subject-filter">
                <option value="all">All Subjects</option>
              </select>
            </div>
          </form>

          <div class="stat-strip" style="margin-top:0.85rem;">
            <div class="stat-box"><div class="stat-val" id="rag-stat-notes">0</div><div class="stat-lbl">Indexed .snote Files</div></div>
            <div class="stat-box"><div class="stat-val" id="rag-stat-lines">0</div><div class="stat-lbl">Indexed Lines</div></div>
            <div class="stat-box"><div class="stat-val" id="rag-stat-tags">0</div><div class="stat-lbl">Factual Tags</div></div>
            <div class="stat-box"><div class="stat-val" id="rag-stat-learned">0</div><div class="stat-lbl">Learned Ratings</div></div>
          </div>

          <div id="rag-tag-chips" class="tab-pills" style="margin-top:0.75rem;"></div>
        </article>

        <article class="card">
          <h3>Ranked Matches (Strict Confidence Order)</h3>
          <div id="rag-results" class="rag-results-list">
            <p class="muted small">Enter a query above or click a factual tag chip to search across your notes offline.</p>
          </div>
        </article>
      </section>
"""


def patch_index_html(root: Path) -> None:
    p = root / "src/index.html"
    raw = p.read_text(encoding="utf-8")
    if "view-search" in raw:
        print("[skip] src/index.html already includes Phase 7 Search / RAG view.")
        return

    anchor_css = '  <link rel="stylesheet" href="styles/theme-studio.css" />\n'
    if anchor_css in raw:
        raw = raw.replace(anchor_css, anchor_css + SEARCH_CSS_LINK, 1)
    else:
        raw = raw.replace(
            '  <link rel="stylesheet" href="styles/main.css" />\n',
            '  <link rel="stylesheet" href="styles/main.css" />\n' + SEARCH_CSS_LINK,
            1,
        )

    raw = raw.replace(
        '        <button class="nav-btn" data-view="inspector" type="button">',
        SEARCH_NAV_BTN + '        <button class="nav-btn" data-view="inspector" type="button">',
        1,
    )
    raw = raw.replace(
        "      <!-- VIEW 2: PACKAGE INSPECTOR -->",
        SEARCH_VIEW_HTML + "\n      <!-- VIEW 2: PACKAGE INSPECTOR -->",
        1,
    )
    p.write_text(raw, encoding="utf-8", newline="\n")
    print("[ok] Patched src/index.html with Phase 7 Search / RAG view.")


def patch_app_js(root: Path) -> None:
    p = root / "src/js/app.js"
    raw = p.read_text(encoding="utf-8")
    if "initSearchUi" in raw:
        print("[skip] src/js/app.js already wired for Phase 7 Search / RAG.")
        return

    raw = raw.replace(
        'import { initThemeStudio } from "./theme-studio.js";\n',
        'import { initThemeStudio } from "./theme-studio.js";\n'
        'import { initSearchUi, notifySearchOfOpenedNote } from "./search-ui.js";\n',
        1,
    )
    raw = raw.replace(
        '  reader: ["Note Reader", "Interactive Smart & Personal notes with math, bounding boxes, diagrams & click-to-define."],\n',
        '  reader: ["Note Reader", "Interactive Smart & Personal notes with math, bounding boxes, diagrams & click-to-define."],\n'
        '  search: ["Hybrid Search & RAG", "Offline BM25 + Factual Multi-Tags + Local Vector + Auto-Learning across 100s of .snote files."],\n',
        1,
    )
    raw = raw.replace(
        '  { phase: "Phase 7", title: "3-Layer Hybrid Search & RAG (SQLite FTS5 + Factual Line-Level Multi-Tags + Local Embedding Scorer + Offline/Cloud Learning Split)", status: "Planned" },',
        '  { phase: "Phase 7", title: "3-Layer Hybrid Search & RAG (BM25 + Factual Line-Level Multi-Tags + Local 128-dim Vector + Fuzzy/RRF + Offline/Cloud Learning Split)", status: "Done" },',
        1,
    )
    raw = raw.replace(
        '  await renderNoteInReader(preview);\n  switchView("reader");',
        '  await renderNoteInReader(preview);\n  try { const idxRaw = await readSnoteTextEntry(preview.file_path, "search_index.json"); await notifySearchOfOpenedNote(preview, JSON.parse(idxRaw)); } catch { await notifySearchOfOpenedNote(preview, null); }\n  switchView("reader");',
        1,
    )
    raw = raw.replace(
        "  initThemeStudio(showBanner);\n",
        "  initThemeStudio(showBanner);\n  await initSearchUi(showBanner, switchView);\n",
        1,
    )
    p.write_text(raw, encoding="utf-8", newline="\n")
    print("[ok] Patched src/js/app.js with Phase 7 Search / RAG controller.")


def main() -> int:
    parser = argparse.ArgumentParser(description="Apply Phase 7 UI patches.")
    parser.add_argument("--repo-root", type=Path, default=Path(__file__).resolve().parent.parent)
    args = parser.parse_args()
    patch_index_html(args.repo_root)
    patch_app_js(args.repo_root)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
