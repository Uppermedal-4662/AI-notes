/**
 * Post-Install Theme & Layout Studio.
 * Editable anytime after installing the `.exe` or `.apk`, with 6 refined presets,
 * live CSS variables, hex-safe color pickers, and JSON import/export.
 */

const STUDIO_STORAGE_KEY = "autonotes.theme_studio.v1";

export const THEME_PRESETS = {
  obsidian_ink: {
    label: "Obsidian Ink",
    baseMode: "dark",
    bg: "#0e1116",
    surface: "#161b22",
    surface2: "#1d2430",
    border: "#262e3b",
    text: "#e6edf3",
    muted: "#8b949e",
    accent: "#5b8def",
    accentStrong: "#4478e0",
    font: "clean",
    fontSize: 15,
    radius: 16,
    width: "balanced",
    density: "comfortable",
  },
  warm_paper: {
    label: "Warm Paper",
    baseMode: "light",
    bg: "#f8f6f2",
    surface: "#ffffff",
    surface2: "#f1ede6",
    border: "#e3ddd3",
    text: "#1f2328",
    muted: "#656d76",
    accent: "#2f6f4e",
    accentStrong: "#24573d",
    font: "serif",
    fontSize: 16,
    radius: 16,
    width: "balanced",
    density: "comfortable",
  },
  matcha_studio: {
    label: "Matcha Studio",
    baseMode: "light",
    bg: "#f2f5f0",
    surface: "#fafbf9",
    surface2: "#e7ede4",
    border: "#d5dfd0",
    text: "#1c2620",
    muted: "#58685c",
    accent: "#3a6b4c",
    accentStrong: "#2b543a",
    font: "clean",
    fontSize: 15,
    radius: 18,
    width: "balanced",
    density: "comfortable",
  },
  amoled_pitch: {
    label: "AMOLED Pitch",
    baseMode: "dark",
    bg: "#000000",
    surface: "#111215",
    surface2: "#181a20",
    border: "#252933",
    text: "#f1f5f9",
    muted: "#8a94a6",
    accent: "#7c8cff",
    accentStrong: "#6375f2",
    font: "clean",
    fontSize: 15,
    radius: 16,
    width: "wide",
    density: "compact",
  },
  nord_slate: {
    label: "Nord Slate",
    baseMode: "dark",
    bg: "#1e2430",
    surface: "#272f3f",
    surface2: "#303a4d",
    border: "#3b475e",
    text: "#eceff4",
    muted: "#9aa6ba",
    accent: "#81a1c1",
    accentStrong: "#678bb0",
    font: "clean",
    fontSize: 15,
    radius: 16,
    width: "balanced",
    density: "comfortable",
  },
  high_contrast: {
    label: "High Contrast",
    baseMode: "dark",
    bg: "#090b10",
    surface: "#141821",
    surface2: "#1c2230",
    border: "#4b5563",
    text: "#ffffff",
    muted: "#d1d5db",
    accent: "#fbbf24",
    accentStrong: "#eab308",
    font: "mono",
    fontSize: 16,
    radius: 12,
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

function normalizeHex(val, fallback) {
  const s = String(val || "").trim();
  return /^#[0-9a-fA-F]{6}$/.test(s) ? s : fallback;
}

export function loadThemeStudioConfig() {
  try {
    const raw = localStorage.getItem(STUDIO_STORAGE_KEY);
    if (!raw) return { ...THEME_PRESETS.obsidian_ink };
    const parsed = JSON.parse(raw);
    const merged = { ...THEME_PRESETS.obsidian_ink, ...parsed };
    if (!merged.label && parsed.name) merged.label = parsed.name;
    if (!merged.baseMode && parsed.theme) merged.baseMode = parsed.theme;
    merged.border = normalizeHex(merged.border, merged.baseMode === "light" ? "#e3ddd3" : "#262e3b");
    merged.bg = normalizeHex(merged.bg, THEME_PRESETS.obsidian_ink.bg);
    merged.surface = normalizeHex(merged.surface, THEME_PRESETS.obsidian_ink.surface);
    merged.accent = normalizeHex(merged.accent, THEME_PRESETS.obsidian_ink.accent);
    merged.text = normalizeHex(merged.text, THEME_PRESETS.obsidian_ink.text);
    return merged;
  } catch {
    return { ...THEME_PRESETS.obsidian_ink };
  }
}

export function saveThemeStudioConfig(cfg) {
  localStorage.setItem(STUDIO_STORAGE_KEY, JSON.stringify(cfg));
}

function hexToRgba(hex, alpha) {
  const clean = normalizeHex(hex, "#5b8def").replace("#", "");
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function applyThemeStudioConfig(cfg) {
  const mode = (cfg.baseMode || cfg.theme) === "light" ? "light" : "dark";
  const root = document.documentElement;
  root.setAttribute("data-theme", mode);
  root.setAttribute("data-density", cfg.density || "comfortable");

  root.style.setProperty("--bg", cfg.bg);
  root.style.setProperty("--surface", cfg.surface);
  root.style.setProperty("--surface-2", cfg.surface2 || cfg.surface);
  root.style.setProperty("--border", cfg.border);
  root.style.setProperty("--text", cfg.text);
  root.style.setProperty("--muted", cfg.muted || (mode === "light" ? "#656d76" : "#8b949e"));
  root.style.setProperty("--accent", cfg.accent);
  root.style.setProperty("--accent-strong", cfg.accentStrong || cfg.accent);
  root.style.setProperty("--accent-soft", hexToRgba(cfg.accent, 0.14));
  root.style.setProperty("--radius", `${Number(cfg.radius) ?? 16}px`);
  root.style.setProperty("--app-font", FONT_STACKS[cfg.font] || FONT_STACKS.clean);
  root.style.setProperty("--app-font-size", `${Number(cfg.fontSize) || 15}px`);
  root.style.setProperty("--content-max-width", WIDTH_MAP[cfg.width] || WIDTH_MAP.balanced);

  const toggle = $("theme-toggle");
  if (toggle) {
    toggle.textContent = mode === "dark" ? "Switch to Light" : "Switch to Dark";
  }
}

function syncStudioInputs(cfg) {
  if (!$("ts-bg")) return;
  $("ts-bg").value = normalizeHex(cfg.bg, "#0e1116");
  $("ts-surface").value = normalizeHex(cfg.surface, "#161b22");
  $("ts-accent").value = normalizeHex(cfg.accent, "#5b8def");
  $("ts-text").value = normalizeHex(cfg.text, "#e6edf3");
  $("ts-border").value = normalizeHex(cfg.border, "#262e3b");
  $("ts-font").value = cfg.font || "clean";
  $("ts-font-size").value = cfg.fontSize || 15;
  $("ts-font-size-val").textContent = `${cfg.fontSize || 15}px`;
  $("ts-radius").value = cfg.radius ?? 16;
  $("ts-radius-val").textContent = `${cfg.radius ?? 16}px`;
  $("ts-width").value = cfg.width || "balanced";
  $("ts-density").value = cfg.density || "comfortable";
}

export function toggleQuickLightDark() {
  const current = loadThemeStudioConfig();
  const isCurrentlyDark = (current.baseMode || current.theme) !== "light";
  const next = isCurrentlyDark ? { ...THEME_PRESETS.warm_paper } : { ...THEME_PRESETS.obsidian_ink };
  applyThemeStudioConfig(next);
  saveThemeStudioConfig(next);
  syncStudioInputs(next);
  return next;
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
