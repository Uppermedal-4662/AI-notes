/**
 * Phase 6 Full Interactive Note Viewer (`Smart` & `Personal` `.snote` Renderer).
 *
 * Modular architecture so you can easily customize any block renderer later:
 * - Smart Mode: Long-form sections (page summaries, theory, exam points, doubts/Q&A,
 *   brainstorming, interactive quizzes with answer reveal, teacher tricks, assignments,
 *   procedural Manim-style diagrams, and persistent "Notes for Next Class" checklist).
 * - Personal Mode: Interleaved teacher board slides FIRST (single `[1]` or paired `[2, 3]`
 *   side-by-side) followed by crisp revision summaries, tricks, and mini concept map.
 * - Dynamic Bounding-Box Overlay Modal: Draws numbered boxes over the single compressed
 *   WebP slide on demand (zero duplicated crops).
 * - Click-to-Define Popover: Instant offline definitions from `dict_refs.json` + Study Dict.
 */

import {
  loadStudyDictionary,
  readSnoteImageDataUrl,
  readSnoteTextEntry,
} from "./bridge.js";
import { createDiagramCard } from "./diagram-renderer.js";
import { renderLatex, renderTextWithMath } from "./math-renderer.js";
import { formatDisplayTitle, formatDuration } from "./snote-schema.js";

const CHECKLIST_KEY_PREFIX = "autonotes.next_class_checks.v1.";

const SECTION_META = {
  page_summary: { label: "Page Summary", accent: "sec-summary" },
  theory: { label: "Theory & Derivation", accent: "sec-theory" },
  exam_point: { label: "Exam Point", accent: "sec-exam" },
  doubt_qa: { label: "Class Doubt & Q&A", accent: "sec-doubt" },
  brainstorming: { label: "Brainstorming & Debate", accent: "sec-brainstorm" },
  quiz: { label: "Quick Quiz", accent: "sec-quiz" },
  practice_question: { label: "Practice Question", accent: "sec-practice" },
  teacher_trick: { label: "Teacher's Trick", accent: "sec-trick" },
  assignment: { label: "Assignment / DPP", accent: "sec-assign" },
  next_class_log: { label: "Notes for Next Class", accent: "sec-next" },
};

const $ = (id) => document.getElementById(id);

let currentPreview = null;
let currentNote = null;
let currentDictMap = new Map();
let currentBoxesMap = new Map();
let pageImageCache = new Map();

function esc(s) {
  return String(s || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function getChecklistState(noteId) {
  try {
    const raw = localStorage.getItem(CHECKLIST_KEY_PREFIX + noteId);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function saveChecklistState(noteId, state) {
  localStorage.setItem(CHECKLIST_KEY_PREFIX + noteId, JSON.stringify(state));
}

async function getPageImageUrl(pageNum) {
  if (!currentPreview) return null;
  if (pageImageCache.has(pageNum)) return pageImageCache.get(pageNum);

  const padded = String(pageNum).padStart(2, "0");
  const match = (currentPreview.page_images || []).find(
    (p) => p.includes(`p${padded}.`) || p.includes(`p${pageNum}.`)
  ) || (currentPreview.page_images || [])[pageNum - 1];

  if (!match) return null;
  try {
    const url = await readSnoteImageDataUrl(currentPreview.file_path, match);
    pageImageCache.set(pageNum, url);
    return url;
  } catch {
    return null;
  }
}

/**
 * Opens the Dynamic Bounding-Box Overlay modal showing a single compressed
 * board slide with one or more numbered highlight boxes drawn dynamically on top.
 */
async function openBoxOverlayModal(boxIds, focusPageNum = null) {
  const modal = $("box-modal");
  const stage = $("box-modal-stage");
  const listEl = $("box-modal-legend");
  if (!modal || !stage) return;

  const boxes = boxIds.map((id) => currentBoxesMap.get(id)).filter(Boolean);
  const pageNum = focusPageNum || (boxes[0] ? boxes[0].page : 1);
  const pageBoxes = boxes.length > 0
    ? boxes
    : [...currentBoxesMap.values()].filter((b) => b.page === pageNum);

  $("box-modal-title").textContent = `Board Slide Page ${pageNum} — Dynamic Boxes (${pageBoxes.length})`;
  stage.innerHTML = `<div class="muted small" style="padding:2rem;text-align:center;">Loading compressed board slide...</div>`;
  modal.hidden = false;

  const dataUrl = await getPageImageUrl(pageNum);
  if (!dataUrl) {
    stage.innerHTML = `<div class="muted small" style="padding:2rem;text-align:center;">No compressed image stored for Page ${pageNum} in this .snote archive.</div>`;
  } else {
    const overlaysHtml = pageBoxes
      .map(
        (b) => `<div class="dyn-box" style="left:${(b.x * 100).toFixed(2)}%;top:${(b.y * 100).toFixed(2)}%;width:${(b.w * 100).toFixed(2)}%;height:${(b.h * 100).toFixed(2)}%;">
          <span class="dyn-box-tag">Box ${b.box_number}: ${esc(b.label)}</span>
        </div>`
      )
      .join("");
    stage.innerHTML = `<div class="box-img-wrap"><img src="${dataUrl}" alt="Board Page ${pageNum}" />${overlaysHtml}</div>`;
  }

  listEl.innerHTML = pageBoxes.length
    ? pageBoxes
        .map(
          (b) => `<span class="chip"><strong>Box ${b.box_number}</strong> — ${esc(b.label)} (p${String(b.page).padStart(2, "0")})</span>`
        )
        .join("")
    : `<span class="muted small">No boxes defined for this page.</span>`;
}

/**
 * Opens the instant offline Click-to-Define Study Dictionary popover.
 */
function openTermPopover(termKey, anchorEl) {
  const pop = $("term-popover");
  if (!pop) return;
  const entry = currentDictMap.get(termKey);
  if (!entry) return;

  $("term-pop-title").textContent = entry.term || termKey;
  $("term-pop-def").innerHTML = renderTextWithMath(entry.base_definition || "No definition cached.");
  const summaryEl = $("term-pop-summary");
  if (entry.short_summary) {
    summaryEl.hidden = false;
    summaryEl.innerHTML = renderTextWithMath(entry.short_summary);
  } else {
    summaryEl.hidden = true;
  }
  const ctxEl = $("term-pop-context");
  if (entry.context_note) {
    ctxEl.hidden = false;
    ctxEl.textContent = `Class Context: ${entry.context_note}`;
  } else {
    ctxEl.hidden = true;
  }

  pop.hidden = false;
  if (anchorEl) {
    const rect = anchorEl.getBoundingClientRect();
    const top = Math.min(window.innerHeight - 220, Math.max(12, rect.bottom + 8));
    const left = Math.min(window.innerWidth - 340, Math.max(12, rect.left));
    pop.style.top = `${top}px`;
    pop.style.left = `${left}px`;
  }
}

function buildLineHtml(line) {
  const textHtml = renderTextWithMath(line.text || "");
  const eqHtml = line.latex ? renderLatex(line.latex, true) : "";

  const boxButtons = (line.box_links || [])
    .map((bid) => {
      const b = currentBoxesMap.get(bid);
      const label = b ? `Box ${b.box_number}` : bid;
      return `<button type="button" class="inline-chip chip-box" data-box-id="${esc(bid)}">&#9634; ${esc(label)}</button>`;
    })
    .join("");

  const termButtons = (line.term_refs || [])
    .map((tid) => {
      const e = currentDictMap.get(tid);
      const label = e ? e.term : tid;
      return `<button type="button" class="inline-chip chip-term" data-term-id="${esc(tid)}">&#128214; ${esc(label)}</button>`;
    })
    .join("");

  const srcRefs = (line.source_refs || [])
    .map((r) => `<span class="src-pill">${esc(r)}</span>`)
    .join("");

  const tags = (line.tags || [])
    .map((t) => `<span class="tag-pill">#${esc(t)}</span>`)
    .join("");

  return `<div class="note-line">
    <div class="note-line-body">${textHtml}${eqHtml}</div>
    <div class="note-line-meta">${boxButtons}${termButtons}${srcRefs}${tags}</div>
  </div>`;
}

async function renderPersonalInterleaved(container, note) {
  const groups = note.page_explanations || [];
  if (groups.length === 0) {
    container.innerHTML = `<p class="muted">No interleaved page explanations found in this Personal Note.</p>`;
    return;
  }

  for (const g of groups) {
    const block = document.createElement("article");
    block.className = "card personal-block";
    const pages = Array.isArray(g.pages) ? g.pages : [1];
    const pageHeading = pages.length > 1 ? `Board Pages ${pages.join(" + ")} (Combined)` : `Board Page ${pages[0]}`;

    const slidesRow = document.createElement("div");
    slidesRow.className = pages.length > 1 ? "paired-slides-grid" : "single-slide-wrap";

    for (const pNum of pages) {
      const url = await getPageImageUrl(pNum);
      const fig = document.createElement("figure");
      fig.className = "slide-figure";
      if (url) {
        fig.innerHTML = `<img src="${url}" alt="Board Page ${pNum}" /><figcaption>Page ${pNum} <button type="button" class="ghost-btn small view-boxes-btn" data-page-num="${pNum}">Inspect Boxes</button></figcaption>`;
      } else {
        fig.innerHTML = `<div class="slide-missing">Board Page ${pNum} image not embedded</div>`;
      }
      slidesRow.appendChild(fig);
    }

    const summaryList = (g.summary_lines || [])
      .map((line) => `<li>${renderTextWithMath(line)}</li>`)
      .join("");
    const refs = (g.source_refs || []).map((r) => `<span class="src-pill">${esc(r)}</span>`).join("");

    const head = document.createElement("div");
    head.className = "card-header";
    head.innerHTML = `<h3>${esc(pageHeading)}</h3><div class="chip-row">${refs}</div>`;

    const expl = document.createElement("ul");
    expl.className = "personal-summary-list";
    expl.innerHTML = summaryList;

    block.append(head, slidesRow, expl);
    container.appendChild(block);
  }
}

function renderSmartSections(container, note) {
  const sections = note.sections || [];
  if (sections.length === 0) {
    container.innerHTML = `<p class="muted">No structured sections found in this Smart Note.</p>`;
    return;
  }

  for (const sec of sections) {
    const meta = SECTION_META[sec.kind] || { label: sec.kind || "Section", accent: "sec-theory" };
    const card = document.createElement("article");
    card.className = `card reader-section ${meta.accent}`;

    const pageChips = (sec.page_ids || [])
      .map((p) => `<button type="button" class="ghost-btn small view-boxes-btn" data-page-num="${p}">Slide p${String(p).padStart(2, "0")}</button>`)
      .join("");

    const linesHtml = (sec.lines || []).map(buildLineHtml).join("");
    card.innerHTML = `
      <div class="card-header">
        <div>
          <span class="badge badge-outline">${esc(meta.label)}</span>
          <h3 style="margin-top:0.35rem;">${esc(sec.heading || meta.label)}</h3>
        </div>
        <div class="chip-row">${pageChips}</div>
      </div>
      <div class="section-lines">${linesHtml}</div>
    `;
    container.appendChild(card);
  }
}

function renderNextClassChecklist(container, noteId, items) {
  if (!Array.isArray(items) || items.length === 0) return;
  const saved = getChecklistState(noteId);
  const card = document.createElement("article");
  card.className = "card reader-section sec-next";
  card.innerHTML = `
    <div class="card-header">
      <h3>Notes for Next Class</h3>
      <span class="badge badge-outline">${items.length} item(s)</span>
    </div>
    <ul class="checklist-items">
      ${items
        .map((txt, idx) => {
          const checked = saved[idx] ? "checked" : "";
          return `<li><label><input type="checkbox" data-check-idx="${idx}" ${checked} /> <span>${esc(txt)}</span></label></li>`;
        })
        .join("")}
    </ul>
  `;

  card.addEventListener("change", (e) => {
    const cb = e.target.closest("input[type='checkbox']");
    if (!cb) return;
    const state = getChecklistState(noteId);
    state[cb.dataset.checkIdx] = cb.checked;
    saveChecklistState(noteId, state);
  });
  container.appendChild(card);
}

/**
 * Loads and renders a full `.snote` archive inside the Interactive Note Reader view.
 * @param {object} preview - Package preview returned by `openSnoteByPath` / `openSnoteFromFileObject`.
 */
export async function renderNoteInReader(preview) {
  currentPreview = preview;
  pageImageCache = new Map();
  currentDictMap = new Map();
  currentBoxesMap = new Map();

  $("reader-empty").hidden = true;
  $("reader-content").hidden = false;

  const { manifest } = preview;
  const title = manifest.title || {};
  $("reader-title").textContent = formatDisplayTitle(title);
  $("reader-meta").textContent = [
    title.batch_name,
    title.class_number ? `Class ${title.class_number}` : null,
    title.subject,
    title.teacher_name,
    title.class_date,
    formatDuration(title.duration_seconds),
  ]
    .filter(Boolean)
    .join("  ·  ");

  const modeBadge = $("reader-mode-badge");
  modeBadge.textContent = manifest.mode === "personal" ? "Personal Notes (Quick Revision)" : "Smart Notes (Full Theory)";
  modeBadge.className = `badge ${manifest.mode === "personal" ? "is-personal" : ""}`;
  $("reader-source-badge").textContent = manifest.source_lock_verified ? "Source-Locked" : "Unverified";

  // Load `note.json` and `dict_refs.json` + persistent Study Dictionary
  let noteJson = {};
  try {
    const rawNote = await readSnoteTextEntry(preview.file_path, "note.json");
    noteJson = JSON.parse(rawNote);
  } catch {
    noteJson = {};
  }
  currentNote = noteJson;

  for (const b of noteJson.boxes || []) {
    currentBoxesMap.set(b.box_id, b);
  }

  // Merge persistent dictionary first, then override with note-specific `dict_refs.json`
  try {
    const globalDict = await loadStudyDictionary();
    for (const [k, v] of Object.entries(globalDict?.entries || {})) {
      currentDictMap.set(k, v);
    }
  } catch {
    // optional
  }
  try {
    const rawDict = await readSnoteTextEntry(preview.file_path, "dict_refs.json");
    const parsedDict = JSON.parse(rawDict);
    for (const e of parsedDict.entries || []) {
      const k = e.term_id || String(e.term || "").toLowerCase().replace(/[^a-z0-9]+/g, "_");
      if (k) currentDictMap.set(k, e);
    }
  } catch {
    // optional
  }

  const body = $("reader-body");
  body.innerHTML = "";

  if (manifest.mode === "personal") {
    await renderPersonalInterleaved(body, noteJson);
  } else {
    renderSmartSections(body, noteJson);
  }

  // Render Manim-style procedural diagrams if present
  if (Array.isArray(noteJson.procedural_diagrams) && noteJson.procedural_diagrams.length > 0) {
    const diagSec = document.createElement("section");
    diagSec.className = "card";
    diagSec.innerHTML = `<h3>Interactive Procedural Diagrams</h3><div class="diagram-grid"></div>`;
    const grid = diagSec.querySelector(".diagram-grid");
    for (const d of noteJson.procedural_diagrams) {
      grid.appendChild(createDiagramCard(d));
    }
    body.appendChild(diagSec);
  }

  // Render Notes for Next Class checklist
  renderNextClassChecklist(body, manifest.note_id || preview.file_name, noteJson.next_class_notes || []);
}

/**
 * Wires interactive click delegation for bounding-box modals, Study Dictionary
 * popovers, and Reader <-> Inspector view switching.
 */
export function initNoteReaderUi(switchView) {
  const body = $("reader-body");
  if (!body) return;

  body.addEventListener("click", async (e) => {
    const boxBtn = e.target.closest(".chip-box");
    if (boxBtn && boxBtn.dataset.boxId) {
      await openBoxOverlayModal([boxBtn.dataset.boxId]);
      return;
    }

    const slideBtn = e.target.closest(".view-boxes-btn");
    if (slideBtn && slideBtn.dataset.pageNum) {
      await openBoxOverlayModal([], Number(slideBtn.dataset.pageNum));
      return;
    }

    const termBtn = e.target.closest(".chip-term");
    if (termBtn && termBtn.dataset.termId) {
      openTermPopover(termBtn.dataset.termId, termBtn);
    }
  });

  $("box-modal-close")?.addEventListener("click", () => {
    $("box-modal").hidden = true;
  });
  $("box-modal")?.addEventListener("click", (e) => {
    if (e.target === $("box-modal")) $("box-modal").hidden = true;
  });

  $("term-pop-close")?.addEventListener("click", () => {
    $("term-popover").hidden = true;
  });

  $("reader-open-inspector-btn")?.addEventListener("click", () => switchView("inspector"));
  $("inspector-open-reader-btn")?.addEventListener("click", () => switchView("reader"));
}
