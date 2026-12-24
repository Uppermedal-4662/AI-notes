/**
 * Phase 5 Note Builder, 10–15 Min Auto-Checkpoint Scheduler & Study Dictionary UI.
 */

import {
  buildSnotePackage,
  cleanupSessionTemp,
  loadStudyDictionary,
  openSnoteByPath,
  readSessionForPipeline,
  upsertStudyDictionaryEntries,
} from "./bridge.js";
import {
  buildDeterministicOfflineNotes,
  buildLineSearchIndex,
  generateNotesViaOpenRouter,
  hasConfiguredRouteForBuild,
  loadOpenRouterConfig,
  saveOpenRouterConfig,
} from "./openrouter-client.js";
import { formatBytes } from "./snote-schema.js";

const $ = (id) => document.getElementById(id);

let checkpointTimer = null;
let checkpointCount = 0;
let lastBuiltPaths = [];

function nowIso() {
  return new Date().toISOString();
}

function escapeHtml(s) {
  return String(s).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function makeRichManifest(mode, meta, pageCount, pageGroups, learningPolicy, cpCount) {
  const batch = meta.batch_name || "General Batch";
  const classNo = meta.class_number ? Number(meta.class_number) : null;
  const subject = meta.subject || "General";
  const topic = meta.topic || "Untitled Lecture";
  const teacher = meta.teacher_name || "Instructor";
  const classDate = meta.class_date || nowIso().slice(0, 10);
  const classPart = classNo ? `Class ${classNo} - ` : "";
  const displayTitle = `[${batch}] ${classPart}${subject}: ${topic} (${mode === "personal" ? "Personal" : "Smart"})`;

  return {
    schema_version: "1.0",
    note_id: `${mode}_${Date.now()}`,
    mode,
    learning_policy: learningPolicy || "offline_app_only",
    title: {
      batch_name: batch,
      class_number: classNo,
      subject,
      topic,
      teacher_name: teacher,
      class_date: classDate,
      platform: meta.platform || "Browser Live Class",
      duration_seconds: meta.duration_seconds || null,
      display_title: displayTitle,
    },
    page_count: pageCount,
    page_groups: pageGroups || [],
    created_at: nowIso(),
    updated_at: nowIso(),
    source_lock_verified: true,
    checkpoint_count: cpCount,
  };
}

async function renderDictionaryTable() {
  const wrap = $("dict-list");
  if (!wrap) return;
  const dict = await loadStudyDictionary();
  const entries = Object.values(dict?.entries || {});
  $("dict-count-badge").textContent = `${entries.length} cached term(s)`;

  if (entries.length === 0) {
    wrap.innerHTML = `<p class="muted small">No Study Dictionary entries cached yet. Add a term below or build notes to populate it automatically.</p>`;
    return;
  }

  wrap.innerHTML = entries
    .map(
      (e) => `<div class="timeline-row">
        <div><strong>${escapeHtml(e.term)}</strong> <span class="muted small">(${escapeHtml(e.subject || "General")})</span><br/><span class="small">${escapeHtml(e.base_definition)}</span></div>
        <div class="muted small">${escapeHtml(e.context_note || e.source || "")}</div>
      </div>`
    )
    .join("");
}

async function runBuild(showBanner, { isCheckpoint = false } = {}) {
  const sessionDir = $("pipe-session-dir").value.trim();
  const modeChoice = $("pipe-mode").value; // "both" | "smart" | "personal"
  const learningPolicy = $("pipe-learning-policy").value;
  const useAi = $("pipe-use-ai").checked;
  const orCfg = loadOpenRouterConfig();

  const modesToBuild = modeChoice === "both" ? ["smart", "personal"] : [modeChoice];
  const sessionInput = await readSessionForPipeline(sessionDir);
  const cachedDict = await loadStudyDictionary();
  const meta = sessionInput.session_manifest || {
    batch_name: $("pipe-batch").value.trim() || "General Batch",
    class_number: $("pipe-class-no").value ? Number($("pipe-class-no").value) : null,
    subject: $("pipe-subject").value.trim() || "Physics",
    topic: $("pipe-topic").value.trim() || "Lecture Notes",
    teacher_name: $("pipe-teacher").value.trim() || "Instructor",
    class_date: nowIso().slice(0, 10),
  };

  if (isCheckpoint) checkpointCount += 1;

  const builtResults = [];
  for (const mode of modesToBuild) {
    let generated;
    if (useAi && hasConfiguredRouteForBuild(mode, meta.subject, meta.batch_name)) {
      generated = await generateNotesViaOpenRouter({
        mode,
        sessionInput,
        cachedDictionary: cachedDict,
        config: orCfg,
        subjectTrack: meta.subject,
        batchName: meta.batch_name,
      });
    } else {
      generated = buildDeterministicOfflineNotes(mode, sessionInput, cachedDict);
    }

    const pageCount = Math.max(
      (sessionInput.page_images || []).length,
      (generated.page_groups || []).length,
      1
    );
    const manifest = makeRichManifest(
      mode,
      meta,
      pageCount,
      generated.page_groups || [],
      learningPolicy,
      checkpointCount
    );
    const searchIndex = buildLineSearchIndex(manifest.note_id, generated.note_payload);
    const baseSlug = `${meta.subject || "lecture"}_${meta.topic || "notes"}_${mode}`
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_|_$/g, "");

    const res = await buildSnotePackage({
      output_file_name: `${baseSlug}.snote`,
      session_dir: sessionDir || null,
      manifest,
      note_payload: generated.note_payload,
      dict_entries: generated.dict_entries || [],
      search_index: searchIndex,
      subtitles_srt: sessionInput.subtitles_srt || "",
    });
    builtResults.push(res);
  }

  lastBuiltPaths = builtResults.map((r) => r.snote_path);
  await renderDictionaryTable();

  const outEl = $("pipe-output-list");
  outEl.innerHTML = builtResults
    .map(
      (r) => `<div class="timeline-row">
        <div><strong>${escapeHtml(r.file_name)}</strong> <span class="badge ${r.mode === "personal" ? "is-personal" : ""}">${escapeHtml(r.mode)}</span><br/><span class="muted small">${escapeHtml(r.snote_path)}</span></div>
        <div class="small">${formatBytes(r.archive_size_bytes)} · ${r.page_images_bundled} slide(s) · PDF ${formatBytes(r.fallback_pdf_bytes)}</div>
      </div>`
    )
    .join("");

  let prunedMsg = "";
  if (!isCheckpoint && sessionDir && localStorage.getItem("autonotes.auto_clean_post_build.v1") === "true") {
    try {
      const removed = await cleanupSessionTemp(sessionDir, true, false);
      if (removed > 0) prunedMsg = ` Cleaned ${removed} temp frame(s).`;
    } catch {
      // non-fatal
    }
  }
  const label = isCheckpoint ? `Checkpoint #${checkpointCount}` : "Build complete";
  showBanner(`${label}: generated ${builtResults.length} .snote package(s) with fallback.pdf.${prunedMsg}`, "ok");
}

export async function initPipelineUi(showBanner, loadSettings) {
  if (!$("pipe-build-btn")) return;

  const orCfg = loadOpenRouterConfig();
  const appSettings = loadSettings();
  if ($("or-checkpoint-min")) $("or-checkpoint-min").value = orCfg.checkpoint_minutes || appSettings.checkpoint_minutes || 12;
  if ($("or-send-images")) $("or-send-images").checked = Boolean(orCfg.send_board_images);
  $("pipe-learning-policy").value = appSettings.learning_policy || "offline_app_only";

  await renderDictionaryTable();

  $("or-send-images")?.addEventListener("change", () => {
    saveOpenRouterConfig({
      ...loadOpenRouterConfig(),
      send_board_images: $("or-send-images").checked,
      checkpoint_minutes: Math.min(30, Math.max(5, Number($("or-checkpoint-min")?.value) || 12)),
    });
  });
  $("openrouter-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    saveOpenRouterConfig({
      api_key: $("or-api-key").value.trim(),
      model: $("or-model").value.trim() || "openrouter/free",
      base_url: $("or-base-url").value.trim() || "https://openrouter.ai/api/v1",
      checkpoint_minutes: Math.min(30, Math.max(5, Number($("or-checkpoint-min").value) || 12)),
      send_board_images: $("or-send-images").checked,
    });
    showBanner("OpenRouter settings saved locally on this device.", "ok");
  });

  $("pipe-build-btn").addEventListener("click", async () => {
    try {
      showBanner("Building source-locked .snote package(s)...", "ok");
      await runBuild(showBanner, { isCheckpoint: false });
    } catch (err) {
      showBanner(`Build failed: ${err.message || err}`, "err");
    }
  });

  $("pipe-checkpoint-toggle").addEventListener("click", () => {
    const btn = $("pipe-checkpoint-toggle");
    if (checkpointTimer) {
      clearInterval(checkpointTimer);
      checkpointTimer = null;
      btn.textContent = "Start Auto-Checkpoint (10–15 min)";
      $("pipe-cp-status").textContent = "Auto-checkpoint stopped.";
      showBanner("Auto-checkpoint scheduler stopped.", "warn");
      return;
    }
    const mins = Math.min(30, Math.max(5, Number($("or-checkpoint-min").value) || 12));
    checkpointTimer = setInterval(() => {
      runBuild(showBanner, { isCheckpoint: true }).catch((err) => {
        showBanner(`Checkpoint error: ${err.message || err}`, "err");
      });
    }, mins * 60 * 1000);
    btn.textContent = `Stop Auto-Checkpoint (Every ${mins}m)`;
    $("pipe-cp-status").textContent = `Armed: auto-updating Smart & Personal .snote every ${mins} minute(s).`;
    showBanner(`Auto-checkpoint armed every ${mins} minutes.`, "ok");
  });

  $("dict-add-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const term = $("dict-term").value.trim();
    const def = $("dict-def").value.trim();
    if (!term || !def) return;
    await upsertStudyDictionaryEntries([
      {
        term_id: "",
        term,
        base_definition: def,
        short_summary: $("dict-short").value.trim(),
        subject: $("dict-subject").value.trim() || "General",
        source: "manual_verified",
        context_note: "",
        updated_at: nowIso(),
      },
    ]);
    $("dict-term").value = "";
    $("dict-def").value = "";
    $("dict-short").value = "";
    await renderDictionaryTable();
    showBanner(`Cached '${term}' in persistent Study Dictionary.`, "ok");
  });
}
