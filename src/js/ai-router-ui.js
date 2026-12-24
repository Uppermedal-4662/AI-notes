/**
 * Multi-Provider AI Router UI Controller.
 * Named API Key & Endpoint Profiles + Per-Task, Per-Subject & Per-Batch Overrides.
 */

import {
  AI_TASKS,
  BUILTIN_PROVIDERS,
  DEFAULT_SUBJECT_TRACKS,
  loadAiRouterConfig,
  resolveRoute,
  saveAiRouterConfig,
} from "./ai-router.js";

const $ = (id) => document.getElementById(id);

function esc(s) {
  return String(s || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function profileOptionsHtml(cfg, selectedId) {
  return Object.values(cfg.key_profiles || {})
    .map((p) => {
      const tag = p.api_key || p.provider === "custom_openai" ? "Ready" : "No Key";
      return `<option value="${esc(p.id)}" ${p.id === selectedId ? "selected" : ""}>${esc(p.label)} (${tag})</option>`;
    })
    .join("");
}

function renderProfilesList(cfg) {
  const wrap = $("air-providers-list");
  if (!wrap) return;
  const profiles = Object.values(cfg.key_profiles || {});
  wrap.innerHTML = profiles
    .map(
      (p) => `<div class="air-provider-card" data-prof-id="${esc(p.id)}">
        <div class="air-prov-head">
          <strong>${esc(p.label)}</strong>
          <div style="display:flex;gap:0.35rem;align-items:center;">
            <span class="badge badge-outline">${esc(p.protocol)}</span>
            ${profiles.length > 1 ? `<button type="button" class="ghost-btn small air-del-prof" data-prof-id="${esc(p.id)}">Delete</button>` : ""}
          </div>
        </div>
        <div class="air-prov-grid">
          <label class="field"><span>Endpoint / Base URL</span><input type="url" class="air-prov-url" value="${esc(p.base_url)}" /></label>
          <label class="field"><span>Default Model</span><input type="text" class="air-prov-model" value="${esc(p.default_model)}" /></label>
          <label class="field" style="grid-column:1/-1;"><span>API Key (stored locally on this device)</span><input type="password" class="air-prov-key" value="${esc(p.api_key || "")}" placeholder="Paste key for ${esc(p.label)}" /></label>
        </div>
      </div>`
    )
    .join("");
}

function renderTaskRoutes(cfg) {
  const wrap = $("air-task-routes");
  if (!wrap) return;
  wrap.innerHTML = AI_TASKS.map((t) => {
    const r = cfg.task_routes[t.id] || cfg.default_route;
    return `<div class="air-route-row" data-task-id="${esc(t.id)}">
      <div class="air-route-lbl"><strong>${esc(t.label)}</strong><span class="muted small">${esc(t.id)}</span></div>
      <select class="air-task-prof">${profileOptionsHtml(cfg, r.profile_id)}</select>
      <input type="text" class="air-task-model" value="${esc(r.model || "")}" placeholder="Model ID (optional override)" />
    </div>`;
  }).join("");
}

function renderScopedRules(cfg) {
  const wrap = $("air-subject-routes");
  if (!wrap) return;
  const rules = cfg.scoped_rules || [];
  if (rules.length === 0) {
    wrap.innerHTML = `<p class="muted small">No batch or subject overrides yet. Add one below (for example: Batch <strong>Pre-Aarambh 9th</strong> or Subject <strong>Olympiad Maths</strong> &rarr; DeepSeek / Gemini).</p>`;
    return;
  }
  wrap.innerHTML = rules
    .map((r) => {
      const prof = cfg.key_profiles?.[r.profile_id]?.label || r.profile_id;
      const scopeParts = [];
      if (r.batch) scopeParts.push(`Batch: ${r.batch}`);
      if (r.subject) scopeParts.push(`Subject: ${r.subject}`);
      scopeParts.push(r.task && r.task !== "all" ? `Task: ${r.task}` : "All Tasks");
      return `<div class="timeline-row">
        <div>
          <strong>${esc(scopeParts.join(" · "))}</strong> &rarr; <span class="badge badge-outline">${esc(prof)}</span> <code>${esc(r.model || "(profile default)")}</code>
        </div>
        <button type="button" class="ghost-btn small air-del-rule" data-rule-id="${esc(r.id)}">Remove</button>
      </div>`;
    })
    .join("");
}

function refreshSelectors(cfg) {
  const ruleProfSel = $("air-rule-prof");
  if (ruleProfSel) {
    const firstId = Object.keys(cfg.key_profiles)[0] || "openrouter_default";
    ruleProfSel.innerHTML = profileOptionsHtml(cfg, ruleProfSel.value || firstId);
  }
  const newProvSel = $("air-new-provider");
  if (newProvSel && !newProvSel.options.length) {
    newProvSel.innerHTML = Object.values(BUILTIN_PROVIDERS)
      .map((p) => `<option value="${esc(p.id)}">${esc(p.label)}</option>`)
      .join("");
  }
  const scopeSel = $("air-rule-task");
  if (scopeSel && !scopeSel.options.length) {
    scopeSel.innerHTML = `<option value="all">All Tasks</option>` +
      AI_TASKS.map((t) => `<option value="${esc(t.id)}">Only: ${esc(t.label)}</option>`).join("");
  }
  const subjPresets = $("air-subj-presets");
  if (subjPresets && !subjPresets.children.length) {
    subjPresets.innerHTML = DEFAULT_SUBJECT_TRACKS.map((s) => `<option value="${esc(s)}"></option>`).join("");
  }
  if ($("air-test-task") && !$("air-test-task").options.length) {
    $("air-test-task").innerHTML = AI_TASKS.map((t) => `<option value="${esc(t.id)}">${esc(t.label)}</option>`).join("");
  }
  if ($("air-test-subj") && !$("air-test-subj").options.length) {
    $("air-test-subj").innerHTML = DEFAULT_SUBJECT_TRACKS.map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join("");
  }
}

function updateLiveResolverPreview(cfg) {
  const task = $("air-test-task")?.value || "smart_notes";
  const subj = $("air-test-subj")?.value || "Physics";
  const batch = $("air-test-batch")?.value || "";
  const resolved = resolveRoute(task, subj, batch, cfg);
  const out = $("air-test-out");
  if (out) {
    out.textContent = `${resolved.profile.label} · model: ${resolved.model} · rule: ${resolved.matchedRule}`;
  }
}

export function initAiRouterUi(showBanner) {
  const root = $("ai-router-card");
  if (!root) return;

  let cfg = loadAiRouterConfig();
  const renderAll = () => {
    renderProfilesList(cfg);
    renderTaskRoutes(cfg);
    renderScopedRules(cfg);
    refreshSelectors(cfg);
    updateLiveResolverPreview(cfg);
  };
  renderAll();

  const collectInlineEdits = () => {
    root.querySelectorAll(".air-provider-card").forEach((card) => {
      const pid = card.dataset.profId;
      if (cfg.key_profiles[pid]) {
        cfg.key_profiles[pid].base_url = card.querySelector(".air-prov-url").value.trim();
        cfg.key_profiles[pid].default_model = card.querySelector(".air-prov-model").value.trim();
        cfg.key_profiles[pid].api_key = card.querySelector(".air-prov-key").value.trim();
      }
    });
    root.querySelectorAll(".air-route-row").forEach((row) => {
      const tid = row.dataset.taskId;
      cfg.task_routes[tid] = {
        profile_id: row.querySelector(".air-task-prof").value,
        model: row.querySelector(".air-task-model").value.trim(),
      };
    });
  };

  $("air-save-all-btn")?.addEventListener("click", () => {
    collectInlineEdits();
    saveAiRouterConfig(cfg);
    renderAll();
    showBanner("Saved all API Key Profiles and per-task model routes locally.", "ok");
  });

  $("air-new-provider")?.addEventListener("change", () => {
    const preset = BUILTIN_PROVIDERS[$("air-new-provider").value];
    if (preset) {
      $("air-new-url").value = preset.base_url;
      $("air-new-model").value = preset.default_model;
    }
  });

  $("air-add-profile-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    collectInlineEdits();
    const provId = $("air-new-provider").value;
    const preset = BUILTIN_PROVIDERS[provId] || BUILTIN_PROVIDERS.custom_openai;
    const label = $("air-new-label").value.trim() || `${preset.label} Key`;
    const id = `prof_${Date.now()}`;
    cfg.key_profiles[id] = {
      id,
      label,
      provider: preset.id,
      protocol: preset.protocol,
      base_url: $("air-new-url").value.trim() || preset.base_url,
      default_model: $("air-new-model").value.trim() || preset.default_model,
      api_key: $("air-new-key").value.trim(),
    };
    saveAiRouterConfig(cfg);
    $("air-new-label").value = "";
    $("air-new-key").value = "";
    renderAll();
    showBanner(`Added API Key Profile '${label}'. You can now assign it to any Task, Subject, or Batch.`, "ok");
  });

  $("air-providers-list")?.addEventListener("click", (e) => {
    const btn = e.target.closest(".air-del-prof");
    if (!btn) return;
    collectInlineEdits();
    delete cfg.key_profiles[btn.dataset.profId];
    saveAiRouterConfig(cfg);
    renderAll();
    showBanner("Removed API Key Profile.", "warn");
  });

  $("air-subj-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    collectInlineEdits();
    const batch = $("air-rule-batch").value.trim();
    const subject = $("air-rule-subj").value.trim();
    const task = $("air-rule-task").value || "all";
    const profile_id = $("air-rule-prof").value;
    const model = $("air-rule-model").value.trim() || cfg.key_profiles?.[profile_id]?.default_model || "";

    if (!batch && !subject) {
      showBanner("Enter at least a Batch Name or a Subject/Track for this override.", "warn");
      return;
    }

    cfg.scoped_rules = cfg.scoped_rules || [];
    cfg.scoped_rules.push({
      id: `rule_${Date.now()}`,
      batch,
      subject,
      task,
      profile_id,
      model,
    });
    saveAiRouterConfig(cfg);
    $("air-rule-batch").value = "";
    $("air-rule-subj").value = "";
    $("air-rule-model").value = "";
    renderAll();
    showBanner("Added Batch/Subject routing override.", "ok");
  });

  $("air-subject-routes")?.addEventListener("click", (e) => {
    const btn = e.target.closest(".air-del-rule");
    if (!btn) return;
    cfg.scoped_rules = (cfg.scoped_rules || []).filter((r) => r.id !== btn.dataset.ruleId);
    saveAiRouterConfig(cfg);
    renderAll();
    showBanner("Removed routing override.", "warn");
  });

  $("air-test-task")?.addEventListener("change", () => updateLiveResolverPreview(cfg));
  $("air-test-subj")?.addEventListener("change", () => updateLiveResolverPreview(cfg));
  $("air-test-batch")?.addEventListener("input", () => updateLiveResolverPreview(cfg));
}
