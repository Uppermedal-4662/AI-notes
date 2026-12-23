/**
 * Phase 6 Manim-Style Procedural Diagram Renderer.
 *
 * Renders lightweight JSON drawing specs (`svg_spec` or `canvas_2d_spec`) stored
 * directly inside `note.json` when a board photo crop is unnecessary — keeping
 * `.snote` archives tiny while giving crisp, vector-sharp physics/math visuals
 * with optional step-by-step animated playback.
 *
 * Supported element types in `spec.elements`:
 * - `axes`:    { type: "axes", xRange, yRange, xLabel, yLabel }
 * - `line`:    { type: "line", x1, y1, x2, y2, color, dashed, width }
 * - `arrow`:   { type: "arrow", x1, y1, x2, y2, color, label, width }
 * - `circle`:  { type: "circle", cx, cy, r, color, fill }
 * - `rect`:    { type: "rect", x, y, w, h, color, fill, label }
 * - `arc`:     { type: "arc", cx, cy, r, startDeg, endDeg, color, label }
 * - `plot`:    { type: "plot", points: [[x,y], ...], color, width }
 * - `text`:    { type: "text", x, y, text, color, size }
 * Coordinates use normalized `0..100` stage units (scaled cleanly to any viewport).
 */

function esc(s) {
  return String(s || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function renderElementSvg(el, idx) {
  const color = esc(el.color || "var(--accent)");
  const width = Number(el.width) || 2;
  const dash = el.dashed ? 'stroke-dasharray="4 3"' : "";
  const stepAttr = `data-step="${idx}"`;

  switch (el.type) {
    case "axes": {
      const xL = esc(el.xLabel || "x");
      const yL = esc(el.yLabel || "y");
      return `<g class="diag-step" ${stepAttr}>
        <line x1="12" y1="84" x2="92" y2="84" stroke="var(--muted)" stroke-width="1.4" marker-end="url(#diag-arrow)" />
        <line x1="16" y1="88" x2="16" y2="10" stroke="var(--muted)" stroke-width="1.4" marker-end="url(#diag-arrow)" />
        <text x="93" y="88" fill="var(--muted)" font-size="4.2">${xL}</text>
        <text x="10" y="10" fill="var(--muted)" font-size="4.2">${yL}</text>
      </g>`;
    }
    case "line":
      return `<g class="diag-step" ${stepAttr}>
        <line x1="${el.x1}" y1="${el.y1}" x2="${el.x2}" y2="${el.y2}" stroke="${color}" stroke-width="${width * 0.7}" ${dash} stroke-linecap="round" />
      </g>`;
    case "arrow": {
      const mx = (Number(el.x1) + Number(el.x2)) / 2;
      const my = (Number(el.y1) + Number(el.y2)) / 2 - 3;
      const lbl = el.label ? `<text x="${mx}" y="${my}" fill="${color}" font-size="4.2" text-anchor="middle">${esc(el.label)}</text>` : "";
      return `<g class="diag-step" ${stepAttr}>
        <line x1="${el.x1}" y1="${el.y1}" x2="${el.x2}" y2="${el.y2}" stroke="${color}" stroke-width="${width * 0.8}" marker-end="url(#diag-arrow)" stroke-linecap="round" />
        ${lbl}
      </g>`;
    }
    case "circle":
      return `<g class="diag-step" ${stepAttr}>
        <circle cx="${el.cx}" cy="${el.cy}" r="${el.r}" stroke="${color}" stroke-width="${width * 0.7}" fill="${esc(el.fill || "none")}" />
      </g>`;
    case "rect": {
      const lbl = el.label
        ? `<text x="${Number(el.x) + Number(el.w) / 2}" y="${Number(el.y) + Number(el.h) / 2 + 1.5}" fill="var(--text)" font-size="4" text-anchor="middle">${esc(el.label)}</text>`
        : "";
      return `<g class="diag-step" ${stepAttr}>
        <rect x="${el.x}" y="${el.y}" width="${el.w}" height="${el.h}" rx="2" stroke="${color}" stroke-width="${width * 0.7}" fill="${esc(el.fill || "rgba(76,154,255,0.12)")}" />
        ${lbl}
      </g>`;
    }
    case "plot": {
      const pts = (el.points || []).map((p) => `${p[0]},${p[1]}`).join(" ");
      return `<g class="diag-step" ${stepAttr}>
        <polyline points="${pts}" fill="none" stroke="${color}" stroke-width="${width * 0.8}" stroke-linejoin="round" stroke-linecap="round" />
      </g>`;
    }
    case "text":
      return `<g class="diag-step" ${stepAttr}>
        <text x="${el.x}" y="${el.y}" fill="${color}" font-size="${Number(el.size) || 4.4}">${esc(el.text)}</text>
      </g>`;
    default:
      return "";
  }
}

/**
 * Creates a self-contained procedural diagram card with step-by-step Manim-style
 * Play / Replay animation button.
 * @param {object} diagram
 * @returns {HTMLElement}
 */
export function createDiagramCard(diagram) {
  const card = document.createElement("figure");
  card.className = "diagram-card";

  const elements = Array.isArray(diagram?.spec?.elements) ? diagram.spec.elements : [];
  const title = diagram.title || diagram.diagram_id || "Procedural Diagram";

  const svgBody = elements.map((el, idx) => renderElementSvg(el, idx)).join("\n");
  card.innerHTML = `
    <div class="diagram-head">
      <strong>${esc(title)}</strong>
      <div class="diagram-actions">
        <span class="badge badge-outline">${esc(diagram.renderer || "svg_spec")}</span>
        <button class="ghost-btn small diag-play-btn" type="button">Animate</button>
      </div>
    </div>
    <svg class="diagram-svg" viewBox="0 0 100 100" preserveAspectRatio="xMidYMid meet" role="img" aria-label="${esc(title)}">
      <defs>
        <marker id="diag-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
          <path d="M 0 1 L 10 5 L 0 9 z" fill="currentColor"></path>
        </marker>
      </defs>
      ${svgBody}
    </svg>
  `;

  const playBtn = card.querySelector(".diag-play-btn");
  playBtn.addEventListener("click", () => {
    const steps = [...card.querySelectorAll(".diag-step")];
    steps.forEach((s) => s.classList.add("is-hidden"));
    steps.forEach((s, idx) => {
      setTimeout(() => {
        s.classList.remove("is-hidden");
        s.classList.add("is-reveal");
      }, idx * 280);
    });
  });

  return card;
}
