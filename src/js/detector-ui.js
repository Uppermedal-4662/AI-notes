/**
 * Phase 3 Page Detector UI Controller.
 *
 * Provides:
 * - Interactive click-and-drag Canvas ROI Crop Box selector for the slide page number
 * - Tuning inputs for debounce wait, rolling buffer, dHash flip & revisit thresholds
 * - One-click session analysis & Page Timeline viewer (highlighting revisit merges)
 */

import {
  analyzeCaptureSession,
  getDefaultDetectorConfig,
  previewSessionFrame,
} from "./bridge.js";
import { formatBytes, formatDuration } from "./snote-schema.js";

const ROI_STORAGE_KEY = "autonotes.detector_roi.v1";

const $ = (id) => document.getElementById(id);

let currentRoi = { x: 0.86, y: 0.9, w: 0.12, h: 0.08 };
let bgImage = null;
let dragStart = null;

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function loadSavedRoi(fallback) {
  try {
    const raw = localStorage.getItem(ROI_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    if (Number.isFinite(parsed.x) && Number.isFinite(parsed.y)) {
      return parsed;
    }
  } catch {
    // ignore malformed local storage
  }
  return fallback;
}

function saveRoi(roi) {
  localStorage.setItem(ROI_STORAGE_KEY, JSON.stringify(roi));
}

function drawRoiCanvas() {
  const canvas = $("roi-canvas");
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  const cw = canvas.width;
  const ch = canvas.height;

  ctx.clearRect(0, 0, cw, ch);

  if (bgImage) {
    ctx.drawImage(bgImage, 0, 0, cw, ch);
  } else {
    // Draw a crisp schematic board preview when no live frame is loaded yet.
    ctx.fillStyle = "#141d2b";
    ctx.fillRect(0, 0, cw, ch);
    ctx.strokeStyle = "#2b3952";
    ctx.lineWidth = 2;
    ctx.strokeRect(12, 12, cw - 24, ch - 24);
    ctx.fillStyle = "#98a4b8";
    ctx.font = "16px system-ui, sans-serif";
    ctx.fillText("Drag anywhere on this preview to position the Page-Number ROI box", 28, 48);
    ctx.fillStyle = "#e8edf5";
    ctx.font = "bold 20px monospace";
    ctx.fillText("12 / 24", cw - 92, ch - 24);
  }

  // Highlight selected ROI rectangle
  const rx = Math.round(currentRoi.x * cw);
  const ry = Math.round(currentRoi.y * ch);
  const rw = Math.round(currentRoi.w * cw);
  const rh = Math.round(currentRoi.h * ch);

  ctx.fillStyle = "rgba(76, 154, 255, 0.24)";
  ctx.fillRect(rx, ry, rw, rh);
  ctx.strokeStyle = "#4c9aff";
  ctx.lineWidth = 2.5;
  ctx.strokeRect(rx, ry, rw, rh);

  $("roi-readout").textContent = `x=${currentRoi.x.toFixed(2)}, y=${currentRoi.y.toFixed(2)}, w=${currentRoi.w.toFixed(2)}, h=${currentRoi.h.toFixed(2)}`;
}

function wireCanvasDrag() {
  const canvas = $("roi-canvas");
  if (!canvas) return;

  const toNorm = (evt) => {
    const rect = canvas.getBoundingClientRect();
    return {
      x: clamp((evt.clientX - rect.left) / rect.width, 0, 1),
      y: clamp((evt.clientY - rect.top) / rect.height, 0, 1),
    };
  };

  canvas.addEventListener("pointerdown", (e) => {
    canvas.setPointerCapture(e.pointerId);
    dragStart = toNorm(e);
  });

  canvas.addEventListener("pointermove", (e) => {
    if (!dragStart) return;
    const pt = toNorm(e);
    const x = Math.min(dragStart.x, pt.x);
    const y = Math.min(dragStart.y, pt.y);
    const w = Math.max(0.03, Math.abs(pt.x - dragStart.x));
    const h = Math.max(0.03, Math.abs(pt.y - dragStart.y));
    currentRoi = {
      x: clamp(x, 0, 0.97),
      y: clamp(y, 0, 0.97),
      w: clamp(w, 0.03, 1 - x),
      h: clamp(h, 0.03, 1 - y),
    };
    drawRoiCanvas();
  });

  const endDrag = () => {
    if (dragStart) {
      dragStart = null;
      saveRoi(currentRoi);
    }
  };
  canvas.addEventListener("pointerup", endDrag);
  canvas.addEventListener("pointercancel", endDrag);
}

function renderTimeline(timeline) {
  $("det-results").hidden = false;
  $("det-stat-frames").textContent = String(timeline.total_frames_analyzed);
  $("det-stat-pages").textContent = String(timeline.pages.length);
  $("det-stat-debounced").textContent = String(timeline.debounced_accidental_flips);
  $("det-stat-merges").textContent = String(timeline.revisit_merges);

  const list = $("det-spans-list");
  list.innerHTML = timeline.spans
    .map((sp) => {
      const start = formatDuration(Math.floor(sp.start_ms / 1000));
      const end = formatDuration(Math.floor(sp.end_ms / 1000));
      const tag = sp.is_revisit ? "REVISIT MERGED" : "NEW PAGE";
      return `<div class="timeline-row ${sp.is_revisit ? "is-revisit" : ""}">
        <div><strong>Page ${sp.page_id}</strong> · ${start} &rarr; ${end}</div>
        <div><span class="badge ${sp.is_revisit ? "badge-outline" : "is-personal"}">${tag}</span> <code>${sp.trigger}</code></div>
      </div>`;
    })
    .join("");

  const pagesEl = $("det-pages-list");
  pagesEl.innerHTML = timeline.pages
    .map((p) => {
      const numLabel = p.detected_page_number ? `Slide #${p.detected_page_number}` : "No number";
      return `<div class="timeline-row">
        <div><strong>p${String(p.page_id).padStart(2, "0")}</strong> (${numLabel}) · <code>${p.image_file}</code></div>
        <div>${formatBytes(p.image_bytes)} · Revisits: ${p.revisit_count} · dHash <code>${p.dhash_hex}</code></div>
      </div>`;
    })
    .join("");
}

export async function initDetectorUi(showBanner) {
  const form = $("detector-form");
  if (!form) return;

  const defaults = await getDefaultDetectorConfig();
  currentRoi = loadSavedRoi(defaults.page_number_roi);
  $("det-debounce").value = defaults.debounce_seconds;
  $("det-buffer").value = defaults.rolling_buffer_frames;
  $("det-flip-hash").value = defaults.flip_hash_threshold;
  $("det-revisit-hash").value = defaults.revisit_hash_threshold;

  wireCanvasDrag();
  drawRoiCanvas();

  $("det-load-frame-btn").addEventListener("click", async () => {
    const dir = $("det-session-dir").value.trim();
    if (!dir) {
      showBanner("Enter a capture session folder path first.", "warn");
      return;
    }
    try {
      const dataUrl = await previewSessionFrame(dir, 0);
      if (!dataUrl) {
        showBanner("Preview frame is available in native Tauri mode (showing schematic board in Chrome preview).", "warn");
        return;
      }
      const img = new Image();
      img.onload = () => {
        bgImage = img;
        drawRoiCanvas();
      };
      img.src = dataUrl;
      showBanner("Loaded session frame #1 for ROI calibration.", "ok");
    } catch (err) {
      showBanner(`Could not load preview frame: ${err.message || err}`, "err");
    }
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const dir = $("det-session-dir").value.trim();
    const config = {
      page_number_roi: currentRoi,
      debounce_seconds: Math.max(0, Number($("det-debounce").value) || 4),
      rolling_buffer_frames: Math.max(2, Number($("det-buffer").value) || 10),
      flip_hash_threshold: Math.max(4, Number($("det-flip-hash").value) || 14),
      revisit_hash_threshold: Math.max(1, Number($("det-revisit-hash").value) || 8),
      background_diff_threshold: 0.22,
      max_output_width: 1280,
      prune_redundant_frames: localStorage.getItem("autonotes.prune_frames.v1") !== "false",
      safety_frames_radius: 5,
    };
    try {
      const timeline = await analyzeCaptureSession(dir, config);
      renderTimeline(timeline);
      showBanner(
        `Detected ${timeline.pages.length} unique page(s), ${timeline.debounced_accidental_flips} accidental flip(s) ignored, ${timeline.revisit_merges} revisit(s) merged, ${timeline.frames_pruned || 0} redundant raw frame(s) pruned (kept +/-5 safety frames).`,
        "ok"
      );
    } catch (err) {
      showBanner(`Page detection failed: ${err.message || err}`, "err");
    }
  });
}
