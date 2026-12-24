/**
 * Multi-Provider, Per-Task, Per-Subject & Per-Batch AI Model Router (BYO-Key).
 *
 * Supports multiple Named API Key / Endpoint Profiles (reuse the SAME key across tasks
 * OR assign DIFFERENT keys, endpoints, and models per task, subject, or batch).
 */

const ROUTER_STORAGE_KEY = "autonotes.ai_router.v2";
const LEGACY_ROUTER_KEY = "autonotes.ai_router.v1";
const LEGACY_OR_KEY = "autonotes.openrouter_config.v1";

export const BUILTIN_PROVIDERS = {
  openrouter: {
    id: "openrouter",
    label: "OpenRouter (Multi-Model / Free)",
    protocol: "openai",
    base_url: "https://openrouter.ai/api/v1",
    default_model: "openrouter/free",
    api_key: "",
  },
  google_gemini: {
    id: "google_gemini",
    label: "Google AI Studio (Gemini API)",
    protocol: "gemini",
    base_url: "https://generativelanguage.googleapis.com/v1beta",
    default_model: "gemini-2.5-flash",
    api_key: "",
  },
  groq: {
    id: "groq",
    label: "Groq (Ultra-Fast Open Weights)",
    protocol: "openai",
    base_url: "https://api.groq.com/openai/v1",
    default_model: "llama-3.3-70b-versatile",
    api_key: "",
  },
  deepseek: {
    id: "deepseek",
    label: "DeepSeek (Reasoning / Math)",
    protocol: "openai",
    base_url: "https://api.deepseek.com",
    default_model: "deepseek-chat",
    api_key: "",
  },
  qwen_dashscope: {
    id: "qwen_dashscope",
    label: "Alibaba Qwen / DashScope",
    protocol: "openai",
    base_url: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    default_model: "qwen-plus",
    api_key: "",
  },
  moonshot_kimi: {
    id: "moonshot_kimi",
    label: "Moonshot Kimi",
    protocol: "openai",
    base_url: "https://api.moonshot.cn/v1",
    default_model: "kimi-k2",
    api_key: "",
  },
  zhipu_glm: {
    id: "zhipu_glm",
    label: "Zhipu GLM",
    protocol: "openai",
    base_url: "https://open.bigmodel.cn/api/paas/v4",
    default_model: "glm-4.5",
    api_key: "",
  },
  siliconflow: {
    id: "siliconflow",
    label: "SiliconFlow (Open-Weight Hub)",
    protocol: "openai",
    base_url: "https://api.siliconflow.cn/v1",
    default_model: "Qwen/Qwen3-32B",
    api_key: "",
  },
  custom_openai: {
    id: "custom_openai",
    label: "Custom OpenAI-Compatible (Local / Any URL)",
    protocol: "openai",
    base_url: "http://127.0.0.1:11434/v1",
    default_model: "qwen3:8b",
    api_key: "",
  },
};

export const AI_TASKS = [
  { id: "subtitle_summary", label: "Subtitle & Page Summaries" },
  { id: "smart_notes", label: "Smart Notes Generation (Long Theory)" },
  { id: "personal_notes", label: "Personal Notes (Short + Interleaved)" },
  { id: "manim_diagram", label: "Manim / Procedural Diagram Code" },
  { id: "dict_definition", label: "Study Dictionary Context Adaptation" },
  { id: "stt_cleanup", label: "Hinglish & [Overlap] Transcript Cleanup" },
];

export const DEFAULT_SUBJECT_TRACKS = [
  "Physics",
  "Chemistry",
  "Mathematics",
  "Formal JEE",
  "Olympiad Maths",
  "Olympiad Physics",
  "CS / Informatics",
  "General",
];

export function defaultRouterConfig() {
  const key_profiles = {
    openrouter_default: {
      id: "openrouter_default",
      label: "OpenRouter (Default)",
      provider: "openrouter",
      protocol: "openai",
      base_url: "https://openrouter.ai/api/v1",
      default_model: "openrouter/free",
      api_key: "",
    },
    gemini_default: {
      id: "gemini_default",
      label: "Google Gemini",
      provider: "google_gemini",
      protocol: "gemini",
      base_url: "https://generativelanguage.googleapis.com/v1beta",
      default_model: "gemini-2.5-flash",
      api_key: "",
    },
    groq_default: {
      id: "groq_default",
      label: "Groq Fast",
      provider: "groq",
      protocol: "openai",
      base_url: "https://api.groq.com/openai/v1",
      default_model: "llama-3.3-70b-versatile",
      api_key: "",
    },
    deepseek_default: {
      id: "deepseek_default",
      label: "DeepSeek",
      provider: "deepseek",
      protocol: "openai",
      base_url: "https://api.deepseek.com",
      default_model: "deepseek-chat",
      api_key: "",
    },
  };

  return {
    schema_version: "2.0",
    default_route: { profile_id: "openrouter_default", model: "openrouter/free" },
    key_profiles,
    task_routes: {
      subtitle_summary: { profile_id: "openrouter_default", model: "openrouter/free" },
      smart_notes: { profile_id: "openrouter_default", model: "openrouter/free" },
      personal_notes: { profile_id: "openrouter_default", model: "openrouter/free" },
      manim_diagram: { profile_id: "openrouter_default", model: "openrouter/free" },
      dict_definition: { profile_id: "openrouter_default", model: "openrouter/free" },
      stt_cleanup: { profile_id: "openrouter_default", model: "openrouter/free" },
    },
    scoped_rules: [],
  };
}

export function loadAiRouterConfig() {
  const base = defaultRouterConfig();
  try {
    const raw = localStorage.getItem(ROUTER_STORAGE_KEY);
    if (raw) {
      const saved = JSON.parse(raw);
      return {
        ...base,
        ...saved,
        key_profiles: { ...base.key_profiles, ...(saved.key_profiles || {}) },
        task_routes: { ...base.task_routes, ...(saved.task_routes || {}) },
        scoped_rules: Array.isArray(saved.scoped_rules) ? saved.scoped_rules : [],
      };
    }

    const legacyOr = localStorage.getItem(LEGACY_OR_KEY);
    if (legacyOr) {
      const parsed = JSON.parse(legacyOr);
      if (parsed.api_key) {
        base.key_profiles.openrouter_default.api_key = parsed.api_key;
        if (parsed.base_url) base.key_profiles.openrouter_default.base_url = parsed.base_url;
        if (parsed.model) {
          base.key_profiles.openrouter_default.default_model = parsed.model;
          base.default_route.model = parsed.model;
        }
      }
    }
    const legacyV1 = localStorage.getItem(LEGACY_ROUTER_KEY);
    if (legacyV1) {
      const v1 = JSON.parse(legacyV1);
      for (const [pid, p] of Object.entries(v1.providers || {})) {
        if (p && p.api_key) {
          base.key_profiles[`migrated_${pid}`] = {
            id: `migrated_${pid}`,
            label: p.label || pid,
            provider: pid,
            protocol: p.protocol || "openai",
            base_url: p.base_url || "",
            default_model: p.default_model || "",
            api_key: p.api_key,
          };
        }
      }
    }
    return base;
  } catch {
    return base;
  }
}

export function saveAiRouterConfig(cfg) {
  localStorage.setItem(ROUTER_STORAGE_KEY, JSON.stringify(cfg));
}

function norm(s) {
  return String(s || "").trim().toLowerCase();
}

export function resolveRoute(taskId, subjectTrack = "General", batchName = "", cfg = null) {
  const router = cfg || loadAiRouterConfig();
  const bNorm = norm(batchName);
  const sNorm = norm(subjectTrack);
  const tNorm = norm(taskId);

  let bestRule = null;
  let bestScore = -1;

  for (const r of router.scoped_rules || []) {
    const rb = norm(r.batch);
    const rs = norm(r.subject);
    const rt = norm(r.task || "all");

    if (rb && rb !== bNorm) continue;
    if (rs && rs !== sNorm) continue;
    if (rt && rt !== "all" && rt !== tNorm) continue;

    const score = (rb ? 4 : 0) + (rs ? 2 : 0) + (rt && rt !== "all" ? 1 : 0);
    if (score > bestScore) {
      bestScore = score;
      bestRule = r;
    }
  }

  let chosen = null;
  let matchedRule = "global_default";

  if (bestRule && bestRule.profile_id) {
    chosen = { profile_id: bestRule.profile_id, model: bestRule.model };
    const parts = [];
    if (bestRule.batch) parts.push(`batch:${bestRule.batch}`);
    if (bestRule.subject) parts.push(`subject:${bestRule.subject}`);
    if (bestRule.task && bestRule.task !== "all") parts.push(`task:${bestRule.task}`);
    matchedRule = parts.join(" + ") || "scoped_rule";
  } else if (router.task_routes?.[taskId]?.profile_id) {
    chosen = router.task_routes[taskId];
    matchedRule = `task:${taskId}`;
  } else {
    chosen = router.default_route;
  }

  const allProfiles = router.key_profiles || {};
  const firstProfile = Object.values(allProfiles)[0] || defaultRouterConfig().key_profiles.openrouter_default;
  let profile = allProfiles[chosen.profile_id] || allProfiles[router.default_route.profile_id] || firstProfile;
  let model = String(chosen.model || profile.default_model || "").trim();

  if (!profile.api_key && profile.provider !== "custom_openai") {
    const fallback = Object.values(allProfiles).find(
      (p) => p.api_key || p.provider === "custom_openai"
    );
    if (fallback) {
      matchedRule = `${matchedRule} (fallback -> ${fallback.label})`;
      profile = fallback;
      if (!model || chosen.profile_id !== fallback.id) {
        model = fallback.default_model || model;
      }
    }
  }

  return {
    provider: profile.provider,
    profile,
    providerConfig: profile,
    model,
    matchedRule,
  };
}

export function hasConfiguredRouteForBuild(mode, subjectTrack = "General", batchName = "") {
  const taskId = mode === "personal" ? "personal_notes" : "smart_notes";
  const resolved = resolveRoute(taskId, subjectTrack, batchName);
  return Boolean(resolved.profile && (resolved.profile.api_key || resolved.profile.provider === "custom_openai"));
}

function parseDataUrl(dataUrl) {
  const m = String(dataUrl || "").match(/^data:([^;]+);base64,(.+)$/);
  if (!m) return null;
  return { mime: m[1], base64: m[2] };
}

export async function callRoutedModel({
  taskId,
  subjectTrack = "General",
  batchName = "",
  systemPrompt,
  userText,
  imageDataUrls = [],
  temperature = 0.15,
  routerConfig = null,
}) {
  const route = resolveRoute(taskId, subjectTrack, batchName, routerConfig);
  const prov = route.profile;

  if (!prov.api_key && prov.provider !== "custom_openai") {
    throw new Error(
      `No API key configured for '${prov.label}' (route: ${route.matchedRule}). Add an API Key Profile in Builder -> AI Model Router.`
    );
  }

  if (prov.protocol === "gemini") {
    const base = (prov.base_url || "https://generativelanguage.googleapis.com/v1beta").replace(/\/+$/, "");
    const url = `${base}/models/${encodeURIComponent(route.model)}:generateContent`;

    const parts = [{ text: userText }];
    for (const dataUrl of imageDataUrls.slice(0, 12)) {
      const parsed = parseDataUrl(dataUrl);
      if (parsed) {
        parts.push({ inline_data: { mime_type: parsed.mime, data: parsed.base64 } });
      }
    }

    const resp = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": prov.api_key,
      },
      body: JSON.stringify({
        system_instruction: { parts: [{ text: systemPrompt }] },
        contents: [{ role: "user", parts }],
        generationConfig: { temperature },
      }),
    });
    if (!resp.ok) {
      throw new Error(`Gemini API error (${resp.status}): ${await resp.text()}`);
    }
    const data = await resp.json();
    const text = (data?.candidates?.[0]?.content?.parts || [])
      .map((p) => p.text || "")
      .join("\n")
      .trim();
    if (!text) throw new Error("Gemini API returned an empty response.");
    return { text, route };
  }

  const base = (prov.base_url || "").replace(/\/+$/, "");
  const endpoint = base.endsWith("/chat/completions") ? base : `${base}/chat/completions`;

  const userContent =
    imageDataUrls.length > 0
      ? [
          { type: "text", text: userText },
          ...imageDataUrls.slice(0, 12).map((u) => ({ type: "image_url", image_url: { url: u } })),
        ]
      : userText;

  const headers = { "Content-Type": "application/json" };
  if (prov.api_key) {
    headers.Authorization = `Bearer ${prov.api_key}`;
  }
  if (prov.provider === "openrouter") {
    headers["HTTP-Referer"] = "https://autonotes.local";
    headers["X-Title"] = "AutoNotes";
  }

  const resp = await fetch(endpoint, {
    method: "POST",
    headers,
    body: JSON.stringify({
      model: route.model,
      temperature,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userContent },
      ],
    }),
  });

  if (!resp.ok) {
    throw new Error(`${prov.label} API error (${resp.status}): ${await resp.text()}`);
  }
  const data = await resp.json();
  const text = data?.choices?.[0]?.message?.content;
  if (!text) throw new Error(`${prov.label} returned an empty response.`);
  return { text, route };
}
