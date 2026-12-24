/**
 * Zero-Path Session Picker (Serial IDs A1..A10000, B1.., Search by Teacher/Class/Subject,
 * and 1-tap Browse session.json). Syncs across Pages, Subtitles, and Builder tabs.
 */

import {
  hasNativeOpenDialog,
  listCaptureSessions,
  pickSessionJsonNative,
  resolveSessionFromJson,
} from "./bridge.js";

const $ = (id) => document.getElementById(id);

let cachedSessions = [];
let selectedSessionDir = "";
const listeners = [];

function formatSessionLabel(s) {
  const cls = s.class_number ? `Class ${s.class_number} · ` : "";
  const extra = `${s.frames_count || 0}f · ${s.audio_chunks_count || 0}a`;
  return `[${s.serial_id || "S"}] ${cls}${s.subject || "General"} — ${s.topic || "Lecture"} (${s.teacher_name || "Teacher"} · ${s.class_date || ""}) [${extra}]`;
}

function matchesFilter(s, q) {
  if (!q) return true;
  const hay = [
    s.serial_id,
    s.batch_name,
    s.class_number ? `class ${s.class_number}` : "",
    s.subject,
    s.topic,
    s.teacher_name,
    s.class_date,
    s.session_id,
  ]
    .join(" ")
    .toLowerCase();
  return q
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((tok) => hay.includes(tok));
}

function populateSelect(selectId, query = "") {
  const sel = $(selectId);
  if (!sel) return;
  const filtered = cachedSessions.filter((s) => matchesFilter(s, query));
  sel.innerHTML = "";
  if (filtered.length === 0) {
    const opt = document.createElement("option");
    opt.value = "";
    opt.textContent = cachedSessions.length
      ? "(No sessions match your search)"
      : "(No captured sessions yet — start a Capture first)";
    sel.appendChild(opt);
    return;
  }
  for (const s of filtered) {
    const opt = document.createElement("option");
    opt.value = s.session_dir;
    opt.textContent = formatSessionLabel(s);
    if (s.session_dir === selectedSessionDir) opt.selected = true;
    sel.appendChild(opt);
  }
  if (!selectedSessionDir && filtered[0]) {
    selectedSessionDir = filtered[0].session_dir;
    syncRawPathInputs(selectedSessionDir);
  }
}

function syncRawPathInputs(dir) {
  selectedSessionDir = dir || "";
  for (const id of ["det-session-dir", "sub-session-dir", "pipe-session-dir"]) {
    const el = $(id);
    if (el) el.value = selectedSessionDir;
  }
  for (const selId of ["det-session-select", "sub-session-select", "pipe-session-select"]) {
    const sel = $(selId);
    if (sel && sel.value !== selectedSessionDir) {
      for (const opt of sel.options) {
        if (opt.value === selectedSessionDir) {
          sel.value = selectedSessionDir;
          break;
        }
      }
    }
  }
  const meta = cachedSessions.find((s) => s.session_dir === selectedSessionDir) || null;
  for (const fn of listeners) {
    try {
      fn(selectedSessionDir, meta);
    } catch {
      // ignore listener errors
    }
  }
}

export function onSessionSelected(fn) {
  listeners.push(fn);
}

export function getSelectedSessionDir() {
  return selectedSessionDir;
}

export async function refreshCaptureSessions(preferDir = null) {
  try {
    cachedSessions = await listCaptureSessions();
  } catch {
    cachedSessions = [];
  }
  if (preferDir) {
    selectedSessionDir = preferDir;
  } else if (selectedSessionDir && !cachedSessions.some((s) => s.session_dir === selectedSessionDir)) {
    selectedSessionDir = cachedSessions[0]?.session_dir || "";
  } else if (!selectedSessionDir && cachedSessions[0]) {
    selectedSessionDir = cachedSessions[0].session_dir;
  }

  for (const [selId, searchId] of [
    ["det-session-select", "det-session-search"],
    ["sub-session-select", "sub-session-search"],
    ["pipe-session-select", "pipe-session-search"],
  ]) {
    populateSelect(selId, $(searchId)?.value?.trim() || "");
  }
  if (selectedSessionDir) {
    syncRawPathInputs(selectedSessionDir);
  }
  return cachedSessions;
}

export async function initSessionPickers(showBanner) {
  const configs = [
    { selectId: "det-session-select", searchId: "det-session-search", browseId: "det-browse-json-btn", refreshId: "det-refresh-sessions-btn", rawId: "det-session-dir" },
    { selectId: "sub-session-select", searchId: "sub-session-search", browseId: "sub-browse-json-btn", refreshId: "sub-refresh-sessions-btn", rawId: "sub-session-dir" },
    { selectId: "pipe-session-select", searchId: "pipe-session-search", browseId: "pipe-browse-json-btn", refreshId: "pipe-refresh-sessions-btn", rawId: "pipe-session-dir" },
  ];

  await refreshCaptureSessions();

  for (const cfg of configs) {
    $(cfg.searchId)?.addEventListener("input", (e) => {
      populateSelect(cfg.selectId, e.target.value.trim());
    });

    $(cfg.selectId)?.addEventListener("change", (e) => {
      syncRawPathInputs(e.target.value);
    });

    $(cfg.rawId)?.addEventListener("change", (e) => {
      syncRawPathInputs(e.target.value.trim());
    });

    $(cfg.refreshId)?.addEventListener("click", async () => {
      await refreshCaptureSessions();
      showBanner(`Refreshed sessions (${cachedSessions.length} found).`, "ok");
    });

    $(cfg.browseId)?.addEventListener("click", async () => {
      try {
        if (!hasNativeOpenDialog()) {
          showBanner("Pick a session from the Serial ID dropdown above (native folder browser runs on Windows desktop).", "warn");
          return;
        }
        const jsonPath = await pickSessionJsonNative();
        if (!jsonPath) return;
        const summary = await resolveSessionFromJson(jsonPath);
        if (summary) {
          if (!cachedSessions.some((s) => s.session_dir === summary.session_dir)) {
            cachedSessions.unshift(summary);
          }
          await refreshCaptureSessions(summary.session_dir);
          showBanner(`Loaded session [${summary.serial_id}] ${summary.subject} — ${summary.topic}.`, "ok");
        }
      } catch (err) {
        showBanner(`Could not load session.json: ${err.message || err}`, "err");
      }
    });
  }
}
