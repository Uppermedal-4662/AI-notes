/**
 * AutoNotes v1.1.0 Main UI Controller.
 */

import {
  getAppInfo,
  getPendingOpenPaths,
  getWorkspaceDirs,
  hasNativeOpenDialog,
  isAndroidRuntime,
  isTauriRuntime,
  listLibrarySnotes,
  openSnoteByPath,
  openSnoteFromFileObject,
  pickSnotePathNative,
  readSnoteImageDataUrl,
  readSnoteTextEntry,
  exportFullBackupZip,
  exportSingleFileToExports,
  restoreFullBackupFile,
  saveImportedSnoteFile,
} from "./bridge.js";
import { formatBytes, formatDisplayTitle, formatDuration } from "./snote-schema.js";
import { initCaptureUi } from "./capture-ui.js";
import { initDetectorUi } from "./detector-ui.js";
import { initSubtitleDownloadButton, initSubtitlesUi } from "./subtitle-player.js";
import { initPipelineUi } from "./pipeline-ui.js";
import { initNoteReaderUi, renderNoteInReader } from "./note-viewer.js";
import { initThemeStudio, toggleQuickLightDark } from "./theme-studio.js";
import { initSearchUi, notifySearchOfOpenedNote } from "./search-ui.js";
import { initAiRouterUi } from "./ai-router-ui.js";
import { initObsidianStudioUi, setActiveSnoteForObsidianExport } from "./obsidian-editor.js";
import { initGraphViewUi, setActiveSnoteForGraph } from "./graph-view.js";
import { initTutorialUi, loadBuiltInDemoNote } from "./tutorial.js";
import { initSessionPickers } from "./session-picker.js";
import { initCloudSyncUi } from "./cloud-sync.js";

const SETTINGS_KEY = "autonotes.settings.v1";
const RECENT_KEY = "autonotes.recent.v1";
const DEV_MODE_KEY = "autonotes.dev_mode.v1";

const DEFAULT_SETTINGS = {
  batch_name: "",
  platform: "Browser Live Class",
  teacher_name: "",
  checkpoint_minutes: 12,
  debounce_seconds: 4,
  learning_policy: "offline_app_only",
  openrouter_url: "https://openrouter.ai/api/v1",
};

const VIEW_HEADERS = {
  library: ["Library & .snote Loader", "Open any Smart or Personal .snote package directly offline."],
  capture: ["Live Capture", "OS-level screen & playback audio capture with floating controls."],
  detector: ["Page Detector", "Smart white/blackboard & webinar page-flip detection with teacher-motion filtering."],
  subtitles: ["Subtitles & STT", "Hinglish STT, local speaker/[Overlap] diarization & Live/Recorded Auto-Sync player."],
  builder: ["AI Note Builder", "Multi-provider AI router (per-task, per-subject & per-batch) and .snote generator."],
  reader: ["Note Reader", "Interactive Smart & Personal notes with math, bounding boxes, diagrams & click-to-define."],
  search: ["Hybrid Search & RAG", "Offline BM25 + Factual Multi-Tags + Local Vector + Auto-Learning across 100s of .snote files."],
  obsidian: ["Obsidian Studio", "Built-in Markdown editor with [[wikilinks]], backlinks, callouts, math & .snote conversion."],
  graph: ["Knowledge Graph", "Interactive Local (single .snote) & Global (all .snote + vault) concept graph."],
  inspector: ["Package Inspector", "Developer view for metadata, validation checks, board images, and raw payloads."],
  settings: ["Settings", "Theme Studio, Developer Mode, Tutorial replay, and local preferences."],
};

let activePackage = null;
let activePayloadEntry = "manifest.json";

const $ = (id) => document.getElementById(id);

function showBanner(message, level = "ok") {
  const banner = $("status-banner");
  if (!banner) return;
  banner.textContent = message;
  banner.className = `banner is-${level}`;
  banner.hidden = false;
}

function clearBanner() {
  const banner = $("status-banner");
  if (!banner) return;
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

function isDevModeEnabled() {
  return localStorage.getItem(DEV_MODE_KEY) === "true";
}

function applyDevMode(enabled) {
  const flag = Boolean(enabled);
  localStorage.setItem(DEV_MODE_KEY, flag ? "true" : "false");
  document.documentElement.setAttribute("data-dev-mode", flag ? "true" : "false");
  const toggle = $("set-dev-mode");
  if (toggle) toggle.checked = flag;
  if (!flag && $("view-inspector")?.classList.contains("is-active")) {
    switchView("library");
  }
}

function switchView(viewName) {
  if (viewName === "inspector" && !isDevModeEnabled()) {
    viewName = "library";
  }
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

function makeNoteListRow(item, onOpen) {
  const row = document.createElement("div");
  row.className = "recent-item is-clickable";
  row.tabIndex = 0;

  const meta = document.createElement("div");
  meta.className = "recent-meta";
  meta.innerHTML = `<strong>${escapeHtml(item.display_title)}</strong><span>${escapeHtml(String(item.mode || "smart").toUpperCase())} · ${escapeHtml(item.class_date || "")} · ${formatBytes(item.size_bytes)} · ${escapeHtml(item.file_name)}</span>`;

  const action = document.createElement("button");
  action.className = "secondary-btn small";
  action.type = "button";
  action.textContent = "Open";

  const trigger = async (e) => {
    if (e) e.stopPropagation();
    await onOpen(item);
  };
  row.addEventListener("click", trigger);
  action.addEventListener("click", trigger);
  row.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      trigger();
    }
  });

  row.append(meta, action);
  return row;
}

async function openSavedOrRecentItem(item) {
  if (item.file_path === "builtin_demo_optics.snote") {
    await loadBuiltInDemoNote(renderPackagePreview, showBanner);
    return;
  }
  const hasRealPath = Boolean(
    item.file_path &&
      (item.file_path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(item.file_path))
  );
  if (isTauriRuntime() && hasRealPath) {
    await handleOpenNativePath(item.file_path);
  } else {
    showBanner(`Select '${item.file_name}' to reload it into the Reader.`, "warn");
    $("browser-file-input").click();
  }
}

async function renderLibraryList() {
  const container = $("library-list");
  if (!container) return;
  try {
    const items = await listLibrarySnotes();
    if (!items || items.length === 0) {
      container.innerHTML = `<p class="muted small">No saved notes in your local Library yet. Open any <code>.snote</code> file (it saves automatically) or build one in Builder.</p>`;
      return;
    }
    container.innerHTML = "";
    for (const item of items) {
      container.appendChild(makeNoteListRow(item, openSavedOrRecentItem));
    }
  } catch {
    container.innerHTML = `<p class="muted small">Open a <code>.snote</code> file or try the Built-in Demo Note above.</p>`;
  }
}

function renderRecent() {
  const container = $("recent-list");
  if (!container) return;
  const list = loadRecent();
  if (list.length === 0) {
    container.innerHTML = `<p class="muted small">No .snote files opened yet. Tap <strong>Try Built-in Demo Note</strong> above or open your own.</p>`;
    return;
  }
  container.innerHTML = "";
  for (const item of list) {
    container.appendChild(makeNoteListRow(item, openSavedOrRecentItem));
  }
}

function renderKvList(el, pairs) {
  if (!el) return;
  el.innerHTML = pairs
    .map(([k, v]) => `<dt>${escapeHtml(k)}</dt><dd>${escapeHtml(v)}</dd>`)
    .join("");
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

  $("pkg-entries-body").innerHTML = preview.entries
    .map(
      (e) =>
        `<tr><td><code>${escapeHtml(e.name)}</code></td><td class="num">${formatBytes(e.uncompressed_bytes)}</td><td class="num">${formatBytes(e.compressed_bytes)}</td></tr>`
    )
    .join("");

  recordRecent(preview);
  await renderPayloadEntry(activePayloadEntry);
  await renderNoteInReader(preview);
  setActiveSnoteForObsidianExport(preview);
  setActiveSnoteForGraph(preview);
  try {
    const idxRaw = await readSnoteTextEntry(preview.file_path, "search_index.json");
    await notifySearchOfOpenedNote(preview, JSON.parse(idxRaw));
  } catch {
    await notifySearchOfOpenedNote(preview, null);
  }
  await renderLibraryList();
  switchView("reader");
}

async function handleOpenNativePath(filePath) {
  if (String(filePath || "").startsWith("content://")) {
    showBanner("Select the .snote file via the picker to import it cleanly into your Library.", "warn");
    $("browser-file-input").click();
    return;
  }
  try {
    clearBanner();
    const preview = await openSnoteByPath(filePath);
    await renderPackagePreview(preview);
    showBanner(`Opened ${preview.file_name}.`, preview.validation.is_valid ? "ok" : "warn");
  } catch (err) {
    showBanner(`Failed to open .snote file: ${err.message || err}`, "err");
  }
}

async function handleOpenBrowserFile(file) {
  if (!file) return;
  try {
    clearBanner();
    const preview = isTauriRuntime()
      ? await saveImportedSnoteFile(file)
      : await openSnoteFromFileObject(file);
    await renderPackagePreview(preview);
    showBanner(
      isTauriRuntime()
        ? `Imported & opened ${preview.file_name} (saved in your Library for 1-tap access).`
        : `Loaded ${preview.file_name} in browser preview mode.`,
      preview.validation.is_valid ? "ok" : "warn"
    );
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

  $("theme-toggle")?.addEventListener("click", () => {
    const next = toggleQuickLightDark();
    showBanner(`Switched to '${next.label}'.`, "ok");
  });

  $("open-snote-btn")?.addEventListener("click", triggerFileOpen);
  $("drop-open-btn")?.addEventListener("click", triggerFileOpen);
  $("refresh-library-btn")?.addEventListener("click", () => renderLibraryList());


  // v1.2.0 Storage Cleanup Toggles
  const bindToggle = (id, key, defaultOn) => {
    const el = $(id);
    if (!el) return;
    const saved = localStorage.getItem(key);
    el.checked = saved === null ? defaultOn : saved === "true";
    el.addEventListener("change", () => {
      localStorage.setItem(key, el.checked ? "true" : "false");
    });
  };
  bindToggle("set-prune-frames", "autonotes.prune_frames.v1", true);
  bindToggle("set-auto-del-audio", "autonotes.auto_del_audio.v1", true);
  bindToggle("set-auto-clean-build", "autonotes.auto_clean_post_build.v1", false);

  // v1.2.0 Export open .snote to exports/
  $("reader-export-snote-btn")?.addEventListener("click", async () => {
    if (!activePackage) return;
    try {
      const dest = await exportSingleFileToExports(activePackage.file_path, activePackage.file_name);
      if (dest) {
        showBanner(`Exported '${activePackage.file_name}' to ${dest}.`, "ok");
      } else {
        showBanner("Direct file export runs in the installed Windows .exe or Android .apk.", "warn");
      }
    } catch (err) {
      showBanner(`Export failed: ${err.message || err}`, "err");
    }
  });

  // v1.2.0 Full Backup & Restore (.zip)
  $("backup-export-btn")?.addEventListener("click", async () => {
    try {
      const includeKeys = Boolean($("backup-include-keys")?.checked);
      const snapshot = {
        schema_version: "1.2",
        exported_at: new Date().toISOString(),
        settings: loadSettings(),
        dev_mode: isDevModeEnabled(),
        theme: JSON.parse(localStorage.getItem("autonotes.theme_studio.v1") || "null"),
      };
      if (includeKeys) {
        snapshot.ai_router = JSON.parse(localStorage.getItem("autonotes.ai_router.v2") || "null");
        snapshot.stt_config = JSON.parse(localStorage.getItem("autonotes.stt_config.v1") || "null");
      }
      const res = await exportFullBackupZip(JSON.stringify(snapshot, null, 2));
      showBanner(`Full backup saved (${res.files_included} files, ${formatBytes(res.size_bytes)}) -> ${res.backup_path}`, "ok");
    } catch (err) {
      showBanner(`Backup export failed: ${err.message || err}`, "err");
    }
  });

  $("backup-restore-btn")?.addEventListener("click", () => $("backup-restore-input")?.click());
  $("backup-restore-input")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const res = await restoreFullBackupFile(file);
      if (res.settings_snapshot_json) {
        try {
          const snap = JSON.parse(res.settings_snapshot_json);
          if (snap.settings) localStorage.setItem(SETTINGS_KEY, JSON.stringify(snap.settings));
          if (snap.theme) localStorage.setItem("autonotes.theme_studio.v1", JSON.stringify(snap.theme));
          if (snap.ai_router) localStorage.setItem("autonotes.ai_router.v2", JSON.stringify(snap.ai_router));
          if (snap.stt_config) localStorage.setItem("autonotes.stt_config.v1", JSON.stringify(snap.stt_config));
        } catch {
          // ignore malformed snapshot
        }
      }
      await renderLibraryList();
      showBanner(`Restored ${res.files_restored} file(s) from '${file.name}'. Reloading Library...`, "ok");
    } catch (err) {
      showBanner(`Restore failed: ${err.message || err}`, "err");
    }
    e.target.value = "";
  });

  $("settings-demo-btn")?.addEventListener("click", async () => {
    await loadBuiltInDemoNote(renderPackagePreview, showBanner);
  });

  $("set-dev-mode")?.addEventListener("change", (e) => {
    const on = Boolean(e.target.checked);
    applyDevMode(on);
    showBanner(
      on
        ? "Developer Mode enabled — Runtime Info, Workspace Paths & Raw Inspector are now visible."
        : "Developer Mode disabled — hidden technical diagnostics for a clean study UI.",
      "ok"
    );
  });

  $("browser-file-input")?.addEventListener("change", async (event) => {
    const file = event.target.files?.[0];
    await handleOpenBrowserFile(file);
    event.target.value = "";
  });

  const dropZone = $("drop-zone");
  dropZone?.addEventListener("dragover", (e) => {
    e.preventDefault();
    dropZone.classList.add("is-dragover");
  });
  dropZone?.addEventListener("dragleave", () => dropZone.classList.remove("is-dragover"));
  dropZone?.addEventListener("drop", async (e) => {
    e.preventDefault();
    dropZone.classList.remove("is-dragover");
    const file = e.dataTransfer?.files?.[0];
    if (file) {
      await handleOpenBrowserFile(file);
    }
  });

  $("payload-tabs")?.addEventListener("click", async (e) => {
    const btn = e.target.closest(".pill");
    if (btn && btn.dataset.entry) {
      await renderPayloadEntry(btn.dataset.entry);
    }
  });

  $("clear-recent-btn")?.addEventListener("click", () => {
    localStorage.removeItem(RECENT_KEY);
    renderRecent();
  });

  $("settings-form")?.addEventListener("submit", (e) => {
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

  $("reset-settings-btn")?.addEventListener("click", () => {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(DEFAULT_SETTINGS));
    populateSettingsForm(DEFAULT_SETTINGS);
    showBanner("Preferences reset to defaults.", "ok");
  });

  window.addEventListener("focus", () => {
    if (isTauriRuntime()) {
      drainPendingOpens().catch(() => {});
    }
  });
}

async function init() {
  document.documentElement.dataset.platform = isAndroidRuntime() ? "android" : "desktop";
  applyDevMode(isDevModeEnabled());
  populateSettingsForm(loadSettings());
  renderRecent();
  wireEvents();

  initThemeStudio(showBanner);
  await initCaptureUi(showBanner, loadSettings);
  await initDetectorUi(showBanner);
  await initSubtitlesUi(showBanner);
  initSubtitleDownloadButton(showBanner);
  await initSessionPickers(showBanner);
  initCloudSyncUi(showBanner, renderLibraryList);
  initAiRouterUi(showBanner);
  await initPipelineUi(showBanner, loadSettings);
  initNoteReaderUi(switchView);
  await initSearchUi(showBanner, switchView);
  await initObsidianStudioUi(showBanner);
  await initGraphViewUi(showBanner);
  initTutorialUi(switchView, renderPackagePreview, showBanner);
  await renderLibraryList();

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
        ["Backups", dirs.backups || "—"],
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
