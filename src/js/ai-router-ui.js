/**
 * Phase 8 Multi-Provider, Per-Task & Per-Subject AI Router UI Controller.
 *
 * Lets the user configure API keys/base URLs for OpenRouter, Google Gemini, Groq,
 * DeepSeek, Qwen/DashScope, Moonshot Kimi, Zhipu GLM, SiliconFlow, and Custom endpoints,
 * set per-task models (subtitles, smart notes, personal notes, manim diagrams, etc.),
 * and define per-subject / track overrides (Chemistry, Physics, Formal JEE, Olympiad Maths, etc.).
 */

import {
  AI_TASKS,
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

function providerOptionsHtml(cfg, selectedId) {
  return Object.values(cfg.providers)
    .map((p) => `<option value="${esc(p.id)}" ${p.id === selectedId ? "selected" : ""}>${esc(p.label)}</option>`)
    .join("");
}

function renderProvidersList(cfg) {
  const wrap = $("air-providers-list");
  if (!wrap) return;
  wrap.innerHTML = Object.values(cfg.providers)
    .map(
      (p) => `<div class="air-provider-card" data-prov-id="${esc(p.id)}">
        <div class="air-prov-head">
          <strong>${esc(p.label)}</strong>
          <span class="badge badge-outline">${esc(p.protocol)}</span>
        </div>
        <div class="air-prov-grid">
          <label class="field"><span>Base URL</span><input type="url" class="air-prov-url" value="${esc(p.base_url)}" /></label>
          <label class="field"><span>Default Model</span><input type="text" class="air-prov-model" value="${esc(p.default_model)}" /></label>
          <label class="field" style="grid-column:1/-1;"><span>API Key (local only)</span><input type="password" class="air-prov-key" value="${esc(p.api_key || "")}" placeholder="Paste API key for ${esc(p.label)}" /></label>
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
      <select class="air-task-prov">${providerOptionsHtml(cfg, r.provider)}</select>
      <input type="text" class="air-task-model" value="${esc(r.model || "")}" placeholder="Model ID" />
    </div>`;
  }).join("");
}

function renderSubjectRoutes(cfg) {
  const wrap = $("air-subject-routes");
  if (!wrap) return;
  const entries = Object.entries(cfg.subject_routes || {});
  if (entries.length === 0) {
    wrap.innerHTML = `<p class="muted small">No subject overrides yet. Add one below (e.g., <strong>Olympiad Maths</strong> &rarr; DeepSeek <code>deepseek-v4-pro</code>, or <strong>Chemistry</strong> &rarr; Google Gemini).</p>`;
    return;
  }
  wrap.innerHTML = entries
    .map(([subj, rule]) => {
      const prov = cfg.providers[rule.provider]?.label || rule.provider;
      const taskNote = rule.task_overrides
        ? Object.entries(rule.task_overrides)
            .map(([tk, tr]) => `${tk}: ${tr.provider}/${tr.model}`)
            .join(" · ")
        : "";
      return `<div class="timeline-row">
        <div>
          <strong>${esc(subj)}</strong> &rarr; <span class="badge badge-outline">${esc(prov)}</span> <code>${esc(rule.model)}</code>
          ${taskNote ? `<div class="muted small">Task overrides: ${esc(taskNote)}</div>` : ""}
        </div>
        <button type="button" class="ghost-btn small air-del-subj" data-subj="${esc(subj)}">Remove</button>
      </div>`;
    })
    .join("");
}

function updateLiveResolverPreview(cfg) {
  const task = $("air-test-task")?.value || "smart_notes";
  const subj = $("air-test-subj")?.value || "Olympiad Maths";
  const resolved = resolveRoute(task, subj, cfg);
  const out = $("air-test-out");
  if (out) {
    out.textContent = `Resolved -> ${resolved.providerConfig.label} | model: ${resolved.model} | rule: ${resolved.matchedRule}`;
  }
}

export function initAiRouterUi(showBanner) {
  const root = $("ai-router-card");
  if (!root) return;

  let cfg = loadAiRouterConfig();
  renderProvidersList(cfg);
  renderTaskRoutes(cfg);
  renderSubjectRoutes(cfg);

  // Populate subject override selector & preview dropdowns
  const subjProvSel = $("air-subj-prov");
  if (subjProvSel) subjProvSel.innerHTML = providerOptionsHtml(cfg, "deepseek");
  const subjTaskSel = $("air-subj-task-scope");
  if (subjTaskSel) {
    subjTaskSel.innerHTML = `<option value="all">All Tasks for This Subject</option>` +
      AI_TASKS.map((t) => `<option value="${esc(t.id)}">Only: ${esc(t.label)}</option>`).join("");
  }
  const subjPresets = $("air-subj-presets");
  if (subjPresets) {
    subjPresets.innerHTML = DEFAULT_SUBJECT_TRACKS.map((s) => `<option value="${esc(s)}"></option>`).join("");
  }
  if ($("air-test-task")) {
    $("air-test-task").innerHTML = AI_TASKS.map((t) => `<option value="${esc(t.id)}">${esc(t.label)}</option>`).join("");
  }
  if ($("air-test-subj")) {
    $("air-test-subj").innerHTML = DEFAULT_SUBJECT_TRACKS.map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join("");
  }
  updateLiveResolverPreview(cfg);

  $("air-save-all-btn")?.addEventListener("click", () => {
    // Collect provider configs
    root.querySelectorAll(".air-provider-card").forEach((card) => {
      const pid = card.dataset.provId;
      if (cfg.providers[pid]) {
        cfg.providers[pid].base_url = card.querySelector(".air-prov-url").value.trim();
        cfg.providers[pid].default_model = card.querySelector(".air-prov-model").value.trim();
        cfg.providers[pid].api_key = card.querySelector(".air-prov-key").value.trim();
      }
    });
    // Collect per-task routes
    root.querySelectorAll(".air-route-row").forEach((row) => {
      const tid = row.dataset.taskId;
      cfg.task_routes[tid] = {
        provider: row.querySelector(".air-task-prov").value,
        model: row.querySelector(".air-task-model").value.trim(),
      };
    });
    saveAiRouterConfig(cfg);
    updateLiveResolverPreview(cfg);
    showBanner("Multi-Provider AI Router & per-task model routes saved locally.", "ok");
  });

  $("air-subj-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const subj = $("air-subj-name").value.trim();
    const prov = $("air-subj-prov").value;
    const model = $("air-subj-model").value.trim() || cfg.providers[prov]?.default_model || "";
    const scope = $("air-subj-task-scope").value;
    if (!subj) return;

    cfg.subject_routes = cfg.subject_routes || {};
    if (scope === "all") {
      const existingOverrides = cfg.subject_routes[subj]?.task_overrides || {};
      cfg.subject_routes[subj] = { provider: prov, model, task_overrides: existingOverrides };
    } else {
      const existing = cfg.subject_routes[subj] || {
        provider: cfg.default_route.provider,
        model: cfg.default_route.model,
        task_overrides: {},
      };
      existing.task_overrides = existing.task_overrides || {};
      existing.task_overrides[scope] = { provider: prov, model };
      cfg.subject_routes[subj] = existing;
    }

    saveAiRouterConfig(cfg);
    renderSubjectRoutes(cfg);
    updateLiveResolverPreview(cfg);
    $("air-subj-name").value = "";
    $("air-subj-model").value = "";
    showBanner(`Saved subject route for '${subj}' (${prov} / ${model}).`, "ok");
  });

  $("air-subject-routes")?.addEventListener("click", (e) => {
    const btn = e.target.closest(".air-del-subj");
    if (!btn) return;
    delete cfg.subject_routes[btn.dataset.subj];
    saveAiRouterConfig(cfg);
    renderSubjectRoutes(cfg);
    updateLiveResolverPreview(cfg);
    showBanner(`Removed subject override '${btn.dataset.subj}'.`, "warn");
  });

  $("air-test-task")?.addEventListener("change", () => updateLiveResolverPreview(cfg));
  $("air-test-subj")?.addEventListener("change", () => updateLiveResolverPreview(cfg));
}
