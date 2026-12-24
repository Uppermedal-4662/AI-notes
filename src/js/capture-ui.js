/**
 * Phase 2 Capture UI Controller.
 *
 * Manages:
 * - OS capture target picker (Windows monitors/windows; Android MediaProjection)
 * - Rich lecture metadata form (Batch, Class No., Subject, Topic, Teacher, Date, Platform)
 * - Independent Pause Video, Pause Audio, and Pause Both buttons
 * - Manual Page-Break Mark button & Ctrl+Shift+M shortcut
 * - Live status polling (elapsed time, frames saved, audio chunks saved)
 */

import {
  closeFloatingHud,
  getCaptureStatus,
  isAndroidRuntime,
  isTauriRuntime,
  openFloatingHud,
  requestAndroidOverlayPermission,
  listCaptureTargets,
  markManualPage,
  setCapturePause,
  startCaptureSession,
  stopCaptureSession,
} from "./bridge.js";
import { formatDuration } from "./snote-schema.js";
import { refreshCaptureSessions } from "./session-picker.js";
import { triggerAutoSubtitlesForSession } from "./subtitle-player.js";

let pollTimer = null;
let currentStatus = null;
let lastShownError = null;

const $ = (id) => document.getElementById(id);

function todayIsoDate() {
  return new Date().toISOString().slice(0, 10);
}

export async function refreshCaptureTargets() {
  const select = $("cap-target");
  if (!select) return;
  const targets = await listCaptureTargets();
  select.innerHTML = "";
  for (const t of targets) {
    const opt = document.createElement("option");
    opt.value = t.id;
    opt.textContent = `[${t.kind.toUpperCase()}] ${t.label}`;
    select.appendChild(opt);
  }
}

function renderStatus(status) {
  currentStatus = status;
  const active = Boolean(status && status.active);

  $("cap-start-btn").disabled = active;
  $("cap-stop-btn").disabled = !active;
  $("cap-pause-video-btn").disabled = !active;
  $("cap-pause-audio-btn").disabled = !active;
  $("cap-pause-both-btn").disabled = !active;
  $("cap-mark-page-btn").disabled = !active;

  const pv = Boolean(status?.pause_video);
  const pa = Boolean(status?.pause_audio);
  const bothPaused = pv && pa;

  $("cap-pause-video-btn").textContent = pv ? "Resume Video" : "Pause Video";
  $("cap-pause-video-btn").classList.toggle("is-paused", pv);

  $("cap-pause-audio-btn").textContent = pa ? "Resume Audio" : "Pause Audio";
  $("cap-pause-audio-btn").classList.toggle("is-paused", pa);

  $("cap-pause-both-btn").textContent = bothPaused ? "Resume Both" : "Pause Both";
  $("cap-pause-both-btn").classList.toggle("is-paused", bothPaused);

  let stateLabel = "Idle";
  if (active) {
    if (bothPaused) stateLabel = "Paused (Video + Audio)";
    else if (pv) stateLabel = "Video Paused (Audio Live)";
    else if (pa) stateLabel = "Audio Paused (Video Live)";
    else stateLabel = "Recording Live";
  }

  $("cap-state-badge").textContent = status?.serial_id ? `[${status.serial_id}] ${stateLabel}` : stateLabel;
  $("cap-state-badge").className = `badge ${active ? (bothPaused ? "badge-outline" : "is-personal") : "badge-outline"}`;

  $("cap-elapsed").textContent = active ? formatDuration(status.elapsed_seconds) : "0:00";
  $("cap-frames").textContent = String(status?.frames_saved ?? 0);
  $("cap-audio").textContent = String(status?.audio_chunks_saved ?? 0);
  $("cap-marks").textContent = String(status?.manual_page_marks ?? 0);
  $("cap-backend").textContent = status?.backend || (isTauriRuntime() ? "tauri-v2" : "browser-dry-run");
  $("cap-session-dir").textContent = status?.session_dir || "—";
}

function startPolling(showBanner) {
  stopPolling();
  pollTimer = setInterval(async () => {
    try {
      const status = await getCaptureStatus();
      renderStatus(status);
      if (status.last_error && status.last_error !== lastShownError) {
        lastShownError = status.last_error;
        showBanner(`Capture notice: ${status.last_error}`, "err");
      }
      if (!status.active) {
        stopPolling();
        closeFloatingHud().catch(() => {});
      }
    } catch {
      // Keep UI resilient during transient polls
    }
  }, 1000);
}

function stopPolling() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

export async function initCaptureUi(showBanner, loadSettings) {
  const form = $("capture-form");
  if (!form) return;

  const settings = loadSettings();
  $("cap-batch").value = settings.batch_name || "";
  $("cap-platform").value = settings.platform || "Browser Live Class";
  $("cap-teacher").value = settings.teacher_name || "";
  $("cap-date").value = todayIsoDate();

  await refreshCaptureTargets();
  renderStatus(await getCaptureStatus());

  const floatBtn = $("cap-floating-btn");
  if (floatBtn) {
    floatBtn.textContent = isAndroidRuntime()
      ? "Enable Floating Bubble (Android)"
      : "Open Floating HUD";
    floatBtn.addEventListener("click", async () => {
      try {
        if (isAndroidRuntime()) {
          await requestAndroidOverlayPermission();
          showBanner("Opened Android 'Display over other apps' settings — enable AutoNotes so the floating bubble appears over lectures.", "ok");
        } else if (isTauriRuntime()) {
          await openFloatingHud();
          showBanner("Opened always-on-top Floating Capture HUD.", "ok");
        } else {
          showBanner("Floating HUD / Bubble runs in the installed Windows .exe or Android .apk.", "warn");
        }
      } catch (err) {
        showBanner(`Could not open floating controls: ${err.message || err}`, "err");
      }
    });
  }

  $("cap-refresh-targets").addEventListener("click", async () => {
    await refreshCaptureTargets();
    showBanner("Capture targets refreshed.", "ok");
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const classNoRaw = $("cap-class-no").value.trim();
      const request = {
        target_id: $("cap-target").value || "monitor:0",
        batch_name: $("cap-batch").value.trim() || "General Batch",
        class_number: classNoRaw ? Number(classNoRaw) : null,
        subject: $("cap-subject").value.trim() || "General",
        topic: $("cap-topic").value.trim() || "Untitled Lecture",
        teacher_name: $("cap-teacher").value.trim() || "Instructor",
        class_date: $("cap-date").value || todayIsoDate(),
        platform: $("cap-platform").value.trim() || "Browser",
        audio_chunk_seconds: Math.min(60, Math.max(5, Number($("cap-chunk-sec").value) || 15)),
      };
      lastShownError = null;
      const status = await startCaptureSession(request);
      renderStatus(status);
      startPolling(showBanner);
      if (isTauriRuntime() && !isAndroidRuntime()) {
        openFloatingHud().catch(() => {});
      }
      showBanner(
        isAndroidRuntime()
          ? "Capture requested! Accept the Android screen-capture prompt to begin saving frames & audio."
          : `Capture started (${status.backend}) with Floating HUD.`,
        "ok"
      );
    } catch (err) {
      showBanner(`Could not start capture: ${err.message || err}`, "err");
    }
  });

  $("cap-stop-btn").addEventListener("click", async () => {
    try {
      const stoppedDir = currentStatus?.session_dir || "";
      const manifest = await stopCaptureSession();
      stopPolling();
      closeFloatingHud().catch(() => {});
      renderStatus(await getCaptureStatus());
      await refreshCaptureSessions(stoppedDir || null);
      const serialTag = manifest.serial_id ? `[${manifest.serial_id}] ` : "";
      showBanner(
        `${serialTag}Capture stopped. Saved ${manifest.frames_saved} frame(s), ${manifest.audio_chunks_saved} audio chunk(s).`,
        "ok"
      );
      if ($("cap-auto-subtitles")?.checked && stoppedDir) {
        const baseName = `${manifest.serial_id || "sess"}_${manifest.subject || "lecture"}_subtitles`;
        await triggerAutoSubtitlesForSession(stoppedDir, baseName, showBanner);
      }
    } catch (err) {
      showBanner(`Stop failed: ${err.message || err}`, "err");
    }
  });

  $("cap-pause-video-btn").addEventListener("click", async () => {
    const next = !Boolean(currentStatus?.pause_video);
    const status = await setCapturePause({ pause_video: next, pause_audio: null, pause_both: null });
    renderStatus(status);
    showBanner(next ? "Video paused (safe to switch windows). Audio still recording." : "Video capture resumed.", "warn");
  });

  $("cap-pause-audio-btn").addEventListener("click", async () => {
    const next = !Boolean(currentStatus?.pause_audio);
    const status = await setCapturePause({ pause_video: null, pause_audio: next, pause_both: null });
    renderStatus(status);
    showBanner(next ? "Audio paused (safe for calls). Video still capturing slides." : "Audio capture resumed.", "warn");
  });

  $("cap-pause-both-btn").addEventListener("click", async () => {
    const bothPaused = Boolean(currentStatus?.pause_video && currentStatus?.pause_audio);
    const next = !bothPaused;
    const status = await setCapturePause({ pause_video: null, pause_audio: null, pause_both: next });
    renderStatus(status);
    showBanner(next ? "Both Video & Audio paused." : "Both Video & Audio resumed.", "warn");
  });

  $("cap-mark-page-btn").addEventListener("click", async () => {
    const status = await markManualPage("Manual UI button");
    renderStatus(status);
    showBanner(`Manual page mark #${status.manual_page_marks} logged.`, "ok");
  });

  window.addEventListener("keydown", async (e) => {
    if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === "m" && currentStatus?.active) {
      e.preventDefault();
      const status = await markManualPage("Ctrl+Shift+M hotkey");
      renderStatus(status);
      showBanner(`Manual page mark #${status.manual_page_marks} logged (hotkey).`, "ok");
    }
  });
}
