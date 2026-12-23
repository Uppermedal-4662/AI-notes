/**
 * AutoNotes Phase 1 UI Controller.
 * Zero-framework ES module driving Library, .snote Inspector, Build Status, and local Settings.
 */

import {
  getAppInfo,
  getPendingOpenPaths,
  getWorkspaceDirs,
  hasNativeOpenDialog,
  isTauriRuntime,
  openSnoteByPath,
  openSnoteFromFileObject,
  pickSnotePathNative,
  readSnoteImageDataUrl,
  readSnoteTextEntry,
} from "./bridge.js";
import { formatBytes, formatDisplayTitle, formatDuration } from "./snote-schema.js";
import { initCaptureUi } from "./capture-ui.js";
import { initDetectorUi } from "./detector-ui.js";
import { initSubtitlesUi } from "./subtitle-player.js";
import { initPipelineUi } from "./pipeline-ui.js";
import { initNoteReaderUi, renderNoteInReader } from "./note-viewer.js";
import { initThemeStudio } from "./theme-studio.js";
import { initSearchUi, notifySearchOfOpenedNote } from "./search-ui.js";

const SETTINGS_KEY = "autonotes.settings.v1";
const RECENT_KEY = "autonotes.recent.v1";
const THEME_KEY = "autonotes.theme.v1";

const DEFAULT_SETTINGS = {
  batch_name: "",
  platform: "Browser Live Class",
  teacher_name: "",
  checkpoint_minutes: 12,
  debounce_seconds: 4,
  learning_policy: "offline_app_only",
  openrouter_url: "https://openrouter.ai/api/v1",
};

const ROADMAP = [
  { phase: "Phase 1", title: "Repo Skeleton, Tauri 2 Config, .snote File Associations, Schemas & GitHub Actions CI/CD", status: "Done" },
  { phase: "Phase 2", title: "OS-Level Capture Engine (Windows Graphics Capture + WASAPI loopback; Android MediaProjection + AudioPlaybackCapture; independent audio/video pause)", status: "Done" },
  { phase: "Phase 3", title: "Intelligent Page-Change Detector (base color diff, page-number ROI OCR, perceptual hash swap-back, rolling 10s buffer + WebP compression)", status: "Done" },
  { phase: "Phase 4", title: "Hinglish STT, Multi-Speaker & [Overlap] Diarization + Standalone Subtitle Player (Live + Recorded Auto-Sync)", status: "Done" },
  { phase: "Phase 5", title: "Post-Class & 10-15 Min Checkpoint AI Pipeline (Source-Locked Smart + Personal .snote Builder, Study Dictionary, Fallback PDF)", status: "Done" },
  { phase: "Phase 6", title: "Full Interactive Note Viewer (KaTeX/Offline Math, Manim-style Diagrams, Click-to-Define, Bounding Boxes & Theme Studio)", status: "Done" },
  { phase: "Phase 7", title: "3-Layer Hybrid Search & RAG (BM25 + Factual Line-Level Multi-Tags + Local 128-dim Vector + Fuzzy/RRF + Offline/Cloud Learning Split)", status: "Done" },
  { phase: "Phase 8", title: "Local + Global Obsidian-Style Knowledge Graphs, Packaging Polish, F-Droid Audit & Final Release", status: "Planned" },
];

const VIEW_HEADERS = {
  library: ["Library & .snote Loader", "Open any Smart or Personal .snote package directly offline."],
  capture: ["Live Capture", "OS-level screen & playback audio capture with independent pause controls."],
  detector: ["Page Detector", "Local board color diff, ROI page-number reading, swap-back merging & WebP compression."],
  subtitles: ["Subtitles & STT", "Hinglish STT, local speaker/[Overlap] diarization & Live/Recorded Auto-Sync player."],
  builder: ["AI Note Builder", "Source-locked Smart & Personal .snote generator, 10–15 min checkpoints & Study Dictionary."],
  reader: ["Note Reader", "Interactive Smart & Personal notes with math, bounding boxes, diagrams & click-to-define."],
  search: ["Hybrid Search & RAG", "Offline BM25 + Factual Multi-Tags + Local Vector + Auto-Learning across 100s of .snote files."],
  inspector: ["Package Inspector", "Inspect metadata, validation checks, board images, and raw JSON/SRT payloads."],
  phases: ["Build Status", "Repository state across all 8 build phases."],
  settings: ["Settings", "Local preferences stored strictly on this device (no API keys committed)."],
};

let activePackage = null;
let activePayloadEntry = "manifest.json";

const $ = (id) => document.getElementById(id);

function showBanner(message, level = "ok") {
  const banner = $("status-banner");
  banner.textContent = message;
  banner.className = `banner is-${level}`;
  banner.hidden = false;
}

function clearBanner() {
  const banner = $("status-banner");
  banner.hidden = true;
  banner.textContent = "";
}

function escapeHtml(text) {
  return String(text)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function switchView(viewName) {
  document.querySelectorAll(".nav-btn").forEach((btn) => {
    btn.classList.toggle("is-active", btn.dataset.view === viewName);
  });
  document.querySelectorAll(".view").forEach((section) => {
    section.classList.toggle("is-active", section.id === `view-${viewName}`);
  });
  const header = VIEW_HEADERS[viewName];
  if (header) {
    $("view-title").textContent = header[0];
    $("view-subtitle").textContent = header[1];
  }
}

function applyTheme(theme) {
  const next = theme === "light" ? "light" : "dark";
  document.documentElement.setAttribute("data-theme", next);
  localStorage.setItem(THEME_KEY, next);
  $("theme-toggle").textContent = next === "dark" ? "Switch to Light" : "Switch to Dark";
}

function loadSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    return raw ? { ...DEFAULT_SETTINGS, ...JSON.parse(raw) } : { ...DEFAULT_SETTINGS };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

function populateSettingsForm(settings) {
  $("set-batch").value = settings.batch_name || "";
  $("set-platform").value = settings.platform || "";
  $("set-teacher").value = settings.teacher_name || "";
  $("set-checkpoint").value = settings.checkpoint_minutes;
  $("set-debounce").value = settings.debounce_seconds;
  $("set-learning-policy").value = settings.learning_policy;
  $("set-openrouter-url").value = settings.openrouter_url;
}

function loadRecent() {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function recordRecent(preview) {
  const list = loadRecent().filter((item) => item.file_path !== preview.file_path);
  list.unshift({
    file_path: preview.file_path,
    file_name: preview.file_name,
    display_title: formatDisplayTitle(preview.manifest.title),
    mode: preview.manifest.mode,
    class_date: preview.manifest.title.class_date || "",
    size_bytes: preview.archive_size_bytes,
    opened_at: new Date().toISOString(),
  });
  localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, 12)));
  renderRecent();
}

function renderRecent() {
  const container = $("recent-list");
  const list = loadRecent();
  if (list.length === 0) {
    container.innerHTML = `<p class="muted">No .snote files opened yet. Run <code>python3 tools/make_sample_snote.py --out-dir sample_output</code> to create test archives.</p>`;
    return;
  }

  container.innerHTML = "";
  for (const item of list) {
    const row = document.createElement("div");
    row.className = "recent-item";

    const meta = document.createElement("div");
    meta.className = "recent-meta";
    meta.innerHTML = `<strong>${escapeHtml(item.display_title)}</strong><span>${escapeHtml(item.mode.toUpperCase())} · ${escapeHtml(item.class_date)} · ${formatBytes(item.size_bytes)} · ${escapeHtml(item.file_name)}</span>`;

    const action = document.createElement("button");
    action.className = "secondary-btn";
    action.type = "button";
    action.textContent = isTauriRuntime() ? "Reopen" : "Pick Again";
    action.addEventListener("click", async () => {
      if (isTauriRuntime()) {
        await handleOpenNativePath(item.file_path);
      } else {
        $("browser-file-input").click();
      }
    });

    row.append(meta, action);
    container.appendChild(row);
  }
}

function renderKvList(el, pairs) {
  el.innerHTML = pairs
    .map(([k, v]) => `<dt>${escapeHtml(k)}</dt><dd>${escapeHtml(v)}</dd>`)
    .join("");
}

function renderRoadmap() {
  const list = $("roadmap-list");
  list.innerHTML = ROADMAP.map((item, idx) => {
    const done = item.status === "Done";
    return `<li class="roadmap-item ${done ? "is-done" : ""}">
      <div>
        <strong>${escapeHtml(item.phase)}</strong> — ${escapeHtml(item.title)}
      </div>
      <span class="badge ${done ? "is-personal" : "badge-outline"}">${escapeHtml(item.status)}</span>
    </li>`;
  }).join("");
}

async function renderPayloadEntry(entryName) {
  if (!activePackage) return;
  activePayloadEntry = entryName;

  document.querySelectorAll("#payload-tabs .pill").forEach((pill) => {
    pill.classList.toggle("is-active", pill.dataset.entry === entryName);
  });

  const out = $("payload-preview");
  out.textContent = `Loading ${entryName}...`;
  try {
    const text = await readSnoteTextEntry(activePackage.file_path, entryName);
    if (entryName.endsWith(".json")) {
      try {
        out.textContent = JSON.stringify(JSON.parse(text), null, 2);
        return;
      } catch {
        // Fallback to raw text if malformed JSON
      }
    }
    out.textContent = text;
  } catch (err) {
    out.textContent = `Unavailable: ${err.message || err}`;
  }
}

async function renderPackagePreview(preview) {
  activePackage = preview;
  $("inspector-empty").hidden = true;
  $("inspector-content").hidden = false;

  const { manifest, validation, stats } = preview;
  const title = manifest.title || {};

  const modeBadge = $("pkg-mode-badge");
  modeBadge.textContent = manifest.mode === "personal" ? "Personal Notes" : "Smart Notes";
  modeBadge.className = `badge ${manifest.mode === "personal" ? "is-personal" : ""}`;

  $("pkg-policy-badge").textContent =
    manifest.learning_policy === "cloud_sync_mutable" ? "Cloud-Mutable Learning" : "Offline Immutable";
  $("pkg-source-badge").textContent = manifest.source_lock_verified ? "Source-Locked" : "Unverified";
  $("pkg-schema-badge").textContent = `Schema v${manifest.schema_version}`;

  $("pkg-display-title").textContent = formatDisplayTitle(title);
  $("pkg-meta-line").textContent = [
    title.batch_name,
    title.class_number ? `Class ${title.class_number}` : null,
    title.teacher_name,
    title.class_date,
    title.platform || null,
    formatDuration(title.duration_seconds),
  ]
    .filter(Boolean)
    .join("  ·  ");

  $("pkg-stats").innerHTML = [
    ["Archive Size", formatBytes(preview.archive_size_bytes)],
    ["Board Pages", `${validation.page_image_count}`],
    ["Subtitle Cues", `${stats.subtitle_cue_count}`],
    ["Dict Terms", `${stats.dict_entry_count}`],
    ["Indexed Lines", `${stats.search_line_count}`],
    ["Unique Tags", `${stats.unique_tag_count}`],
    ["Note Blocks", `${stats.note_block_count}`],
    ["Checkpoints", `${manifest.checkpoint_count || 0}`],
  ]
    .map(
      ([lbl, val]) => `<div class="stat-box"><div class="stat-val">${escapeHtml(val)}</div><div class="stat-lbl">${escapeHtml(lbl)}</div></div>`
    )
    .join("");

  const checks = [
    ["manifest.json", validation.has_manifest],
    ["note.json", validation.has_note_json],
    ["dict_refs.json", validation.has_dict_refs],
    ["search_index.json", validation.has_search_index],
    ["subtitles.srt", validation.has_subtitles_srt],
    ["index.html fallback", validation.has_index_html],
    ["fallback.pdf backup", validation.has_fallback_pdf],
    ["Schema supported", validation.schema_supported],
  ];
  $("pkg-checks").innerHTML = checks
    .map(
      ([label, ok]) =>
        `<li class="${ok ? "is-pass" : "is-miss"}">${ok ? "OK" : "Missing"} — ${escapeHtml(label)}</li>`
    )
    .join("");

  const warnBox = $("pkg-warnings");
  if (validation.warnings.length > 0) {
    warnBox.hidden = false;
    warnBox.innerHTML = validation.warnings.map((w) => `<div>Warning: ${escapeHtml(w)}</div>`).join("");
  } else {
    warnBox.hidden = true;
    warnBox.innerHTML = "";
  }

  renderKvList($("pkg-metadata"), [
    ["Note ID", manifest.note_id],
    ["File", preview.file_name],
    ["Batch", title.batch_name || "—"],
    ["Subject", title.subject || "—"],
    ["Topic", title.topic || "—"],
    ["Teacher", title.teacher_name || "—"],
    ["Date", title.class_date || "—"],
    ["Platform", title.platform || "—"],
    ["Created", manifest.created_at || "—"],
    ["Updated", manifest.updated_at || "—"],
  ]);

  const groupsWrap = $("pkg-groups-wrap");
  if (Array.isArray(manifest.page_groups) && manifest.page_groups.length > 0) {
    groupsWrap.hidden = false;
    $("pkg-groups").innerHTML = manifest.page_groups
      .map(
        (g) =>
          `<span class="chip">Pages [${escapeHtml(g.pages.join(", "))}] — ${escapeHtml(g.label)}</span>`
      )
      .join("");
  } else {
    groupsWrap.hidden = true;
  }

  // Render board images from inside the archive
  const grid = $("pkg-images-grid");
  $("pkg-image-count").textContent = `${preview.page_images.length} image(s)`;
  grid.innerHTML = "";
  if (preview.page_images.length === 0) {
    grid.innerHTML = `<p class="muted small">No board slide images found under <code>pages/</code>.</p>`;
  } else {
    for (const imgPath of preview.page_images) {
      const fig = document.createElement("figure");
      fig.className = "page-thumb";
      const img = document.createElement("img");
      img.alt = imgPath;
      const cap = document.createElement("figcaption");
      cap.textContent = imgPath;
      fig.append(img, cap);
      grid.appendChild(fig);

      try {
        img.src = await readSnoteImageDataUrl(preview.file_path, imgPath);
      } catch (err) {
        cap.textContent = `${imgPath} (failed to decode: ${err.message || err})`;
      }
    }
  }

  // Render archive table
  $("pkg-entries-body").innerHTML = preview.entries
    .map(
      (e) =>
        `<tr><td><code>${escapeHtml(e.name)}</code></td><td class="num">${formatBytes(e.uncompressed_bytes)}</td><td class="num">${formatBytes(e.compressed_bytes)}</td></tr>`
    )
    .join("");

  recordRecent(preview);
  await renderPayloadEntry(activePayloadEntry);
  await renderNoteInReader(preview);
  try { const idxRaw = await readSnoteTextEntry(preview.file_path, "search_index.json"); await notifySearchOfOpenedNote(preview, JSON.parse(idxRaw)); } catch { await notifySearchOfOpenedNote(preview, null); }
  switchView("reader");
}

async function handleOpenNativePath(filePath) {
  try {
    clearBanner();
    const preview = await openSnoteByPath(filePath);
    await renderPackagePreview(preview);
    showBanner(`Loaded ${preview.file_name} (${preview.stats.total_entries} archive entries).`, preview.validation.is_valid ? "ok" : "warn");
  } catch (err) {
    showBanner(`Failed to open .snote file: ${err.message || err}`, "err");
  }
}

async function handleOpenBrowserFile(file) {
  if (!file) return;
  try {
    clearBanner();
    const preview = await openSnoteFromFileObject(file);
    await renderPackagePreview(preview);
    showBanner(`Loaded ${preview.file_name} in browser preview mode.`, preview.validation.is_valid ? "ok" : "warn");
  } catch (err) {
    showBanner(`Failed to parse .snote archive: ${err.message || err}`, "err");
  }
}

async function triggerFileOpen() {
  if (hasNativeOpenDialog()) {
    const selected = await pickSnotePathNative();
    if (selected) {
      await handleOpenNativePath(selected);
    }
  } else {
    // Works in standalone Chrome AND as a safe fallback inside Tauri WebView.
    $("browser-file-input").click();
  }
}

async function drainPendingOpens() {
  const paths = await getPendingOpenPaths();
  if (paths.length > 0) {
    await handleOpenNativePath(paths[paths.length - 1]);
  }
}

function wireEvents() {
  document.querySelectorAll(".nav-btn").forEach((btn) => {
    btn.addEventListener("click", () => switchView(btn.dataset.view));
  });

  $("theme-toggle").addEventListener("click", () => {
    const current = document.documentElement.getAttribute("data-theme") || "dark";
    applyTheme(current === "dark" ? "light" : "dark");
  });

  $("open-snote-btn").addEventListener("click", triggerFileOpen);
  $("drop-open-btn").addEventListener("click", triggerFileOpen);

  $("browser-file-input").addEventListener("change", async (event) => {
    const file = event.target.files?.[0];
    await handleOpenBrowserFile(file);
    event.target.value = "";
  });

  const dropZone = $("drop-zone");
  dropZone.addEventListener("dragover", (e) => {
    e.preventDefault();
    dropZone.classList.add("is-dragover");
  });
  dropZone.addEventListener("dragleave", () => dropZone.classList.remove("is-dragover"));
  dropZone.addEventListener("drop", async (e) => {
    e.preventDefault();
    dropZone.classList.remove("is-dragover");
    const file = e.dataTransfer?.files?.[0];
    if (file) {
      await handleOpenBrowserFile(file);
    }
  });

  $("payload-tabs").addEventListener("click", async (e) => {
    const btn = e.target.closest(".pill");
    if (btn && btn.dataset.entry) {
      await renderPayloadEntry(btn.dataset.entry);
    }
  });

  $("clear-recent-btn").addEventListener("click", () => {
    localStorage.removeItem(RECENT_KEY);
    renderRecent();
  });

  $("settings-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const updated = {
      batch_name: $("set-batch").value.trim(),
      platform: $("set-platform").value.trim(),
      teacher_name: $("set-teacher").value.trim(),
      checkpoint_minutes: Math.min(30, Math.max(5, Number($("set-checkpoint").value) || 12)),
      debounce_seconds: Math.min(15, Math.max(1, Number($("set-debounce").value) || 4)),
      learning_policy: $("set-learning-policy").value,
      openrouter_url: $("set-openrouter-url").value.trim() || DEFAULT_SETTINGS.openrouter_url,
    };
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(updated));
    showBanner("Preferences saved locally on this device.", "ok");
  });

  $("reset-settings-btn").addEventListener("click", () => {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(DEFAULT_SETTINGS));
    populateSettingsForm(DEFAULT_SETTINGS);
    showBanner("Preferences reset to defaults.", "ok");
  });

  // Re-check Android intent marker / pending opens whenever window regains focus.
  window.addEventListener("focus", () => {
    if (isTauriRuntime()) {
      drainPendingOpens().catch(() => {});
    }
  });
}

async function init() {
  applyTheme(localStorage.getItem(THEME_KEY) || "dark");
  populateSettingsForm(loadSettings());
  renderRoadmap();
  renderRecent();
  wireEvents();
  await initCaptureUi(showBanner, loadSettings);
  await initDetectorUi(showBanner);
  await initSubtitlesUi(showBanner);
  await initPipelineUi(showBanner, loadSettings);
  initNoteReaderUi(switchView);
  initThemeStudio(showBanner);
  await initSearchUi(showBanner, switchView);

  try {
    const info = await getAppInfo();
    $("runtime-badge").textContent =
      info.runtime_mode === "tauri-v2" ? `Tauri v2 · ${info.os}` : "Browser Preview Mode";

    renderKvList($("env-summary"), [
      ["App", `${info.name} v${info.version}`],
      ["Runtime", info.runtime_mode],
      ["OS / Arch", `${info.os} / ${info.arch}`],
      ["Schema Target", `v${info.snote_schema_version}`],
      ["Offline Capable", "Yes (zero CDN dependencies)"],
    ]);

    const dirs = await getWorkspaceDirs();
    if (dirs) {
      renderKvList($("workspace-summary"), [
        ["Root", dirs.root],
        ["Library", dirs.library],
        ["Subtitles", dirs.subtitles],
        ["Dictionary", dirs.dictionary],
        ["Graphs", dirs.graph],
        ["Temp Captures", dirs.recordings_tmp],
        ["Exports", dirs.exports],
      ]);
    } else {
      renderKvList($("workspace-summary"), [
        ["Mode", "Standalone browser (no local FS dirs)"],
        ["Tip", "Build via GitHub Actions for full Windows .exe & Android .apk storage"],
      ]);
    }

    if (isTauriRuntime()) {
      await drainPendingOpens();
    }
  } catch (err) {
    showBanner(`Initialization issue: ${err.message || err}`, "warn");
  }
}

init();
