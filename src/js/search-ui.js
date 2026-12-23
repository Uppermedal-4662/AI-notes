/**
 * Phase 7 Exam-Day 3-Layer Hybrid Search & RAG UI Controller.
 *
 * Features:
 * - Searches 1 `.snote` OR 100s of `.snote` files in the vault completely offline
 * - Displays strict matchability & confidence (%) + matched layer pills
 *   (`Keyword`, `Tag`, `Vector`, `Fuzzy`, `Learned`)
 * - Clickable factual `#tag` filters, Mode filter, Subject filter, and `Ctrl+K` shortcut
 * - "Mark Best Match" auto-learning feedback button with clear Offline-Immutable
 *   vs. Cloud-Mutable status feedback.
 */

import {
  getSearchVaultStats,
  hybridSearchVault,
  indexSingleSnote,
  rebuildVaultSearchIndex,
  recordSearchFeedback,
} from "./bridge.js";

const $ = (id) => document.getElementById(id);

let activeNoteId = null;
let activeTagFilter = "";
let lastQuery = "";
let lastHits = [];

function esc(s) {
  return String(s || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/**
 * Called by `app.js` whenever a `.snote` is opened so it is immediately searchable.
 */
export async function notifySearchOfOpenedNote(preview, searchIndexJson = null) {
  activeNoteId = preview?.manifest?.note_id || null;
  const scopeCur = $("rag-scope-current-label");
  if (scopeCur) {
    scopeCur.textContent = activeNoteId ? `Current Note (${preview.file_name})` : "Current Note (none open)";
  }
  try {
    await indexSingleSnote(preview.file_path, preview, searchIndexJson);
    await refreshVaultStats();
  } catch {
    // non-fatal
  }
}

export async function refreshVaultStats() {
  const stats = await getSearchVaultStats();
  if (!$("rag-stat-notes")) return;

  $("rag-stat-notes").textContent = String(stats.indexed_notes || 0);
  $("rag-stat-lines").textContent = String(stats.indexed_lines || 0);
  $("rag-stat-tags").textContent = String((stats.unique_tags || []).length);
  $("rag-stat-learned").textContent = String(stats.total_feedback_events || 0);

  const subjSel = $("rag-subject-filter");
  if (subjSel) {
    const prev = subjSel.value || "all";
    subjSel.innerHTML = `<option value="all">All Subjects</option>` +
      (stats.subjects || []).map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join("");
    subjSel.value = prev;
  }

  const tagWrap = $("rag-tag-chips");
  if (tagWrap) {
    const tags = (stats.unique_tags || []).slice(0, 32);
    tagWrap.innerHTML = tags.length
      ? tags
          .map(
            (t) => `<button type="button" class="pill ${activeTagFilter === t ? "is-active" : ""}" data-rag-tag="${esc(t)}">#${esc(t)}</button>`
          )
          .join("")
      : `<span class="muted small">Open or build a .snote to populate factual line tags.</span>`;
  }
}

function renderResults(hits) {
  lastHits = hits;
  const wrap = $("rag-results");
  if (!wrap) return;

  if (!hits || hits.length === 0) {
    wrap.innerHTML = `<p class="muted small">No matches found for <code>${esc(lastQuery)}</code>. Try fewer words or rebuild the vault index.</p>`;
    return;
  }

  wrap.innerHTML = hits
    .map((h) => {
      const layerPills = (h.matched_layers || [])
        .map((l) => `<span class="rag-layer-pill layer-${l.toLowerCase()}">${esc(l)}</span>`)
        .join("");
      const tagPills = (h.tags || []).map((t) => `<span class="tag-pill">#${esc(t)}</span>`).join("");
      const policyText = h.learning_policy === "cloud_sync_mutable" ? "Cloud-Mutable" : "Offline Immutable";

      return `<article class="rag-hit-card">
        <div class="rag-hit-head">
          <div class="rag-rank-group">
            <span class="rag-rank">#${h.rank}</span>
            <span class="rag-conf">${h.confidence_pct.toFixed(1)}% match</span>
            <span class="badge ${h.mode === "personal" ? "is-personal" : ""}">${esc(h.mode)}</span>
            <span class="badge badge-outline">p${String(h.page).padStart(2, "0")}</span>
          </div>
          <div class="rag-hit-actions">
            <button type="button" class="secondary-btn small rag-rate-btn" data-hit-idx="${h.rank - 1}">Mark Best Match</button>
          </div>
        </div>
        <div class="rag-hit-title">${esc(h.display_title)} · <span class="muted small">${esc(h.section_kind)} · ${policyText}</span></div>
        <div class="rag-hit-text">${esc(h.text)}</div>
        <div class="rag-hit-meta">
          ${layerPills}
          <span class="src-pill">${esc(h.source_ref)}</span>
          ${tagPills}
        </div>
      </article>`;
    })
    .join("");
}

async function runQuery(showBanner) {
  const q = $("rag-query-input").value.trim();
  lastQuery = q;
  if (!q) {
    $("rag-results").innerHTML = `<p class="muted small">Type a concept, formula, edge case (even with typos like <code>snells ocnjecture</code>), or tap a factual tag above.</p>`;
    return;
  }

  const scope = $("rag-scope").value;
  const req = {
    query: q,
    note_id_filter: scope === "current" ? activeNoteId : null,
    mode_filter: $("rag-mode-filter").value,
    subject_filter: $("rag-subject-filter").value,
    tag_filter: activeTagFilter || null,
    limit: 25,
  };

  try {
    const hits = await hybridSearchVault(req);
    renderResults(hits);
  } catch (err) {
    showBanner(`Search error: ${err.message || err}`, "err");
  }
}

export async function initSearchUi(showBanner, switchView) {
  const form = $("rag-search-form");
  if (!form) return;

  await refreshVaultStats();

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    await runQuery(showBanner);
  });

  $("rag-rebuild-btn")?.addEventListener("click", async () => {
    try {
      const stats = await rebuildVaultSearchIndex();
      await refreshVaultStats();
      showBanner(`Indexed ${stats.indexed_notes} .snote file(s) (${stats.indexed_lines} lines).`, "ok");
    } catch (err) {
      showBanner(`Index rebuild failed: ${err.message || err}`, "err");
    }
  });

  $("rag-tag-chips")?.addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-rag-tag]");
    if (!btn) return;
    const tag = btn.dataset.ragTag;
    activeTagFilter = activeTagFilter === tag ? "" : tag;
    if (activeTagFilter && !$("rag-query-input").value.trim()) {
      $("rag-query-input").value = activeTagFilter.replaceAll("_", " ");
    }
    await refreshVaultStats();
    await runQuery(showBanner);
  });

  $("rag-results")?.addEventListener("click", async (e) => {
    const btn = e.target.closest(".rag-rate-btn");
    if (!btn) return;
    const hit = lastHits[Number(btn.dataset.hitIdx)];
    if (!hit) return;

    try {
      const res = await recordSearchFeedback({
        query: lastQuery,
        doc_key: hit.doc_key,
        note_id: hit.note_id,
        file_path: hit.file_path,
        line_id: hit.line_id,
        tags: hit.tags || [],
        learning_policy: hit.learning_policy || "offline_app_only",
        previous_rank: hit.rank,
      });
      await refreshVaultStats();
      await runQuery(showBanner);
      const policyMsg = res.snote_file_modified
        ? "Updated global weights + cloud .snote file."
        : "Saved in global app learning store (offline .snote stayed untouched).";
      showBanner(`Learned boost saved for #${hit.rank}! ${policyMsg}`, "ok");
    } catch (err) {
      showBanner(`Feedback save failed: ${err.message || err}`, "err");
    }
  });

  // Global Ctrl+K shortcut jumps directly to Exam-Day Hybrid Search
  window.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      switchView("search");
      $("rag-query-input")?.focus();
    }
  });
}
