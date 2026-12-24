/**
 * Phase 8 Interactive Local & Global Knowledge Graph Renderer (Obsidian / Graphify Style).
 *
 * Pure HTML5 Canvas force-directed layout (zero D3/CDN dependencies):
 * - Global Mode: All `.snote` files + Obsidian `.md` vault notes + `#tags` + subjects.
 * - Local Mode: Concept/page graph embedded inside the currently opened `.snote`.
 * - Interactive node dragging, search highlighting, zoom slider, and click inspection.
 */

import { buildGlobalKnowledgeGraph, readSnoteTextEntry } from "./bridge.js";

const $ = (id) => document.getElementById(id);

const KIND_COLORS = {
  snote: "#3b82f6",
  markdown: "#10b981",
  tag: "#f59e0b",
  subject: "#a855f7",
  page: "#38bdf8",
  concept: "#ec4899",
};

let graphMode = "global";
let activeSnotePreview = null;
let simNodes = [];
let simEdges = [];
let selectedNode = null;
let dragNode = null;
let zoomScale = 1.0;
let filterText = "";
let animId = null;

export function setActiveSnoteForGraph(preview) {
  activeSnotePreview = preview;
}

function layoutAndStart(graphData) {
  const canvas = $("graph-canvas");
  if (!canvas) return;
  const cx = canvas.width / 2;
  const cy = canvas.height / 2;

  const rawNodes = graphData.nodes || [];
  const rawEdges = graphData.edges || [];

  simNodes = rawNodes.map((n, idx) => {
    const angle = (idx / Math.max(1, rawNodes.length)) * Math.PI * 2;
    const radius = 90 + (idx % 3) * 45;
    return {
      ...n,
      x: cx + Math.cos(angle) * radius,
      y: cy + Math.sin(angle) * radius,
      vx: 0,
      vy: 0,
    };
  });

  const byId = new Map(simNodes.map((n) => [n.id, n]));
  simEdges = rawEdges
    .map((e) => ({
      source: byId.get(e.source || e.from),
      target: byId.get(e.target || e.to),
      relation: e.relation || "link",
    }))
    .filter((e) => e.source && e.target);

  $("graph-stat-nodes").textContent = String(simNodes.length);
  $("graph-stat-edges").textContent = String(simEdges.length);

  if (animId) cancelAnimationFrame(animId);
  let ticks = 0;

  const step = () => {
    if (ticks < 160 || dragNode) {
      applyForces(canvas.width, canvas.height);
      ticks += 1;
    }
    drawGraph(canvas);
    animId = requestAnimationFrame(step);
  };
  animId = requestAnimationFrame(step);
}

function applyForces(w, h) {
  const cx = w / 2;
  const cy = h / 2;

  // Repulsion between nodes
  for (let i = 0; i < simNodes.length; i += 1) {
    for (let j = i + 1; j < simNodes.length; j += 1) {
      const a = simNodes[i];
      const b = simNodes[j];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const distSq = dx * dx + dy * dy + 25;
      const force = 1400 / distSq;
      const dist = Math.sqrt(distSq);
      const fx = (dx / dist) * force;
      const fy = (dy / dist) * force;
      a.vx -= fx;
      a.vy -= fy;
      b.vx += fx;
      b.vy += fy;
    }
  }

  // Spring attraction along edges
  for (const e of simEdges) {
    const dx = e.target.x - e.source.x;
    const dy = e.target.y - e.source.y;
    const dist = Math.sqrt(dx * dx + dy * dy) || 1;
    const desired = 95;
    const k = (dist - desired) * 0.012;
    const fx = (dx / dist) * k;
    const fy = (dy / dist) * k;
    e.source.vx += fx;
    e.source.vy += fy;
    e.target.vx -= fx;
    e.target.vy -= fy;
  }

  // Center gravity + velocity damping
  for (const n of simNodes) {
    if (n === dragNode) continue;
    n.vx += (cx - n.x) * 0.0025;
    n.vy += (cy - n.y) * 0.0025;
    n.vx *= 0.84;
    n.vy *= 0.84;
    n.x = Math.max(24, Math.min(w - 24, n.x + n.vx));
    n.y = Math.max(24, Math.min(h - 24, n.y + n.vy));
  }
}

function drawGraph(canvas) {
  const ctx = canvas.getContext("2d");
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);

  ctx.save();
  ctx.translate(w / 2, h / 2);
  ctx.scale(zoomScale, zoomScale);
  ctx.translate(-w / 2, -h / 2);

  // Draw edges
  ctx.strokeStyle = "rgba(148, 163, 184, 0.34)";
  ctx.lineWidth = 1.3;
  for (const e of simEdges) {
    ctx.beginPath();
    ctx.moveTo(e.source.x, e.source.y);
    ctx.lineTo(e.target.x, e.target.y);
    ctx.stroke();
  }

  // Draw nodes
  const q = filterText.toLowerCase();
  for (const n of simNodes) {
    const r = Math.min(18, 6 + Math.sqrt(n.weight || 1) * 2.5);
    const matches = !q || n.label.toLowerCase().includes(q) || n.kind.toLowerCase().includes(q);
    ctx.globalAlpha = matches ? 1.0 : 0.2;

    ctx.beginPath();
    ctx.arc(n.x, n.y, r, 0, Math.PI * 2);
    ctx.fillStyle = KIND_COLORS[n.kind] || "#4c9aff";
    ctx.fill();

    if (selectedNode && selectedNode.id === n.id) {
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 2.5;
      ctx.stroke();
    }

    ctx.fillStyle = "#e6ebf3";
    ctx.font = "11px system-ui, sans-serif";
    ctx.fillText(n.label.slice(0, 28), n.x + r + 4, n.y + 4);
  }
  ctx.restore();
}

function screenToGraph(canvas, evt) {
  const rect = canvas.getBoundingClientRect();
  const sx = ((evt.clientX - rect.left) / rect.width) * canvas.width;
  const sy = ((evt.clientY - rect.top) / rect.height) * canvas.height;
  const cx = canvas.width / 2;
  const cy = canvas.height / 2;
  return {
    x: (sx - cx) / zoomScale + cx,
    y: (sy - cy) / zoomScale + cy,
  };
}

async function loadGraph(showBanner) {
  if (graphMode === "local") {
    if (!activeSnotePreview) {
      layoutAndStart({ nodes: [], edges: [] });
      showBanner("Open a .snote file first to view its Local Concept Graph.", "warn");
      return;
    }
    try {
      const raw = await readSnoteTextEntry(activeSnotePreview.file_path, "note.json");
      const note = JSON.parse(raw);
      const lg = note.local_graph || { nodes: [], edges: [] };
      layoutAndStart({
        nodes: (lg.nodes || []).map((n) => ({
          id: n.id,
          label: n.label || n.id,
          kind: n.kind || "concept",
          group: "Local",
          weight: 2,
        })),
        edges: (lg.edges || []).map((e) => ({
          source: e.source || e.from,
          target: e.target || e.to,
          relation: e.relation || "relates",
        })),
      });
      return;
    } catch (err) {
      showBanner(`Could not read local graph: ${err.message || err}`, "err");
      return;
    }
  }

  const globalGraph = await buildGlobalKnowledgeGraph();
  layoutAndStart(globalGraph);
}

export async function initGraphViewUi(showBanner) {
  const canvas = $("graph-canvas");
  if (!canvas) return;

  $("graph-mode-global")?.addEventListener("click", async () => {
    graphMode = "global";
    $("graph-mode-global").classList.add("is-active");
    $("graph-mode-local").classList.remove("is-active");
    await loadGraph(showBanner);
  });

  $("graph-mode-local")?.addEventListener("click", async () => {
    graphMode = "local";
    $("graph-mode-local").classList.add("is-active");
    $("graph-mode-global").classList.remove("is-active");
    await loadGraph(showBanner);
  });

  $("graph-refresh-btn")?.addEventListener("click", () => loadGraph(showBanner));

  $("graph-export-png-btn")?.addEventListener("click", () => {
    const url = canvas.toDataURL("image/png");
    const a = document.createElement("a");
    a.href = url;
    a.download = `autonotes-knowledge-graph-${graphMode}.png`;
    a.click();
    showBanner("Exported Knowledge Graph snapshot as PNG.", "ok");
  });

  $("graph-export-json-btn")?.addEventListener("click", () => {
    const payload = {
      scope: graphMode,
      nodes: simNodes.map(({ id, label, kind, group, weight }) => ({ id, label, kind, group, weight })),
      edges: simEdges.map((e) => ({ source: e.source.id, target: e.target.id, relation: e.relation })),
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `autonotes-knowledge-graph-${graphMode}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showBanner("Exported Knowledge Graph JSON.", "ok");
  });
  $("graph-filter-input")?.addEventListener("input", (e) => {
    filterText = e.target.value.trim();
  });
  $("graph-zoom")?.addEventListener("input", (e) => {
    zoomScale = Number(e.target.value) || 1.0;
  });

  canvas.addEventListener("pointerdown", (e) => {
    const pt = screenToGraph(canvas, e);
    const hit = simNodes.find((n) => Math.hypot(n.x - pt.x, n.y - pt.y) <= 18);
    selectedNode = hit || null;
    dragNode = hit || null;
    if (hit) {
      canvas.setPointerCapture(e.pointerId);
      $("graph-selected-info").textContent = `Selected: [${hit.kind.toUpperCase()}] ${hit.label} (connections weight: ${hit.weight})`;
    }
  });

  canvas.addEventListener("pointermove", (e) => {
    if (!dragNode) return;
    const pt = screenToGraph(canvas, e);
    dragNode.x = pt.x;
    dragNode.y = pt.y;
  });

  const endDrag = () => { dragNode = null; };
  canvas.addEventListener("pointerup", endDrag);
  canvas.addEventListener("pointercancel", endDrag);

  await loadGraph(showBanner);
}
