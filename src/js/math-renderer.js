/**
 * Phase 6 Offline Math Renderer.
 *
 * 1. If a local offline KaTeX bundle (`window.katex`, e.g., v0.19.1) is loaded
 *    from `src/vendor/katex/`, delegates directly to `katex.renderToString`.
 * 2. Otherwise falls back seamlessly to a fast, zero-dependency offline LaTeX
 *    formatter supporting fractions, roots, vectors, Greek symbols, operators,
 *    and superscripts/subscripts — zero CDN calls, F-Droid clean.
 */

const GREEK_AND_SYMBOLS = {
  "\\alpha": "α", "\\beta": "β", "\\gamma": "γ", "\\delta": "δ",
  "\\epsilon": "ε", "\\varepsilon": "ε", "\\zeta": "ζ", "\\eta": "η",
  "\\theta": "θ", "\\vartheta": "ϑ", "\\iota": "ι", "\\kappa": "κ",
  "\\lambda": "λ", "\\mu": "μ", "\\nu": "ν", "\\xi": "ξ",
  "\\pi": "π", "\\rho": "ρ", "\\sigma": "σ", "\\tau": "τ",
  "\\upsilon": "υ", "\\phi": "φ", "\\varphi": "φ", "\\chi": "χ",
  "\\psi": "ψ", "\\omega": "ω",
  "\\Gamma": "Γ", "\\Delta": "Δ", "\\Theta": "Θ", "\\Lambda": "Λ",
  "\\Xi": "Ξ", "\\Pi": "Π", "\\Sigma": "Σ", "\\Phi": "Φ",
  "\\Psi": "Ψ", "\\Omega": "Ω",
  "\\cdot": "·", "\\times": "×", "\\div": "÷", "\\pm": "±", "\\mp": "∓",
  "\\leq": "≤", "\\le": "≤", "\\geq": "≥", "\\ge": "≥", "\\neq": "≠",
  "\\approx": "≈", "\\equiv": "≡", "\\propto": "∝", "\\infty": "∞",
  "\\partial": "∂", "\\nabla": "∇", "\\int": "∫", "\\oint": "∮",
  "\\sum": "∑", "\\prod": "∏", "\\rightarrow": "→", "\\to": "→",
  "\\leftarrow": "←", "\\Rightarrow": "⇒", "\\Leftrightarrow": "⇔",
  "\\forall": "∀", "\\exists": "∃", "\\in": "∈", "\\notin": "∉",
  "\\subset": "⊂", "\\subseteq": "⊆", "\\cup": "∪", "\\cap": "∩",
  "\\angle": "∠", "\\perp": "⊥", "\\parallel": "∥", "\\degree": "°",
  "\\circ": "∘", "\\therefore": "∴", "\\because": "∵",
  "\\sin": "sin", "\\cos": "cos", "\\tan": "tan", "\\cot": "cot",
  "\\sec": "sec", "\\csc": "csc", "\\log": "log", "\\ln": "ln",
  "\\lim": "lim", "\\max": "max", "\\min": "min",
};

function esc(s) {
  return String(s)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function readBraced(str, startIdx) {
  if (str[startIdx] !== "{") return null;
  let depth = 0;
  for (let i = startIdx; i < str.length; i += 1) {
    if (str[i] === "{") depth += 1;
    else if (str[i] === "}") {
      depth -= 1;
      if (depth === 0) {
        return { content: str.slice(startIdx + 1, i), nextIdx: i + 1 };
      }
    }
  }
  return null;
}

function fallbackLatexToHtml(tex) {
  let out = String(tex || "").trim();
  out = out.replace(/\\left|\\right/g, "");

  // Handle \frac{a}{b}
  let guard = 0;
  while (out.includes("\\frac{") && guard < 24) {
    guard += 1;
    const pos = out.indexOf("\\frac{");
    const num = readBraced(out, pos + 5);
    if (!num) break;
    const den = readBraced(out, num.nextIdx);
    if (!den) break;
    const rep = `<span class="math-frac"><span class="math-num">${fallbackLatexToHtml(num.content)}</span><span class="math-den">${fallbackLatexToHtml(den.content)}</span></span>`;
    out = out.slice(0, pos) + rep + out.slice(den.nextIdx);
  }

  // Handle \sqrt{x}
  guard = 0;
  while (out.includes("\\sqrt{") && guard < 24) {
    guard += 1;
    const pos = out.indexOf("\\sqrt{");
    const inner = readBraced(out, pos + 5);
    if (!inner) break;
    const rep = `<span class="math-sqrt">√<span class="math-rad">${fallbackLatexToHtml(inner.content)}</span></span>`;
    out = out.slice(0, pos) + rep + out.slice(inner.nextIdx);
  }

  // Handle \vec{x}, \hat{x}, \bar{x}, \text{...}
  out = out.replace(/\\vec\{([^}]+)\}/g, '<span class="math-vec">$1</span>');
  out = out.replace(/\\hat\{([^}]+)\}/g, '<span class="math-hat">$1</span>');
  out = out.replace(/\\bar\{([^}]+)\}/g, '<span class="math-bar">$1</span>');
  out = out.replace(/\\text\{([^}]+)\}/g, '<span class="math-text">$1</span>');

  // Replace Greek & standard TeX operators (longest commands first)
  const keys = Object.keys(GREEK_AND_SYMBOLS).sort((a, b) => b.length - a.length);
  for (const k of keys) {
    out = out.split(k).join(GREEK_AND_SYMBOLS[k]);
  }

  // Superscripts & subscripts: ^{...}, _{...}, ^x, _x
  out = out.replace(/\^\{([^}]+)\}/g, "<sup>$1</sup>");
  out = out.replace(/_\{([^}]+)\}/g, "<sub>$1</sub>");
  out = out.replace(/\^([A-Za-z0-9+-])/g, "<sup>$1</sup>");
  out = out.replace(/_([A-Za-z0-9+-])/g, "<sub>$1</sub>");

  // Clean stray braces
  out = out.replace(/[{}]/g, "");
  return out;
}

/**
 * Renders one LaTeX expression to HTML (inline or display block).
 * @param {string} latex
 * @param {boolean} displayMode
 * @returns {string}
 */
export function renderLatex(latex, displayMode = false) {
  const clean = String(latex || "").trim();
  if (!clean) return "";

  if (typeof window !== "undefined" && window.katex && typeof window.katex.renderToString === "function") {
    try {
      return window.katex.renderToString(clean, {
        displayMode,
        throwOnError: false,
        strict: "ignore",
      });
    } catch {
      // Fall through to offline renderer
    }
  }

  const html = fallbackLatexToHtml(esc(clean));
  return displayMode
    ? `<div class="math-block" role="math">${html}</div>`
    : `<span class="math-inline" role="math">${html}</span>`;
}

/**
 * Formats prose text containing inline `$...$` or display `$$...$$` math segments.
 * Escapes all non-math text safely before inserting rendered math HTML.
 * @param {string} text
 * @returns {string}
 */
export function renderTextWithMath(text) {
  const raw = String(text || "");
  if (!raw.includes("$")) return esc(raw);

  let result = "";
  let i = 0;
  while (i < raw.length) {
    if (raw[i] === "$" && raw[i + 1] === "$") {
      const end = raw.indexOf("$$", i + 2);
      if (end !== -1) {
        result += renderLatex(raw.slice(i + 2, end), true);
        i = end + 2;
        continue;
      }
    }
    if (raw[i] === "$") {
      const end = raw.indexOf("$", i + 1);
      if (end !== -1 && end > i + 1) {
        result += renderLatex(raw.slice(i + 1, end), false);
        i = end + 1;
        continue;
      }
    }
    const nextDollar = raw.indexOf("$", i + 1);
    if (nextDollar === -1) {
      result += esc(raw.slice(i));
      break;
    }
    result += esc(raw.slice(i, nextDollar));
    i = nextDollar;
  }
  return result;
}
