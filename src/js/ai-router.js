/**
 * Phase 8 Multi-Provider, Per-Task & Per-Subject AI Model Router (BYO-Key).
 *
 * Lets you assign DIFFERENT providers and DIFFERENT models for:
 * 1) Every task/work type:
 *    - `subtitle_summary`  (short per-page / subtitle summaries)
 *    - `smart_notes`       (long-form Smart Notes generation)
 *    - `personal_notes`    (interleaved Personal Notes generation)
 *    - `manim_diagram`     (Manim-style procedural diagram code generation)
 *    - `dict_definition`   (Study Dictionary context adaptation)
 *    - `stt_cleanup`       (Hinglish & [Overlap] transcript cleanup)
 * 2) Every subject / track:
 *    - `Physics`, `Chemistry`, `Mathematics`, `Formal JEE`,
 *      `Olympiad Maths`, `Olympiad Physics`, `CS / Informatics`, `General`
 *      (plus user-added custom subjects/tracks).
 * 3) Any provider (including Chinese & local OpenAI-compatible APIs):
 *    - OpenRouter (`https://openrouter.ai/api/v1`)
 *    - Google AI Studio Gemini (`https://generativelanguage.googleapis.com/v1beta`)
 *    - Groq (`https://api.groq.com/openai/v1`)
 *    - DeepSeek (`https://api.deepseek.com`)
 *    - Alibaba Qwen / Model Studio (`https://dashscope.aliyuncs.com/compatible-mode/v1`)
 *    - Moonshot Kimi (`https://api.moonshot.cn/v1`)
 *    - Zhipu GLM (`https://open.bigmodel.cn/api/paas/v4`)
 *    - SiliconFlow (`https://api.siliconflow.cn/v1`)
 *    - Custom OpenAI-compatible (Ollama, vLLM, LM Studio, etc.)
 *
 * Resolution precedence:
 *   `task + subject rule` -> `subject default` -> `task default` -> `global default`.
 */

const ROUTER_STORAGE_KEY = "autonotes.ai_router.v1";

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
    label: "DeepSeek (Chinese / Reasoning)",
    protocol: "openai",
    base_url: "https://api.deepseek.com",
    default_model: "deepseek-flash",
    api_key: "",
  },
  qwen_dashscope: {
    id: "qwen_dashscope",
    label: "Alibaba Qwen / DashScope (Chinese)",
    protocol: "openai",
    base_url: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    default_model: "qwen3.7-plus",
    api_key: "",
  },
  moonshot_kimi: {
    id: "moonshot_kimi",
    label: "Moonshot Kimi (Chinese)",
    protocol: "openai",
    base_url: "https://api.moonshot.cn/v1",
    default_model: "kimi-k2",
    api_key: "",
  },
  zhipu_glm: {
    id: "zhipu_glm",
    label: "Zhipu GLM (Chinese)",
    protocol: "openai",
    base_url: "https://open.bigmodel.cn/api/paas/v4",
    default_model: "glm-4.5",
    api_key: "",
  },
  siliconflow: {
    id: "siliconflow",
    label: "SiliconFlow (Chinese Open-Weight Hub)",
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
  const providers = {};
  for (const [k, v] of Object.entries(BUILTIN_PROVIDERS)) {
    providers[k] = { ...v };
  }
  return {
    schema_version: "1.0",
    default_route: { provider: "openrouter", model: "openrouter/free" },
    providers,
    task_routes: {
      subtitle_summary: { provider: "groq", model: "llama-3.3-70b-versatile" },
      smart_notes: { provider: "openrouter", model: "openrouter/free" },
      personal_notes: { provider: "openrouter", model: "openrouter/free" },
      manim_diagram: { provider: "deepseek", model: "deepseek-v4-pro" },
      dict_definition: { provider: "openrouter", model: "openrouter/free" },
      stt_cleanup: { provider: "groq", model: "llama-3.3-70b-versatile" },
    },
    /**
     * Subject-wise & Task+Subject overrides.
     * Example: { "Olympiad Maths": { provider: "deepseek", model: "deepseek-v4-pro", task_overrides: { manim_diagram: { provider: "qwen_dashscope", model: "qwen3-coder-plus" } } } }
     */
    subject_routes: {},
  };
}

export function loadAiRouterConfig() {
  const base = defaultRouterConfig();
  try {
    const raw = localStorage.getItem(ROUTER_STORAGE_KEY);
    if (!raw) return base;
    const saved = JSON.parse(raw);
    return {
      ...base,
      ...saved,
      providers: { ...base.providers, ...(saved.providers || {}) },
      task_routes: { ...base.task_routes, ...(saved.task_routes || {}) },
      subject_routes: { ...(saved.subject_routes || {}) },
    };
  } catch {
    return base;
  }
}

export function saveAiRouterConfig(cfg) {
  localStorage.setItem(ROUTER_STORAGE_KEY, JSON.stringify(cfg));
}

/**
 * Resolves the active `{ provider, providerConfig, model, matchedRule }` for a
 * given `(taskId, subjectTrack)`.
 */
export function resolveRoute(taskId, subjectTrack = "General", cfg = null) {
  const router = cfg || loadAiRouterConfig();
  const subjKey = Object.keys(router.subject_routes || {}).find(
    (k) => k.toLowerCase() === String(subjectTrack || "").trim().toLowerCase()
  );
  const subjRule = subjKey ? router.subject_routes[subjKey] : null;

  let chosen = null;
  let matchedRule = "global_default";

  // 1. Highest priority: exact Task + Subject override
  if (subjRule?.task_overrides?.[taskId]?.provider) {
    chosen = subjRule.task_overrides[taskId];
    matchedRule = `subject_task:${subjKey}+${taskId}`;
  }
  // 2. Subject-wide override (e.g., Olympiad Maths -> DeepSeek V4 Pro)
  else if (subjRule?.provider) {
    chosen = subjRule;
    matchedRule = `subject:${subjKey}`;
  }
  // 3. Task-specific route (e.g., manim_diagram -> Qwen Coder / DeepSeek)
  else if (router.task_routes?.[taskId]?.provider) {
    chosen = router.task_routes[taskId];
    matchedRule = `task:${taskId}`;
  }
  // 4. Global fallback
  else {
    chosen = router.default_route;
  }

  const providerConfig = router.providers[chosen.provider] || router.providers.openrouter;
  const model = (chosen.model || providerConfig.default_model || "").trim();

  // If the chosen provider has no API key, fall back to any configured default provider with a key.
  if (!providerConfig.api_key && providerConfig.id !== "custom_openai") {
    const fallbackProv = router.providers[router.default_route.provider];
    if (fallbackProv && fallbackProv.api_key) {
      return {
        provider: fallbackProv.id,
        providerConfig: fallbackProv,
        model: router.default_route.model || fallbackProv.default_model,
        matchedRule: `${matchedRule} (fallback: missing key for ${providerConfig.id})`,
      };
    }
  }

  return {
    provider: providerConfig.id,
    providerConfig,
    model,
    matchedRule,
  };
}

function parseDataUrl(dataUrl) {
  const m = String(dataUrl || "").match(/^data:([^;]+);base64,(.+)$/);
  if (!m) return null;
  return { mime: m[1], base64: m[2] };
}

/**
 * Unified multimodal completion caller supporting BOTH:
 * - OpenAI-compatible providers (OpenRouter, Groq, DeepSeek, Qwen/DashScope,
 *   Moonshot Kimi, Zhipu GLM, SiliconFlow, Custom/Local)
 * - Google AI Studio Gemini REST API (`generateContent`)
 */
export async function callRoutedModel({
  taskId,
  subjectTrack = "General",
  systemPrompt,
  userText,
  imageDataUrls = [],
  temperature = 0.15,
  routerConfig = null,
}) {
  const route = resolveRoute(taskId, subjectTrack, routerConfig);
  const prov = route.providerConfig;

  if (!prov.api_key && prov.id !== "custom_openai") {
    throw new Error(
      `No API key configured for provider '${prov.label}' (route: ${route.matchedRule}). Add your key in the AI Router panel.`
    );
  }

  // --- Protocol A: Google AI Studio Gemini API ---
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

  // --- Protocol B: OpenAI-Compatible (OpenRouter, Groq, DeepSeek, Qwen, Kimi, GLM, SiliconFlow, Custom) ---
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
  if (prov.id === "openrouter") {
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
