/**
 * Runtime adapter bridging the WebView UI cleanly across both:
 * 1) Tauri 2 native runtime (Windows & Android via `window.__TAURI__`)
 * 2) Plain standalone browser preview (Chrome on PC/Android)
 */

import { inspectSnoteFileInBrowser } from "./snote-schema.js";

let browserActiveEntries = null;
let browserDictionary = { schema_version: "1.0", entries: {} };
let browserVaultLines = [];
const BROWSER_WEIGHTS_KEY = "autonotes.learning_weights.preview.v1";

let browserCaptureState = {
  active: false,
  session_id: null,
  session_dir: null,
  backend: "browser-preview-dry-run",
  target_id: null,
  started_ms: 0,
  pause_video: false,
  pause_audio: false,
  frames_saved: 0,
  audio_chunks_saved: 0,
  manual_page_marks: 0,
  timer: null,
};

export function isTauriRuntime() {
  return Boolean(window.__TAURI__ && window.__TAURI__.core && typeof window.__TAURI__.core.invoke === "function");
}

export function isAndroidRuntime() {
  return /android/i.test(navigator.userAgent || "");
}

export function hasNativeOpenDialog() {
  // On Android, native dialog returns content:// URIs that Rust File::open cannot read directly;
  // use WebView <input type="file"> instead so Android ContentResolver streams the bytes cleanly.
  if (isAndroidRuntime()) return false;
  return Boolean(isTauriRuntime() && window.__TAURI__.dialog && typeof window.__TAURI__.dialog.open === "function");
}

function invoke(cmd, args = {}) {
  return window.__TAURI__.core.invoke(cmd, args);
}

// --- Phase 1 Bridges ---

export async function getAppInfo() {
  if (isTauriRuntime()) return invoke("get_app_info");
  return {
    name: "AutoNotes",
    version: "1.2.0",
    os: navigator.platform || "browser",
    arch: "webview",
    snote_schema_version: "1.0",
    runtime_mode: "browser-preview",
  };
}

export async function getWorkspaceDirs() {
  if (!isTauriRuntime()) return null;
  return invoke("list_workspace_dirs");
}

export async function getPendingOpenPaths() {
  if (!isTauriRuntime()) return [];
  return invoke("get_pending_open_paths");
}

export async function pickSnotePathNative() {
  if (!hasNativeOpenDialog()) return null;
  const selected = await window.__TAURI__.dialog.open({
    multiple: false,
    directory: false,
    title: "Open AutoNotes Package (.snote)",
    filters: [{ name: "AutoNotes Package", extensions: ["snote", "zip"] }],
  });
  return typeof selected === "string" ? selected : null;
}

export async function openSnoteByPath(path) {
  browserActiveEntries = null;
  return invoke("open_snote_package", { path });
}

export async function openSnoteFromFileObject(file) {
  const { preview, byName } = await inspectSnoteFileInBrowser(file);
  browserActiveEntries = byName;
  return preview;
}

export async function readSnoteTextEntry(filePath, entryName) {
  if (isTauriRuntime() && !browserActiveEntries) {
    return invoke("read_snote_text_entry", { path: filePath, entryName });
  }
  if (!browserActiveEntries) throw new Error("No browser archive currently loaded.");
  const entry = browserActiveEntries.get(entryName);
  if (!entry) throw new Error(`Entry '${entryName}' is not present in this .snote archive.`);
  const raw = await entry.getBytes();
  return new TextDecoder("utf-8").decode(raw);
}

export async function readSnoteImageDataUrl(filePath, entryName) {
  if (isTauriRuntime() && !browserActiveEntries) {
    return invoke("read_snote_image_data_url", { path: filePath, entryName });
  }
  if (!browserActiveEntries) throw new Error("No browser archive currently loaded.");
  const entry = browserActiveEntries.get(entryName);
  if (!entry) throw new Error(`Image '${entryName}' not found.`);
  const bytes = await entry.getBytes();
  const lower = entryName.toLowerCase();
  const mime = lower.endsWith(".webp") ? "image/webp" : lower.endsWith(".png") ? "image/png" : "image/jpeg";
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return `data:${mime};base64,${btoa(binary)}`;
}

// --- Phase 2 Capture Bridges ---

function browserCaptureSnapshot() {
  const elapsed = browserCaptureState.active ? Math.floor((Date.now() - browserCaptureState.started_ms) / 1000) : 0;
  return {
    active: browserCaptureState.active,
    session_id: browserCaptureState.session_id,
    session_dir: browserCaptureState.session_dir,
    backend: browserCaptureState.backend,
    target_id: browserCaptureState.target_id,
    elapsed_seconds: elapsed,
    pause_video: browserCaptureState.pause_video,
    pause_audio: browserCaptureState.pause_audio,
    frames_saved: browserCaptureState.frames_saved,
    audio_chunks_saved: browserCaptureState.audio_chunks_saved,
    manual_page_marks: browserCaptureState.manual_page_marks,
  };
}

export async function listCaptureTargets() {
  if (isTauriRuntime()) return invoke("list_capture_targets");
  return [{ id: "browser:preview", kind: "preview", label: "Browser Preview Mode (Dry-Run UI Test)" }];
}

export async function startCaptureSession(request) {
  if (isTauriRuntime()) return invoke("start_capture_session", { request });
  if (browserCaptureState.timer) clearInterval(browserCaptureState.timer);
  const now = Date.now();
  browserCaptureState = {
    active: true,
    session_id: `preview_${now}`,
    session_dir: "(Browser preview mode — no files written to disk)",
    backend: "browser-preview-dry-run",
    target_id: request.target_id,
    started_ms: now,
    pause_video: false,
    pause_audio: false,
    frames_saved: 0,
    audio_chunks_saved: 0,
    manual_page_marks: 0,
    timer: setInterval(() => {
      if (!browserCaptureState.pause_video) browserCaptureState.frames_saved += 1;
      const elapsed = Math.floor((Date.now() - browserCaptureState.started_ms) / 1000);
      if (!browserCaptureState.pause_audio && elapsed > 0 && elapsed % (request.audio_chunk_seconds || 15) === 0) {
        browserCaptureState.audio_chunks_saved += 1;
      }
    }, 1000),
  };
  return browserCaptureSnapshot();
}

export async function setCapturePause(request) {
  if (isTauriRuntime()) return invoke("set_capture_pause", { request });
  if (request.pause_both !== null && request.pause_both !== undefined) {
    browserCaptureState.pause_video = request.pause_both;
    browserCaptureState.pause_audio = request.pause_both;
  }
  if (request.pause_video !== null && request.pause_video !== undefined) {
    browserCaptureState.pause_video = request.pause_video;
  }
  if (request.pause_audio !== null && request.pause_audio !== undefined) {
    browserCaptureState.pause_audio = request.pause_audio;
  }
  return browserCaptureSnapshot();
}

export async function markManualPage(note = null) {
  if (isTauriRuntime()) return invoke("mark_manual_page", { note });
  browserCaptureState.manual_page_marks += 1;
  return browserCaptureSnapshot();
}

export async function getCaptureStatus() {
  if (isTauriRuntime()) return invoke("get_capture_status");
  return browserCaptureSnapshot();
}

export async function stopCaptureSession() {
  if (isTauriRuntime()) return invoke("stop_capture_session");
  if (browserCaptureState.timer) clearInterval(browserCaptureState.timer);
  const summary = {
    frames_saved: browserCaptureState.frames_saved,
    audio_chunks_saved: browserCaptureState.audio_chunks_saved,
    manual_page_marks: browserCaptureState.manual_page_marks,
  };
  browserCaptureState.active = false;
  browserCaptureState.timer = null;
  return summary;
}

// --- Phase 3 Page Detector Bridges ---

export async function getDefaultDetectorConfig() {
  if (isTauriRuntime()) return invoke("get_default_detector_config");
  return {
    page_number_roi: { x: 0.86, y: 0.9, w: 0.12, h: 0.08 },
    debounce_seconds: 4,
    rolling_buffer_frames: 10,
    flip_hash_threshold: 14,
    revisit_hash_threshold: 8,
    background_diff_threshold: 0.22,
    max_output_width: 1280,
  };
}

export async function analyzeCaptureSession(sessionDir, config = null) {
  if (isTauriRuntime()) return invoke("analyze_capture_session", { sessionDir, config });
  return {
    schema_version: "1.0",
    session_dir: sessionDir || "(browser-preview)",
    total_frames_analyzed: 18,
    debounced_accidental_flips: 1,
    revisit_merges: 1,
    manual_splits_applied: 0,
    pages: [
      { page_id: 1, detected_page_number: 5, dhash_hex: "00ff00ff00ff00ff", base_bg_rgb: [20, 28, 40], image_file: "pages/p01.webp", image_bytes: 18420, first_seen_ms: 0, last_seen_ms: 17000, revisit_count: 1 },
      { page_id: 2, detected_page_number: 6, dhash_hex: "ffff0000ffff0000", base_bg_rgb: [20, 28, 40], image_file: "pages/p02.webp", image_bytes: 21105, first_seen_ms: 7000, last_seen_ms: 11000, revisit_count: 0 },
    ],
    spans: [
      { page_id: 1, start_ms: 0, end_ms: 6000, is_revisit: false, trigger: "initial" },
      { page_id: 2, start_ms: 7000, end_ms: 11000, is_revisit: false, trigger: "roi_page_number:5->6" },
      { page_id: 1, start_ms: 12000, end_ms: 17000, is_revisit: true, trigger: "roi_page_number:6->5 (page_number_revisit)" },
    ],
  };
}

export async function previewSessionFrame(sessionDir, frameIndex = 0) {
  if (isTauriRuntime()) return invoke("preview_session_frame", { sessionDir, frameIndex });
  return null;
}

// --- Phase 4 Subtitle & Diarization Bridges ---

export async function diarizeSessionAudio(sessionDir, chunkSeconds = 15) {
  if (isTauriRuntime() && sessionDir) return invoke("diarize_session_audio", { sessionDir, chunkSeconds });
  return [
    { start_ms: 0, end_ms: 4200, speaker: "Teacher", is_overlap: false, overlap_speakers: [], rms_db: -18.0 },
    { start_ms: 4500, end_ms: 7800, speaker: "Student A", is_overlap: false, overlap_speakers: [], rms_db: -22.0 },
    { start_ms: 7600, end_ms: 11200, speaker: "Teacher", is_overlap: true, overlap_speakers: ["Teacher", "Student A"], rms_db: -16.5 },
  ];
}

export async function listSessionAudioChunks(sessionDir) {
  if (isTauriRuntime() && sessionDir) return invoke("list_session_audio_chunks", { sessionDir });
  return [];
}

export async function readAudioChunkBase64(wavPath) {
  return invoke("read_audio_chunk_base64", { wavPath });
}

export async function exportSessionSubtitles(sessionDir, baseName, cues) {
  if (isTauriRuntime()) return invoke("export_session_subtitles", { sessionDir, baseName, cues });
  const overlaps = cues.filter((c) => c.is_overlap).length;
  const speakers = new Set(cues.map((c) => c.speaker));
  return {
    srt_path: `(preview)/${baseName}.srt`,
    vtt_path: `(preview)/${baseName}.vtt`,
    transcript_json_path: null,
    cue_count: cues.length,
    overlap_count: overlaps,
    speaker_count: speakers.size,
  };
}

export async function listStandaloneSubtitles() {
  if (isTauriRuntime()) return invoke("list_standalone_subtitles");
  return [];
}

export async function readStandaloneSubtitleCues(filePath) {
  return invoke("read_standalone_subtitle_cues", { filePath });
}

// --- Phase 5 Builder & Study Dictionary Bridges ---

export async function loadStudyDictionary() {
  if (isTauriRuntime()) return invoke("load_study_dictionary");
  try {
    const raw = localStorage.getItem("autonotes.study_dict.preview.v1");
    if (raw) browserDictionary = JSON.parse(raw);
  } catch {
    // ignore
  }
  return browserDictionary;
}

export async function upsertStudyDictionaryEntries(entries) {
  if (isTauriRuntime()) return invoke("upsert_study_dictionary_entries", { entries });
  for (const e of entries) {
    const id = (e.term_id || e.term || "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
    if (!id) continue;
    browserDictionary.entries[id] = { ...e, term_id: id };
  }
  localStorage.setItem("autonotes.study_dict.preview.v1", JSON.stringify(browserDictionary));
  return browserDictionary;
}

export async function readSessionForPipeline(sessionDir) {
  if (isTauriRuntime() && sessionDir) return invoke("read_session_for_pipeline", { sessionDir });
  return {
    session_dir: sessionDir || "(browser-preview)",
    session_manifest: null,
    page_timeline: null,
    transcript_cues: [],
    subtitles_srt: "",
    page_images: [],
  };
}

export async function buildSnotePackage(request) {
  if (isTauriRuntime()) return invoke("build_snote_package", { request });
  const approxSize = JSON.stringify(request).length;
  return {
    snote_path: `(browser-preview)/library/${request.output_file_name}`,
    file_name: request.output_file_name,
    archive_size_bytes: approxSize,
    mode: request.manifest.mode,
    page_images_bundled: 0,
    dict_terms_cached: Object.keys(browserDictionary.entries).length,
    fallback_pdf_bytes: 1420,
  };
}

// --- Phase 7 Hybrid Search & RAG Bridges (Native Rust + Browser Fallback) ---

function loadBrowserWeights() {
  try {
    const raw = localStorage.getItem(BROWSER_WEIGHTS_KEY);
    if (raw) return JSON.parse(raw);
  } catch {
    // ignore
  }
  return { query_boosts: {}, tag_boosts: {}, total_feedback_events: 0 };
}

function saveBrowserWeights(w) {
  localStorage.setItem(BROWSER_WEIGHTS_KEY, JSON.stringify(w));
}

function jsTokenize(str) {
  return String(str || "")
    .toLowerCase()
    .replaceAll("'", "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter((w) => w.length >= 2)
    .map((w) => (w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w));
}

function jsDamerau(a, b) {
  const m = a.length;
  const n = b.length;
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 0; i <= m; i += 1) dp[i][0] = i;
  for (let j = 0; j <= n; j += 1) dp[0][j] = j;
  for (let i = 1; i <= m; i += 1) {
    for (let j = 1; j <= n; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        dp[i][j] = Math.min(dp[i][j], dp[i - 2][j - 2] + 1);
      }
    }
  }
  return dp[m][n];
}

export async function rebuildVaultSearchIndex() {
  if (isTauriRuntime()) return invoke("rebuild_vault_search_index");
  return getSearchVaultStats();
}

export async function indexSingleSnote(snotePath, preview = null, searchIndexObj = null) {
  if (isTauriRuntime() && snotePath && !browserActiveEntries) {
    return invoke("index_single_snote", { snotePath });
  }
  if (!preview || !searchIndexObj) return getSearchVaultStats();
  const nid = preview.manifest.note_id;
  browserVaultLines = browserVaultLines.filter((l) => l.note_id !== nid);
  for (const l of searchIndexObj.lines || []) {
    browserVaultLines.push({
      doc_key: `${nid}::${l.line_id}`,
      note_id: nid,
      file_path: preview.file_path,
      display_title: preview.manifest.title?.display_title || preview.file_name,
      mode: preview.manifest.mode,
      subject: preview.manifest.title?.subject || "General",
      learning_policy: preview.manifest.learning_policy || "offline_app_only",
      line_id: l.line_id,
      page: l.page || 1,
      section_kind: l.section_kind || "theory",
      text: l.text || "",
      tags: (l.tags || []).map((t) => String(t).toLowerCase()),
      keywords: (l.keywords || []).map((k) => String(k).toLowerCase()),
      source_ref: l.source_ref || "teacher_p01",
      base_weight: Number(l.base_weight) || 1.0,
    });
  }
  return getSearchVaultStats();
}

export async function getSearchVaultStats() {
  if (isTauriRuntime() && browserVaultLines.length === 0) {
    return invoke("get_search_vault_stats");
  }
  const w = loadBrowserWeights();
  const notes = new Set(browserVaultLines.map((l) => l.note_id));
  const tags = [...new Set(browserVaultLines.flatMap((l) => l.tags))].sort();
  const subjects = [...new Set(browserVaultLines.map((l) => l.subject))].sort();
  return {
    indexed_notes: notes.size,
    indexed_lines: browserVaultLines.length,
    unique_tags: tags,
    subjects,
    total_feedback_events: w.total_feedback_events || 0,
  };
}

export async function hybridSearchVault(request) {
  if (isTauriRuntime() && browserVaultLines.length === 0) {
    return invoke("hybrid_search_vault", { request });
  }
  const qTokens = jsTokenize(request.query);
  if (qTokens.length === 0) return [];
  const weights = loadBrowserWeights();
  const qKey = qTokens.join(" ");
  const qBoostMap = weights.query_boosts[qKey] || {};

  const filtered = browserVaultLines.filter((l) => {
    if (request.note_id_filter && l.note_id !== request.note_id_filter) return false;
    if (request.mode_filter && request.mode_filter !== "all" && l.mode !== request.mode_filter) return false;
    if (request.subject_filter && request.subject_filter !== "all" && l.subject.toLowerCase() !== request.subject_filter.toLowerCase()) return false;
    if (request.tag_filter && !l.tags.includes(request.tag_filter.toLowerCase())) return false;
    return true;
  });

  const scored = filtered
    .map((l) => {
      const dTokens = jsTokenize(`${l.text} ${l.tags.join(" ").replaceAll("_", " ")} ${l.keywords.join(" ")}`);
      let kwHits = 0;
      let fuzzySum = 0;
      for (const qt of qTokens) {
        if (dTokens.includes(qt)) kwHits += 1;
        let bestF = 0;
        for (const dt of dTokens) {
          if (qt === dt) { bestF = 1; break; }
          if (qt.length >= 4 && dt.length >= 4 && jsDamerau(qt, dt) <= 2) {
            bestF = Math.max(bestF, 1 - jsDamerau(qt, dt) / Math.max(qt.length, dt.length));
          }
        }
        fuzzySum += bestF;
      }
      const tagTokens = jsTokenize(l.tags.join(" ").replaceAll("_", " "));
      const tagScore = qTokens.filter((qt) => tagTokens.includes(qt)).length / qTokens.length;
      const fuzzy = fuzzySum / qTokens.length;
      const bm25 = kwHits / qTokens.length;
      let learned = qBoostMap[l.doc_key] || 0;
      for (const t of l.tags) {
        if (weights.tag_boosts[t] && weights.tag_boosts[t][l.doc_key]) {
          learned += weights.tag_boosts[t][l.doc_key];
        }
      }
      const total = (bm25 * 0.45 + tagScore * 0.35 + fuzzy * 0.35) * l.base_weight + learned;
      const layers = [];
      if (bm25 > 0) layers.push("Keyword");
      if (tagScore > 0) layers.push("Tag");
      if (fuzzy >= 0.45) layers.push("Fuzzy");
      if (learned > 0) layers.push("Learned");
      return { l, total, bm25, tagScore, fuzzy, learned, layers };
    })
    .filter((x) => x.total > 0.15)
    .sort((a, b) => b.total - a.total)
    .slice(0, request.limit || 25);

  const top = scored[0]?.total || 1;
  return scored.map((x, idx) => ({
    rank: idx + 1,
    confidence_pct: Math.min(99.9, Math.round((x.total / top) * 95 * 10) / 10),
    doc_key: x.l.doc_key,
    note_id: x.l.note_id,
    file_path: x.l.file_path,
    display_title: x.l.display_title,
    mode: x.l.mode,
    subject: x.l.subject,
    learning_policy: x.l.learning_policy,
    line_id: x.l.line_id,
    page: x.l.page,
    section_kind: x.l.section_kind,
    text: x.l.text,
    tags: x.l.tags,
    source_ref: x.l.source_ref,
    matched_layers: x.layers,
    breakdown: { bm25: x.bm25, tag_score: x.tagScore, vector_sim: 0, fuzzy_sim: x.fuzzy, rrf_score: x.total, learned_boost: x.learned },
  }));
}

export async function recordSearchFeedback(request) {
  if (isTauriRuntime() && browserVaultLines.length === 0) {
    return invoke("record_search_feedback", { request });
  }
  const w = loadBrowserWeights();
  const qKey = jsTokenize(request.query).join(" ");
  w.query_boosts[qKey] = w.query_boosts[qKey] || {};
  const delta = request.previous_rank >= 5 ? 0.18 : 0.1;
  w.query_boosts[qKey][request.doc_key] = Math.min(0.5, (w.query_boosts[qKey][request.doc_key] || 0) + delta);
  for (const t of request.tags || []) {
    w.tag_boosts[t] = w.tag_boosts[t] || {};
    w.tag_boosts[t][request.doc_key] = Math.min(0.25, (w.tag_boosts[t][request.doc_key] || 0) + 0.06);
  }
  w.total_feedback_events = (w.total_feedback_events || 0) + 1;
  saveBrowserWeights(w);
  return {
    global_store_updated: true,
    snote_file_modified: false,
    policy_applied: request.learning_policy || "offline_app_only",
    new_query_boost: w.query_boosts[qKey][request.doc_key],
    total_feedback_events: w.total_feedback_events,
  };
}


// --- v1.1.0 Library Import, Demo Loader, Floating HUD & Android Overlay Bridges ---

export function registerInMemorySnoteEntries(byNameMap) {
  browserActiveEntries = byNameMap;
}

export async function saveImportedSnoteFile(file) {
  if (!isTauriRuntime()) {
    return openSnoteFromFileObject(file);
  }
  const buf = await file.arrayBuffer();
  const bytes = new Uint8Array(buf);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  const b64 = btoa(binary);
  browserActiveEntries = null;
  return invoke("save_imported_snote_bytes", {
    fileName: file.name || "imported.snote",
    base64Data: b64,
  });
}

export async function listLibrarySnotes() {
  if (isTauriRuntime()) {
    return invoke("list_library_snotes");
  }
  return [];
}

export async function openFloatingHud() {
  if (isTauriRuntime() && !isAndroidRuntime()) {
    return invoke("open_floating_hud");
  }
  return false;
}

export async function closeFloatingHud() {
  if (isTauriRuntime() && !isAndroidRuntime()) {
    return invoke("close_floating_hud");
  }
}

export async function requestAndroidOverlayPermission() {
  if (isTauriRuntime() && isAndroidRuntime()) {
    return invoke("request_android_overlay_permission");
  }
  return false;
}

// --- Obsidian Markdown Vault & Global Knowledge Graph Bridges ---

const BROWSER_VAULT_KEY = "autonotes.obsidian_vault.preview.v1";

function loadBrowserVault() {
  try {
    const raw = localStorage.getItem(BROWSER_VAULT_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function saveBrowserVault(map) {
  localStorage.setItem(BROWSER_VAULT_KEY, JSON.stringify(map));
}

function slugifyMd(s) {
  return String(s || "untitled-note")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "untitled-note";
}

function extractMdLinks(md) {
  const text = String(md || "");
  const out = new Set();
  let pos = 0;
  while (pos < text.length) {
    const start = text.indexOf("[[", pos);
    if (start === -1) break;
    const end = text.indexOf("]]", start + 2);
    if (end === -1) break;
    const inner = text.slice(start + 2, end);
    const target = inner.split("|")[0].split("#")[0].trim();
    if (target && !target.includes("\n")) {
      out.add(target);
    }
    pos = end + 2;
  }
  return [...out];
}

function extractMdTags(md) {
  const out = new Set();
  const re = new RegExp("(?:^|\\s)#([a-zA-Z][a-zA-Z0-9_/-]+)", "g");
  for (const m of String(md || "").matchAll(re)) {
    out.add(m[1].toLowerCase());
  }
  return [...out];
}

function extractMdTitle(slug, md) {
  const m = String(md || "").match(/^#\s+(.+)$/m);
  return m ? m[1].trim() : slug.replaceAll("-", " ");
}

export async function listObsidianVaultNotes() {
  if (isTauriRuntime()) {
    return invoke("list_obsidian_vault_notes");
  }
  const map = loadBrowserVault();
  return Object.entries(map).map(([slug, content]) => ({
    slug,
    title: extractMdTitle(slug, content),
    file_path: `(preview)/vault/${slug}.md`,
    tags: extractMdTags(content),
    wikilinks: extractMdLinks(content),
    size_bytes: String(content).length,
  }));
}

export async function readObsidianVaultNote(slugOrTitle) {
  if (isTauriRuntime()) {
    return invoke("read_obsidian_vault_note", { slug: slugOrTitle });
  }
  const slug = slugifyMd(slugOrTitle);
  const map = loadBrowserVault();
  if (!(slug in map)) throw new Error(`Note '${slug}.md' not found in preview vault.`);
  const content = map[slug];
  const title = extractMdTitle(slug, content);
  const backlinks = Object.entries(map)
    .filter(([otherSlug, otherContent]) => {
      if (otherSlug === slug) return false;
      return extractMdLinks(otherContent).some(
        (wl) => slugifyMd(wl) === slug || wl.toLowerCase() === title.toLowerCase()
      );
    })
    .map(([otherSlug]) => otherSlug);

  return {
    slug,
    title,
    file_path: `(preview)/vault/${slug}.md`,
    content,
    tags: extractMdTags(content),
    wikilinks: extractMdLinks(content),
    backlinks,
  };
}

export async function saveObsidianVaultNote(slugOrTitle, content) {
  if (isTauriRuntime()) {
    return invoke("save_obsidian_vault_note", { slug: slugOrTitle, content });
  }
  const slug = slugifyMd(slugOrTitle);
  const map = loadBrowserVault();
  map[slug] = content;
  saveBrowserVault(map);
  return readObsidianVaultNote(slug);
}

export async function buildGlobalKnowledgeGraph() {
  if (isTauriRuntime()) {
    return invoke("build_global_knowledge_graph");
  }
  const nodes = new Map();
  const edges = [];
  const addNode = (id, label, kind, group) => {
    if (nodes.has(id)) {
      nodes.get(id).weight += 1;
    } else {
      nodes.set(id, { id, label, kind, group, weight: 1 });
    }
  };

  for (const l of browserVaultLines) {
    const nid = `snote:${l.note_id}`;
    addNode(nid, l.display_title, "snote", l.subject || "Notes");
    if (l.subject) {
      const sid = `subject:${slugifyMd(l.subject)}`;
      addNode(sid, l.subject, "subject", l.subject);
      edges.push({ source: nid, target: sid, relation: "in_subject" });
    }
    for (const tag of (l.tags || []).slice(0, 8)) {
      const tid = `tag:${tag}`;
      addNode(tid, `#${tag}`, "tag", "Tags");
      edges.push({ source: nid, target: tid, relation: "has_tag" });
    }
  }

  for (const n of await listObsidianVaultNotes()) {
    const mid = `md:${n.slug}`;
    addNode(mid, n.title, "markdown", "Vault");
    for (const wl of n.wikilinks) {
      const tid = `md:${slugifyMd(wl)}`;
      addNode(tid, wl, "markdown", "Vault");
      edges.push({ source: mid, target: tid, relation: "wikilink" });
    }
    for (const tag of n.tags) {
      const tid = `tag:${tag}`;
      addNode(tid, `#${tag}`, "tag", "Tags");
      edges.push({ source: mid, target: tid, relation: "has_tag" });
    }
  }

  return {
    schema_version: "1.0",
    scope: "global",
    nodes: [...nodes.values()],
    edges,
  };
}


// --- v1.2.0 Session Picker, Rolling Cleanup, Backup/Restore & Cloud Sync Bridges ---

export async function listCaptureSessions() {
  if (isTauriRuntime()) {
    return invoke("list_capture_sessions");
  }
  return [];
}

export async function pickSessionJsonNative() {
  if (!hasNativeOpenDialog()) return null;
  const selected = await window.__TAURI__.dialog.open({
    multiple: false,
    directory: false,
    title: "Select Capture Session (session.json)",
    filters: [{ name: "Session Manifest", extensions: ["json"] }],
  });
  return typeof selected === "string" ? selected : null;
}

export async function resolveSessionFromJson(jsonPath) {
  if (isTauriRuntime()) {
    return invoke("resolve_session_from_json", { jsonPath });
  }
  return null;
}

export async function deleteAudioChunks(wavPaths) {
  if (isTauriRuntime() && Array.isArray(wavPaths) && wavPaths.length > 0) {
    return invoke("delete_audio_chunks", { wavPaths });
  }
  return 0;
}

export async function cleanupSessionTemp(sessionDir, deleteFrames = true, deleteAudio = true) {
  if (isTauriRuntime() && sessionDir) {
    return invoke("cleanup_session_temp", { sessionDir, deleteFrames, deleteAudio });
  }
  return 0;
}

export async function exportFullBackupZip(settingsSnapshotJson = null) {
  if (isTauriRuntime()) {
    return invoke("export_full_backup_zip", { settingsSnapshotJson });
  }
  const blob = new Blob([settingsSnapshotJson || "{}"], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `AutoNotes-Settings-Backup-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(url);
  return {
    backup_path: "(browser download)",
    file_name: a.download,
    size_bytes: (settingsSnapshotJson || "{}").length,
    files_included: 1,
  };
}

export async function restoreFullBackupFile(file) {
  if (!isTauriRuntime()) {
    const txt = await file.text();
    return { files_restored: 1, settings_snapshot_json: txt };
  }
  const buf = await file.arrayBuffer();
  const bytes = new Uint8Array(buf);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return invoke("restore_full_backup_base64", { base64Data: btoa(binary) });
}

export async function exportSingleFileToExports(sourcePath, preferredName = null) {
  if (isTauriRuntime() && sourcePath) {
    return invoke("export_single_file_to_exports", { sourcePath, preferredName });
  }
  return null;
}

export async function readFileBase64(filePath) {
  if (isTauriRuntime() && filePath) {
    return invoke("read_file_base64", { filePath });
  }
  return null;
}
