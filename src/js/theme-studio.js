/**
 * Phase 6 Post-Install Theme & Layout Customizer.
 *
 * Tactile, anti-"AI slop" design system editable by the user AFTER `.exe` or `.apk`
 * installation: curated presets, custom CSS color tokens, typography, font scale,
 * corner radius, content width, density, and JSON import/export.
 */

const STUDIO_STORAGE_KEY = "autonotes.theme_studio.v1";

export const THEME_PRESETS = {
  obsidian_ink: {
    label: "Obsidian Ink",
    baseMode: "dark",
    bg: "#0e1116",
    surface: "#151a22",
    surface2: "#1d2430",
    border: "#2a3342",
    text: "#e6ebf3",
    muted: "#919eb3",
    accent: "#3b82f6",
    accentStrong: "#2563eb",
    font: "clean",
    fontSize: 15,
    radius: 12,
    width: "balanced",
    density: "comfortable",
  },
  warm_paper: {
    label: "Warm Paper",
    baseMode: "light",
    bg: "#f6f2ea",
    surface: "#fffdf9",
    surface2: "#efe9dd",
    border: "#ddd4c4",
    text: "#1e1b18",
    muted: "#6b6256",
    accent: "#b45309",
    accentStrong: "#92400e",
    font: "serif",
    fontSize: 16,
    radius: 10,
    width: "balanced",
    density: "comfortable",
  },
  matcha_studio: {
    label: "Matcha Studio",
    baseMode: "light",
    bg: "#f2f5f0",
    surface: "#fbfcfa",
    surface2: "#e6ece3",
    border: "#cfd9cb",
    text: "#1a241c",
    muted: "#56675a",
    accent: "#2d6a4f",
    accentStrong: "#1b4332",
    font: "clean",
    fontSize: 15,
    radius: 14,
    width: "balanced",
    density: "comfortable",
  },
  amoled_pitch: {
    label: "AMOLED Pitch",
    baseMode: "dark",
    bg: "#000000",
    surface: "#0c0e12",
    surface2: "#151922",
    border: "#232a36",
    text: "#f1f5f9",
    muted: "#8a94a6",
    accent: "#10b981",
    accentStrong: "#059669",
    font: "clean",
    fontSize: 15,
    radius: 10,
    width: "wide",
    density: "compact",
  },
  nord_slate: {
    label: "Nord Slate",
    baseMode: "dark",
    bg: "#1f2430",
    surface: "#262c3a",
    surface2: "#2f3748",
    border: "#3d475c",
    text: "#e5e9f0",
    muted: "#9aa5b8",
    accent: "#88c0d0",
    accentStrong: "#5e81ac",
    font: "mono",
    fontSize: 14,
    radius: 8,
    width: "balanced",
    density: "comfortable",
  },
  high_contrast: {
    label: "High Contrast",
    baseMode: "dark",
    bg: "#09090b",
    surface: "#121216",
    surface2: "#1c1c22",
    border: "#52525b",
    text: "#ffffff",
    muted: "#d4d4d8",
    accent: "#facc15",
    accentStrong: "#eab308",
    font: "clean",
    fontSize: 16,
    radius: 6,
    width: "balanced",
    density: "comfortable",
  },
};

const FONT_STACKS = {
  clean: 'system-ui, -apple-system, "Segoe UI", Roboto, Ubuntu, Cantarell, sans-serif',
  serif: 'Georgia, "Iowan Old Style", "Palatino Linotype", "Book Antiqua", serif',
  mono: 'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace',
};

const WIDTH_MAP = {
  compact: "860px",
  balanced: "1120px",
  wide: "1440px",
};

const $ = (id) => document.getElementById(id);

export function loadThemeStudioConfig() {
  try {
    const raw = localStorage.getItem(STUDIO_STORAGE_KEY);
    return raw ? { ...THEME_PRESETS.obsidian_ink, ...JSON.parse(raw) } : { ...THEME_PRESETS.obsidian_ink };
  } catch {
    return { ...THEME_PRESETS.obsidian_ink };
  }
}

export function saveThemeStudioConfig(cfg) {
  localStorage.setItem(STUDIO_STORAGE_KEY, JSON.stringify(cfg));
}

function hexToRgba(hex, alpha) {
  const clean = String(hex || "#3b82f6").replace("#", "");
  if (clean.length !== 6) return `rgba(59, 130, 246, ${alpha})`;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/**
 * Applies all custom CSS variables immediately to `:root`.
 * @param {object} cfg
 */
export function applyThemeStudioConfig(cfg) {
  const root = document.documentElement;
  root.setAttribute("data-theme", cfg.baseMode === "light" ? "light" : "dark");
  root.setAttribute("data-density", cfg.density || "comfortable");

  root.style.setProperty("--bg", cfg.bg);
  root.style.setProperty("--surface", cfg.surface);
  root.style.setProperty("--surface-2", cfg.surface2);
  root.style.setProperty("--border", cfg.border);
  root.style.setProperty("--text", cfg.text);
  root.style.setProperty("--muted", cfg.muted);
  root.style.setProperty("--accent", cfg.accent);
  root.style.setProperty("--accent-strong", cfg.accentStrong || cfg.accent);
  root.style.setProperty("--accent-soft", hexToRgba(cfg.accent, 0.14));
  root.style.setProperty("--radius", `${Number(cfg.radius) ?? 12}px`);
  root.style.setProperty("--app-font", FONT_STACKS[cfg.font] || FONT_STACKS.clean);
  root.style.setProperty("--app-font-size", `${Number(cfg.fontSize) || 15}px`);
  root.style.setProperty("--content-max-width", WIDTH_MAP[cfg.width] || WIDTH_MAP.balanced);

  const toggle = $("theme-toggle");
  if (toggle) {
    toggle.textContent = cfg.baseMode === "dark" ? "Switch to Light" : "Switch to Dark";
  }
}

function syncStudioInputs(cfg) {
  if (!$("ts-bg")) return;
  $("ts-bg").value = cfg.bg;
  $("ts-surface").value = cfg.surface;
  $("ts-accent").value = cfg.accent;
  $("ts-text").value = cfg.text;
  $("ts-border").value = cfg.border;
  $("ts-font").value = cfg.font || "clean";
  $("ts-font-size").value = cfg.fontSize || 15;
  $("ts-font-size-val").textContent = `${cfg.fontSize || 15}px`;
  $("ts-radius").value = cfg.radius ?? 12;
  $("ts-radius-val").textContent = `${cfg.radius ?? 12}px`;
  $("ts-width").value = cfg.width || "balanced";
  $("ts-density").value = cfg.density || "comfortable";
}

export function initThemeStudio(showBanner) {
  let current = loadThemeStudioConfig();
  applyThemeStudioConfig(current);

  const presetWrap = $("ts-presets");
  if (!presetWrap) return;

  presetWrap.innerHTML = Object.entries(THEME_PRESETS)
    .map(
      ([key, p]) => `<button type="button" class="preset-swatch" data-preset="${key}">
        <span class="swatch-dots">
          <i style="background:${p.bg}"></i>
          <i style="background:${p.surface}"></i>
          <i style="background:${p.accent}"></i>
        </span>
        <span>${p.label}</span>
      </button>`
    )
    .join("");

  syncStudioInputs(current);

  presetWrap.addEventListener("click", (e) => {
    const btn = e.target.closest(".preset-swatch");
    if (!btn) return;
    const preset = THEME_PRESETS[btn.dataset.preset];
    if (!preset) return;
    current = { ...preset };
    applyThemeStudioConfig(current);
    saveThemeStudioConfig(current);
    syncStudioInputs(current);
    showBanner(`Applied '${preset.label}' theme.`, "ok");
  });

  const bindLive = (id, key, transform = (v) => v, displayId = null, suffix = "") => {
    const el = $(id);
    if (!el) return;
    el.addEventListener("input", () => {
      current = { ...current, [key]: transform(el.value) };
      if (key === "accent") current.accentStrong = current.accent;
      if (displayId && $(displayId)) $(displayId).textContent = `${el.value}${suffix}`;
      applyThemeStudioConfig(current);
      saveThemeStudioConfig(current);
    });
  };

  bindLive("ts-bg", "bg");
  bindLive("ts-surface", "surface");
  bindLive("ts-accent", "accent");
  bindLive("ts-text", "text");
  bindLive("ts-border", "border");
  bindLive("ts-font", "font");
  bindLive("ts-font-size", "fontSize", Number, "ts-font-size-val", "px");
  bindLive("ts-radius", "radius", Number, "ts-radius-val", "px");
  bindLive("ts-width", "width");
  bindLive("ts-density", "density");

  $("ts-export-btn")?.addEventListener("click", () => {
    const blob = new Blob([JSON.stringify(current, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "autonotes-theme.json";
    a.click();
    URL.revokeObjectURL(url);
    showBanner("Exported custom theme JSON.", "ok");
  });

  $("ts-import-btn")?.addEventListener("click", () => $("ts-import-input")?.click());
  $("ts-import-input")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      current = { ...THEME_PRESETS.obsidian_ink, ...parsed };
      applyThemeStudioConfig(current);
      saveThemeStudioConfig(current);
      syncStudioInputs(current);
      showBanner(`Imported theme from ${file.name}.`, "ok");
    } catch (err) {
      showBanner(`Invalid theme JSON: ${err.message}`, "err");
    }
    e.target.value = "";
  });

  $("ts-reset-btn")?.addEventListener("click", () => {
    current = { ...THEME_PRESETS.obsidian_ink };
    applyThemeStudioConfig(current);
    saveThemeStudioConfig(current);
    syncStudioInputs(current);
    showBanner("Theme reset to Obsidian Ink default.", "ok");
  });
}
