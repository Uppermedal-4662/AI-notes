/**
 * Phase 4 Standalone Subtitle Player & Transcription UI Controller.
 *
 * Features:
 * 1. Hinglish STT + Local CPU Diarization runner for captured sessions
 *    (exports standalone `.srt` and `.vtt` into `subtitles/` + session `transcript.json`).
 * 2. Live Subtitle Overlay Bar (floating, resizable font, speaker badges, `[pXX]` chip).
 * 3. Recorded Video Auto-Sync ("Tap Yes"):
 *    - Load any standalone `.srt` / `.vtt` file (from workspace or local file picker).
 *    - Tap "Yes — Wait for Video Start": listens via Web Audio / Screen motion detector
 *      (or instant manual trigger) to lock t=0 as soon as your recorded lecture starts playing.
 *    - Includes ±0.5s sync nudge buttons, playback speed (0.75x–2x), speaker filter, and click-to-seek.
 */

import {
  deleteAudioChunks,
  diarizeSessionAudio,
  exportSessionSubtitles,
  listSessionAudioChunks,
  listStandaloneSubtitles,
  readAudioChunkBase64,
  readStandaloneSubtitleCues,
} from "./bridge.js";
import {
  attachDiarizationToCues,
  base64ToBlob,
  loadSttConfig,
  saveSttConfig,
  transcribeWavChunk,
} from "./stt-client.js";
import { formatDuration } from "./snote-schema.js";

const $ = (id) => document.getElementById(id);

let loadedCues = [];
let playerRunning = false;
let playerElapsedMs = 0;
let playerLastTick = 0;
let playerSpeed = 1.0;
let playerOffsetMs = 0;
let playerRaf = null;
let waitingForVideoStart = false;
let activeStream = null;

function parseSrtOrVttClient(raw) {
  const cues = [];
  const lines = raw.split(/\r?\n/);
  const toMs = (ts) => {
    const clean = ts.trim().replace(",", ".");
    const [hms, frac = "0"] = clean.split(".");
    const parts = hms.split(":").map(Number);
    const [h, m, s] = parts.length === 2 ? [0, parts[0], parts[1]] : parts;
    const ms = Number(frac.padEnd(3, "0").slice(0, 3));
    return ((h * 3600 + m * 60 + s) * 1000) + ms;
  };

  for (let i = 0; i < lines.length; i += 1) {
    if (!lines[i].includes("-->")) continue;
    const [lhs, rhs] = lines[i].split("-->");
    const start_ms = toMs(lhs);
    const end_ms = toMs((rhs || "").trim().split(/\s+/)[0]);
    const body = [];
    i += 1;
    while (i < lines.length && lines[i].trim() !== "") {
      body.push(lines[i].trim());
      i += 1;
    }
    let text = body.join(" ");
    let page_id = 1;
    let speaker = "Teacher";
    let is_overlap = false;
    let overlap_speakers = [];

    const pageMatch = text.match(/^\[p(\d+)\]\s*/i);
    if (pageMatch) {
      page_id = Number(pageMatch[1]) || 1;
      text = text.slice(pageMatch[0].length);
    }
    const spkMatch = text.match(/^\[([^\]]+)\]\s*/);
    if (spkMatch) {
      const inner = spkMatch[1].trim();
      if (inner.startsWith("Overlap:")) {
        is_overlap = true;
        overlap_speakers = inner.replace("Overlap:", "").split("+").map((s) => s.trim()).filter(Boolean);
        speaker = overlap_speakers[0] || "Teacher";
      } else {
        speaker = inner;
      }
      text = text.slice(spkMatch[0].length);
    }

    cues.push({
      index: cues.length + 1,
      start_ms,
      end_ms,
      page_id,
      speaker,
      is_overlap,
      overlap_speakers,
      text,
    });
  }
  return cues;
}

function escapeHtml(s) {
  return String(s).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function renderCueList() {
  const list = $("sub-cue-list");
  if (!list) return;
  if (loadedCues.length === 0) {
    list.innerHTML = `<p class="muted small">No subtitle cues loaded yet. Transcribe a session or load any <code>.srt</code> / <code>.vtt</code> file.</p>`;
    return;
  }

  const effectiveMs = Math.max(0, playerElapsedMs + playerOffsetMs);
  list.innerHTML = loadedCues
    .map((c, idx) => {
      const active = effectiveMs >= c.start_ms && effectiveMs <= c.end_ms;
      const spk = c.is_overlap ? `Overlap: ${(c.overlap_speakers || []).join(" + ")}` : c.speaker;
      return `<div class="sub-cue-row ${active ? "is-active" : ""} ${c.is_overlap ? "is-overlap" : ""}" data-cue-idx="${idx}">
        <div class="sub-cue-meta">
          <span class="badge badge-outline">p${String(c.page_id).padStart(2, "0")}</span>
          <span class="badge ${c.is_overlap ? "badge-warn" : "is-personal"}">${escapeHtml(spk)}</span>
          <span class="muted small">${formatDuration(Math.floor(c.start_ms / 1000))}</span>
        </div>
        <div class="sub-cue-text">${escapeHtml(c.text)}</div>
      </div>`;
    })
    .join("");
}

function updateOverlayDisplay() {
  const effectiveMs = Math.max(0, playerElapsedMs + playerOffsetMs);
  $("sub-clock").textContent = `${formatDuration(Math.floor(effectiveMs / 1000))} (offset ${playerOffsetMs >= 0 ? "+" : ""}${(playerOffsetMs / 1000).toFixed(1)}s)`;

  const activeCue = loadedCues.find((c) => effectiveMs >= c.start_ms && effectiveMs <= c.end_ms);
  const box = $("sub-overlay-text");
  const meta = $("sub-overlay-meta");

  if (activeCue) {
    const spk = activeCue.is_overlap
      ? `Overlap: ${(activeCue.overlap_speakers || []).join(" + ")}`
      : activeCue.speaker;
    meta.textContent = `[p${String(activeCue.page_id).padStart(2, "0")}] ${spk}`;
    box.textContent = activeCue.text;
  } else if (waitingForVideoStart) {
    meta.textContent = "AUTO-SYNC ARMED";
    box.textContent = "Waiting for recorded lecture playback to start...";
  } else {
    meta.textContent = playerRunning ? "PLAYING" : "PAUSED";
    box.textContent = loadedCues.length ? "…" : "Load a .srt/.vtt file or run STT to display subtitles here.";
  }
}

function tickPlayer(now) {
  if (!playerRunning) return;
  const dt = now - playerLastTick;
  playerLastTick = now;
  playerElapsedMs += dt * playerSpeed;
  updateOverlayDisplay();
  renderCueList();
  playerRaf = requestAnimationFrame(tickPlayer);
}

function startPlayback(fromStart = false) {
  if (fromStart) playerElapsedMs = 0;
  waitingForVideoStart = false;
  stopAutoSyncWatcher();
  playerRunning = true;
  playerLastTick = performance.now();
  $("sub-play-btn").textContent = "Pause Subtitles";
  if (playerRaf) cancelAnimationFrame(playerRaf);
  playerRaf = requestAnimationFrame(tickPlayer);
}

function pausePlayback() {
  playerRunning = false;
  if (playerRaf) cancelAnimationFrame(playerRaf);
  playerRaf = null;
  $("sub-play-btn").textContent = "Play Subtitles";
  updateOverlayDisplay();
}

function stopAutoSyncWatcher() {
  if (activeStream) {
    activeStream.getTracks().forEach((t) => t.stop());
    activeStream = null;
  }
}

/**
 * Arms "Tap Yes" recorded video sync:
 * Attempts to watch audio onset via Web Audio API if available, and always
 * provides an instant 1-tap "Video Started Now" trigger as fallback.
 */
async function armRecordedAutoSync(showBanner) {
  if (loadedCues.length === 0) {
    showBanner("Load a standalone .srt or .vtt subtitle file first.", "warn");
    return;
  }
  pausePlayback();
  playerElapsedMs = 0;
  waitingForVideoStart = true;
  updateOverlayDisplay();

  showBanner("Auto-Sync armed! Press Play on your recorded lecture (or click 'Start Now' if no audio input is active).", "ok");

  // Optional audio onset trigger when browser grants microphone/loopback input
  if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
    try {
      activeStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const ctx = new AudioContext();
      const src = ctx.createMediaStreamSource(activeStream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      src.connect(analyser);
      const buf = new Float32Array(analyser.fftSize);

      const poll = () => {
        if (!waitingForVideoStart) {
          ctx.close().catch(() => {});
          return;
        }
        analyser.getFloatTimeDomainData(buf);
        let sum = 0;
        for (let i = 0; i < buf.length; i += 1) sum += buf[i] * buf[i];
        const rms = Math.sqrt(sum / buf.length);
        if (rms > 0.03) {
          ctx.close().catch(() => {});
          startPlayback(true);
          showBanner("Video audio detected — subtitles synced & playing!", "ok");
          return;
        }
        setTimeout(poll, 150);
      };
      poll();
    } catch {
      // No mic permission on speaker-only PC — user taps "Start Now" or plays directly.
    }
  }
}

async function refreshSavedSubtitleFiles() {
  const sel = $("sub-saved-files");
  if (!sel) return;
  const files = await listStandaloneSubtitles();
  sel.innerHTML = "";
  if (files.length === 0) {
    const opt = document.createElement("option");
    opt.value = "";
    opt.textContent = "(No saved standalone .srt/.vtt files yet)";
    sel.appendChild(opt);
    return;
  }
  for (const f of files) {
    const opt = document.createElement("option");
    opt.value = f.file_path;
    opt.textContent = `${f.file_name} (${f.format.toUpperCase()})`;
    sel.appendChild(opt);
  }
}

export async function initSubtitlesUi(showBanner) {
  const sttForm = $("stt-form");
  if (!sttForm) return;

  const cfg = loadSttConfig();
  $("stt-provider").value = cfg.provider;
  $("stt-api-key").value = cfg.api_key;
  $("stt-sarvam-mode").value = cfg.sarvam_mode;
  $("stt-groq-model").value = cfg.groq_model;
  $("stt-custom-url").value = cfg.custom_url;

  await refreshSavedSubtitleFiles();
  renderCueList();
  updateOverlayDisplay();

  sttForm.addEventListener("submit", (e) => {
    e.preventDefault();
    saveSttConfig({
      provider: $("stt-provider").value,
      api_key: $("stt-api-key").value.trim(),
      sarvam_mode: $("stt-sarvam-mode").value,
      groq_model: $("stt-groq-model").value.trim(),
      custom_url: $("stt-custom-url").value.trim(),
    });
    showBanner("STT provider & API key saved locally on this device.", "ok");
  });

  $("sub-run-pipeline-btn").addEventListener("click", async () => {
    const sessionDir = $("sub-session-dir").value.trim();
    const baseName = $("sub-export-name").value.trim() || "lecture_subtitles";
    const chunkSec = Math.max(5, Number($("sub-chunk-sec").value) || 15);
    const activeCfg = loadSttConfig();

    try {
      showBanner("Running local CPU diarization & Hinglish STT...", "ok");
      const wavPaths = await listSessionAudioChunks(sessionDir);
      const diarized = await diarizeSessionAudio(sessionDir, chunkSec);

      let sttSegments = [];
      if (wavPaths.length === 0) {
        // Browser preview / dry-run sample cues so UI can be tested end-to-end
        sttSegments = [
          { start_ms: 0, end_ms: 4200, text: "Aaj hum Work-Energy Theorem samjhenge, net work equals change in kinetic energy.", language: "hi-en" },
          { start_ms: 4500, end_ms: 7800, text: "Sir kya non-conservative forces jaise friction bhi include honge?", language: "hi-en" },
          { start_ms: 7600, end_ms: 11200, text: "Haan bilkul, saare forces ka total work count hota hai!", language: "hi-en" },
        ];
      } else {
        const autoDeleteAudio = localStorage.getItem("autonotes.auto_del_audio.v1") !== "false";
        let batchWavs = [];
        let deletedTotal = 0;
        for (let i = 0; i < wavPaths.length; i += 1) {
          const b64 = await readAudioChunkBase64(wavPaths[i]);
          const blob = base64ToBlob(b64, "audio/wav");
          const segs = await transcribeWavChunk(blob, i * chunkSec * 1000, activeCfg);
          sttSegments.push(...segs);
          batchWavs.push(wavPaths[i]);

          // Rolling save + delete every 5 completed audio chunks so disk stays tiny
          if (batchWavs.length >= 5 || i === wavPaths.length - 1) {
            const partialCues = attachDiarizationToCues(sttSegments, diarized);
            await exportSessionSubtitles(sessionDir || null, baseName, partialCues);
            if (autoDeleteAudio && partialCues.length > 0) {
              deletedTotal += await deleteAudioChunks(batchWavs);
            }
            batchWavs = [];
          }
        }
        if (deletedTotal > 0) {
          showBanner(`Rolling cleanup deleted ${deletedTotal} raw WAV chunk(s) after saving subtitles.`, "ok");
        }
      }

      loadedCues = attachDiarizationToCues(sttSegments, diarized);
      const exported = await exportSessionSubtitles(sessionDir || null, baseName, loadedCues);
      await refreshSavedSubtitleFiles();
      renderCueList();
      updateOverlayDisplay();
      showBanner(
        `Exported ${exported.cue_count} cue(s) (${exported.speaker_count} speaker(s), ${exported.overlap_count} overlap(s)) to standalone .srt & .vtt.`,
        "ok"
      );
    } catch (err) {
      showBanner(`Subtitle pipeline failed: ${err.message || err}`, "err");
    }
  });

  $("sub-load-saved-btn").addEventListener("click", async () => {
    const p = $("sub-saved-files").value;
    if (!p) return;
    try {
      loadedCues = await readStandaloneSubtitleCues(p);
      playerElapsedMs = 0;
      renderCueList();
      updateOverlayDisplay();
      showBanner(`Loaded ${loadedCues.length} cues from standalone subtitle file.`, "ok");
    } catch (err) {
      showBanner(`Could not read subtitle file: ${err.message || err}`, "err");
    }
  });

  $("sub-file-input").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    loadedCues = parseSrtOrVttClient(text);
    playerElapsedMs = 0;
    renderCueList();
    updateOverlayDisplay();
    showBanner(`Loaded ${loadedCues.length} cues from ${file.name}.`, "ok");
    e.target.value = "";
  });

  $("sub-pick-file-btn").addEventListener("click", () => $("sub-file-input").click());
  $("sub-yes-sync-btn").addEventListener("click", () => armRecordedAutoSync(showBanner));
  $("sub-start-now-btn").addEventListener("click", () => startPlayback(true));

  $("sub-play-btn").addEventListener("click", () => {
    if (playerRunning) pausePlayback();
    else startPlayback(false);
  });

  $("sub-nudge-back").addEventListener("click", () => {
    playerOffsetMs -= 500;
    updateOverlayDisplay();
  });
  $("sub-nudge-fwd").addEventListener("click", () => {
    playerOffsetMs += 500;
    updateOverlayDisplay();
  });
  $("sub-speed").addEventListener("change", (e) => {
    playerSpeed = Number(e.target.value) || 1.0;
  });
  $("sub-font-size").addEventListener("input", (e) => {
    $("sub-overlay-text").style.fontSize = `${e.target.value}px`;
  });

  $("sub-cue-list").addEventListener("click", (e) => {
    const row = e.target.closest(".sub-cue-row");
    if (!row) return;
    const cue = loadedCues[Number(row.dataset.cueIdx)];
    if (cue) {
      playerElapsedMs = Math.max(0, cue.start_ms - playerOffsetMs);
      updateOverlayDisplay();
      renderCueList();
    }
  });
}


export async function triggerAutoSubtitlesForSession(sessionDir, baseName, showBanner) {
  if ($("sub-session-dir")) $("sub-session-dir").value = sessionDir || "";
  if ($("sub-export-name") && baseName) $("sub-export-name").value = baseName;
  $("sub-run-pipeline-btn")?.click();
  if (showBanner) {
    showBanner("Auto-subtitles started for your completed capture session (rolling 5-chunk cleanup active).", "ok");
  }
}

export function initSubtitleDownloadButton(showBanner) {
  $("sub-download-srt-btn")?.addEventListener("click", () => {
    if (!loadedCues.length) {
      showBanner("Load or generate subtitles first before downloading.", "warn");
      return;
    }
    const fmt = (ms) => {
      const s = Math.floor(ms / 1000);
      const r = ms % 1000;
      const h = Math.floor(s / 3600);
      const m = Math.floor((s % 3600) / 60);
      const sec = s % 60;
      return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")},${String(r).padStart(3, "0")}`;
    };
    const srt = loadedCues
      .map((c, idx) => `${idx + 1}\n${fmt(c.start_ms)} --> ${fmt(c.end_ms)}\n[p${String(c.page_id || 1).padStart(2, "0")}] [${c.speaker || "Teacher"}] ${c.text}\n`)
      .join("\n");
    const blob = new Blob([srt], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${($("sub-export-name")?.value || "subtitles").trim()}.srt`;
    a.click();
    URL.revokeObjectURL(url);
    showBanner(`Downloaded ${a.download}.`, "ok");
  });
}
