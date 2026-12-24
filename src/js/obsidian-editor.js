/**
 * Phase 8 Built-in Obsidian-Grade Markdown Studio.
 *
 * Supports:
 * - Local `.md` vault inside `<app_data>/vault/` (100% compatible with external Obsidian)
 * - Split-pane live Markdown editor + rich preview
 * - `[[Wikilinks]]` with click-to-open / click-to-create linked notes
 * - Automatic Backlinks panel
 * - Callout blocks (`> [!note]`, `> [!tip]`, `> [!warning]`, `> [!trick]`)
 * - Inline `$...$` & display `$$...$$` math via `math-renderer.js`
 * - One-click "Export Current .snote to Obsidian .md" bridge
 */

import {
  listObsidianVaultNotes,
  readObsidianVaultNote,
  readSnoteTextEntry,
  saveObsidianVaultNote,
} from "./bridge.js";
import { renderTextWithMath } from "./math-renderer.js";

const $ = (id) => document.getElementById(id);

let activeSlug = "";
let activeSnotePreview = null;

function esc(s) {
  return String(s || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/**
 * Renders Obsidian-flavored Markdown (headings, callouts, checklists, code blocks,
 * bold/italic, `$...$` math, `#tags`, and `[[wikilinks]]`) to HTML.
 */
export function renderObsidianMarkdown(md) {
  const lines = String(md || "").split(/\r?\n/);
  let html = "";
  let inCode = false;
  let codeBuf = [];

  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i];

    if (raw.trim().startsWith("```")) {
      if (!inCode) {
        inCode = true;
        codeBuf = [];
      } else {
        inCode = false;
        html += `<pre class="code-box">${esc(codeBuf.join("\n"))}</pre>`;
      }
      continue;
    }
    if (inCode) {
      codeBuf.push(raw);
      continue;
    }

    // Obsidian Callouts: > [!tip] Title
    const callout = raw.match(/^>\s*\[!([a-zA-Z]+)\]\s*(.*)$/);
    if (callout) {
      const kind = callout[1].toLowerCase();
      const title = callout[2] || callout[1].toUpperCase();
      const bodyLines = [];
      while (i + 1 < lines.length && lines[i + 1].trim().startsWith(">")) {
        i += 1;
        bodyLines.push(lines[i].trim().replace(/^>\s?/, ""));
      }
      html += `<div class="obs-callout callout-${esc(kind)}">
        <div class="obs-callout-title">${esc(title)}</div>
        <div>${bodyLines.map(formatInline).join("<br/>")}</div>
      </div>`;
      continue;
    }

    if (raw.startsWith("### ")) {
      html += `<h4>${formatInline(raw.slice(4))}</h4>`;
    } else if (raw.startsWith("## ")) {
      html += `<h3>${formatInline(raw.slice(3))}</h3>`;
    } else if (raw.startsWith("# ")) {
      html += `<h2>${formatInline(raw.slice(2))}</h2>`;
    } else if (/^\s*[-*]\s+\[( |x|X)\]\s+/.test(raw)) {
      const checked = /\[(x|X)\]/.test(raw);
      const txt = raw.replace(/^\s*[-*]\s+\[( |x|X)\]\s+/, "");
      html += `<div class="obs-check"><input type="checkbox" disabled ${checked ? "checked" : ""} /> <span>${formatInline(txt)}</span></div>`;
    } else if (/^\s*[-*]\s+/.test(raw)) {
      html += `<div class="obs-bullet">&bull; ${formatInline(raw.replace(/^\s*[-*]\s+/, ""))}</div>`;
    } else if (raw.trim() === "---") {
      html += `<hr class="obs-hr" />`;
    } else if (raw.trim() === "") {
      html += `<div style="height:0.45rem;"></div>`;
    } else {
      html += `<p class="obs-p">${formatInline(raw)}</p>`;
    }
  }
  return html;
}

function formatInline(text) {
  let out = renderTextWithMath(text);
  // Inline code
  out = out.replace(/`([^`]+)`/g, "<code>$1</code>");
  // Bold & italic
  out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/\*([^*]+)\*/g, "<em>$1</em>");
  // [[Wikilink]] or [[Target|Alias]]
  out = out.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, target, alias) => {
    const label = alias || target;
    return `<button type="button" class="obs-wikilink" data-wikilink="${esc(target.trim())}">${esc(label.trim())}</button>`;
  });
  // Inline #tags
  out = out.replace(/(^|\s)#([a-zA-Z][a-zA-Z0-9_/-]+)/g, '$1<span class="tag-pill">#$2</span>');
  return out;
}

async function refreshNotesList() {
  const listEl = $("obs-notes-list");
  if (!listEl) return;
  const notes = await listObsidianVaultNotes();
  if (notes.length === 0) {
    listEl.innerHTML = `<p class="muted small">Vault empty. Create a note or export a <code>.snote</code> to Obsidian Markdown.</p>`;
    return;
  }
  listEl.innerHTML = notes
    .map(
      (n) => `<button type="button" class="obs-note-item ${n.slug === activeSlug ? "is-active" : ""}" data-slug="${esc(n.slug)}">
        <strong>${esc(n.title)}</strong>
        <span class="muted small">${n.wikilinks.length} link(s) · ${n.tags.length} tag(s)</span>
      </button>`
    )
    .join("");
}

async function openVaultNote(slug, showBanner, createIfMissing = false) {
  try {
    const doc = await readObsidianVaultNote(slug);
    activeSlug = doc.slug;
    $("obs-slug-input").value = doc.slug;
    $("obs-editor").value = doc.content;
    $("obs-preview").innerHTML = renderObsidianMarkdown(doc.content);
    renderBacklinks(doc.backlinks || []);
    await refreshNotesList();
  } catch (err) {
    if (createIfMissing) {
      const starter = `# ${slug}\n\n> [!note] Created from wikilink\n> Linked concept note.\n\n#concept\n`;
      const doc = await saveObsidianVaultNote(slug, starter);
      activeSlug = doc.slug;
      $("obs-slug-input").value = doc.slug;
      $("obs-editor").value = doc.content;
      $("obs-preview").innerHTML = renderObsidianMarkdown(doc.content);
      renderBacklinks(doc.backlinks || []);
      await refreshNotesList();
      showBanner(`Created new Obsidian vault note '${doc.slug}.md'.`, "ok");
    } else {
      showBanner(`Could not open note: ${err.message || err}`, "err");
    }
  }
}

function renderBacklinks(backlinks) {
  const wrap = $("obs-backlinks");
  if (!wrap) return;
  if (!backlinks || backlinks.length === 0) {
    wrap.innerHTML = `<span class="muted small">No incoming backlinks yet.</span>`;
    return;
  }
  wrap.innerHTML = backlinks
    .map((b) => `<button type="button" class="obs-wikilink" data-wikilink="${esc(b)}">&larr; ${esc(b)}</button>`)
    .join(" ");
}

export function setActiveSnoteForObsidianExport(preview) {
  activeSnotePreview = preview;
}

export async function initObsidianStudioUi(showBanner) {
  const editor = $("obs-editor");
  if (!editor) return;

  await refreshNotesList();

  editor.addEventListener("input", () => {
    $("obs-preview").innerHTML = renderObsidianMarkdown(editor.value);
  });

  $("obs-download-md-btn")?.addEventListener("click", () => {
    const slug = ($("obs-slug-input")?.value || "note").trim();
    const blob = new Blob([editor.value || ""], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${slug}.md`;
    a.click();
    URL.revokeObjectURL(url);
    showBanner(`Downloaded ${slug}.md.`, "ok");
  });

  $("obs-save-btn")?.addEventListener("click", async () => {
    const slug = $("obs-slug-input").value.trim() || "untitled-note";
    try {
      const doc = await saveObsidianVaultNote(slug, editor.value);
      activeSlug = doc.slug;
      $("obs-slug-input").value = doc.slug;
      renderBacklinks(doc.backlinks || []);
      await refreshNotesList();
      showBanner(`Saved '${doc.slug}.md' (${doc.wikilinks.length} wikilinks, ${doc.tags.length} tags).`, "ok");
    } catch (err) {
      showBanner(`Save failed: ${err.message || err}`, "err");
    }
  });

  $("obs-new-btn")?.addEventListener("click", () => {
    activeSlug = "";
    $("obs-slug-input").value = `study-note-${new Date().toISOString().slice(0, 10)}`;
    editor.value = "# New Study Note\n\n> [!tip] Concept Intuition\n> Link related notes using [[Work Energy Theorem]] and tag with #physics.\n\n$$W_{\\text{net}} = \\Delta K$$\n";
    $("obs-preview").innerHTML = renderObsidianMarkdown(editor.value);
    renderBacklinks([]);
  });

  $("obs-export-snote-btn")?.addEventListener("click", async () => {
    if (!activeSnotePreview) {
      showBanner("Open a .snote package first to convert it into an Obsidian .md note.", "warn");
      return;
    }
    try {
      const m = activeSnotePreview.manifest;
      const noteRaw = await readSnoteTextEntry(activeSnotePreview.file_path, "note.json");
      const note = JSON.parse(noteRaw);
      const lines = [
        `# ${m.title?.display_title || activeSnotePreview.file_name}`,
        "",
        `> [!info] Lecture Metadata`,
        `> Batch: ${m.title?.batch_name || "—"} | Subject: ${m.title?.subject || "—"} | Teacher: ${m.title?.teacher_name || "—"} | Date: ${m.title?.class_date || "—"}`,
        "",
      ];
      for (const sec of note.sections || []) {
        lines.push(`## ${sec.heading || sec.kind}`);
        for (const l of sec.lines || []) {
          const tags = (l.tags || []).map((t) => `#${t}`).join(" ");
          lines.push(`- ${l.text} ${tags}`.trim());
          if (l.latex) lines.push(`  $$${l.latex}$$`);
        }
        lines.push("");
      }
      for (const g of note.page_explanations || []) {
        lines.push(`## Board Pages ${(g.pages || []).join(" + ")}`);
        for (const sl of g.summary_lines || []) lines.push(`- ${sl}`);
        lines.push("");
      }
      if ((note.next_class_notes || []).length > 0) {
        lines.push("## Notes for Next Class");
        for (const n of note.next_class_notes) lines.push(`- [ ] ${n}`);
      }

      const slug = `${m.title?.subject || "lecture"}-${m.title?.topic || "notes"}`;
      const doc = await saveObsidianVaultNote(slug, lines.join("\n"));
      await openVaultNote(doc.slug, showBanner, false);
      showBanner(`Exported .snote into Obsidian vault as '${doc.slug}.md'.`, "ok");
    } catch (err) {
      showBanner(`Export failed: ${err.message || err}`, "err");
    }
  });

  $("obs-notes-list")?.addEventListener("click", async (e) => {
    const btn = e.target.closest(".obs-note-item");
    if (btn && btn.dataset.slug) {
      await openVaultNote(btn.dataset.slug, showBanner, false);
    }
  });

  const handleWikilinkClick = async (e) => {
    const link = e.target.closest(".obs-wikilink");
    if (link && link.dataset.wikilink) {
      await openVaultNote(link.dataset.wikilink, showBanner, true);
    }
  };
  $("obs-preview")?.addEventListener("click", handleWikilinkClick);
  $("obs-backlinks")?.addEventListener("click", handleWikilinkClick);
}
