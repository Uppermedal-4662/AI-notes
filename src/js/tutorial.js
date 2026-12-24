/**
 * In-App Interactive Demo & Guided Tutorial (with Skip on every step + Replay in Settings).
 */

import { registerInMemorySnoteEntries } from "./bridge.js";

const TUTORIAL_DONE_KEY = "autonotes.tutorial_done.v1";

const STEPS = [
  {
    title: "Welcome to AutoNotes v1.1",
    view: "library",
    body: "AutoNotes is your offline-first lecture capture, AI note builder, Obsidian Markdown studio, and hybrid search engine for Windows and Android. Follow this quick guide or tap Skip anytime.",
    tip: "Tap 'Load Built-in Demo Note' below to try the interactive Reader, math, diagrams, and Search right now!",
  },
  {
    title: "1. Library & Instant Opening",
    view: "library",
    body: "Tap 'Open .snote File' or drop any .snote package here. On Android and Windows, imported notes are saved in your local Library—just tap anywhere on a note card to open it straight into the Reader.",
    tip: "No file handy? Use the Built-in Demo Note button on this page.",
  },
  {
    title: "2. Live Capture & Floating Controls",
    view: "capture",
    body: "Record any browser lecture (screen + playback audio) with independent Pause Video, Pause Audio, and Mark Page Flip controls. On Android, enable the Floating Bubble; on Windows, the always-on-top Floating HUD opens automatically so you never leave your lecture.",
    tip: "Tip: On Android, tap 'Enable Floating Bubble' once before starting your first lecture.",
  },
  {
    title: "3. Smart Page-Flip Detector (White & Black Boards)",
    view: "detector",
    body: "Drag the blue ROI box over your teacher's slide number. AutoNotes works on light whiteboards, dark blackboards, and webinar screens—and ignores localized teacher movement or physical handwriting so it doesn't trigger accidental flips.",
    tip: "Accidental quick flips are filtered by debounce, and swap-backs (5 -> 6 -> 5) merge automatically.",
  },
  {
    title: "4. Subtitles & Recorded Video Auto-Sync",
    view: "subtitles",
    body: "Run local CPU speaker diarization ([Teacher], [Student A], [Overlap]) plus Hinglish STT (Sarvam AI / Groq Whisper) and export standalone .srt/.vtt files. Tap 'Yes — Auto-Sync Recorded Video' to sync subtitles cleanly with recorded classes.",
    tip: "Use -0.5s / +0.5s nudge buttons anytime to fine-tune sync.",
  },
  {
    title: "5. Multi-Provider AI Router & Note Builder",
    view: "builder",
    body: "Add one or multiple named API Key Profiles (OpenRouter, Gemini, Groq, DeepSeek, Qwen, Kimi, GLM, SiliconFlow, or Custom local URL). Reuse the same key or assign different keys, endpoints, and models per Task, Subject, or Batch!",
    tip: "Use the live Route Tester at the bottom of the AI Router card to preview which model runs for any Batch + Subject + Task.",
  },
  {
    title: "6. Interactive Reader, Search (Ctrl+K), Obsidian & Graph",
    view: "reader",
    body: "Read Smart or Personal .snote files with offline LaTeX math, animated procedural diagrams, click-to-define Study Dictionary terms, and numbered bounding-box slide overlays. Search across 100s of notes offline with Ctrl+K, write [[wikilink]] notes in Obsidian Studio, and explore your Knowledge Graph.",
    tip: "In Search, tap 'Mark Best Match' to train local re-ranking without touching offline .snote files.",
  },
  {
    title: "7. Theme Studio & Developer Mode",
    view: "settings",
    body: "Switch between 6 low-glare presets (Obsidian Ink, Warm Paper, Matcha Studio, AMOLED Pitch, Nord Slate, High Contrast) or customize every color and font anytime. Technical diagnostics & Raw Inspector stay hidden unless you turn on Developer Mode in Settings.",
    tip: "You can replay this tutorial anytime from Settings -> Replay Interactive Tutorial.",
  },
];

const $ = (id) => document.getElementById(id);

let stepIndex = 0;

function makeDemoBoardPngDataUrl() {
  const canvas = document.createElement("canvas");
  canvas.width = 640;
  canvas.height = 360;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#121a26";
  ctx.fillRect(0, 0, 640, 360);
  ctx.strokeStyle = "#334155";
  ctx.lineWidth = 3;
  ctx.strokeRect(14, 14, 612, 332);

  ctx.strokeStyle = "#60a5fa";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(40, 185);
  ctx.lineTo(600, 185);
  ctx.stroke();

  ctx.setLineDash([6, 6]);
  ctx.strokeStyle = "#94a3b8";
  ctx.beginPath();
  ctx.moveTo(320, 45);
  ctx.lineTo(320, 325);
  ctx.stroke();
  ctx.setLineDash([]);

  ctx.strokeStyle = "#f59e0b";
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(150, 70);
  ctx.lineTo(320, 185);
  ctx.lineTo(430, 310);
  ctx.stroke();

  ctx.fillStyle = "#e2e8f0";
  ctx.font = "bold 20px system-ui, sans-serif";
  ctx.fillText("Snell's Law:  n1 sin(θ1) = n2 sin(θ2)", 42, 48);
  ctx.fillStyle = "#93c5fd";
  ctx.font = "15px system-ui, sans-serif";
  ctx.fillText("Medium 1 (Air, n1 = 1.0)", 48, 165);
  ctx.fillText("Medium 2 (Glass, n2 = 1.5)", 48, 215);
  ctx.fillStyle = "#94a3b8";
  ctx.font = "bold 16px monospace";
  ctx.fillText("01 / 01", 545, 336);

  return canvas.toDataURL("image/png");
}

function dataUrlToBytes(dataUrl) {
  const b64 = dataUrl.split(",")[1] || "";
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

export async function loadBuiltInDemoNote(onOpenDemo, showBanner) {
  const enc = new TextEncoder();
  const imgBytes = dataUrlToBytes(makeDemoBoardPngDataUrl());

  const manifest = {
    schema_version: "1.0",
    note_id: "autonotes-builtin-demo-optics",
    mode: "smart",
    learning_policy: "offline_app_only",
    title: {
      batch_name: "Demo Batch",
      class_number: 1,
      subject: "Physics",
      topic: "Snell's Law & Refraction (Interactive Demo)",
      teacher_name: "AutoNotes Interactive Guide",
      class_date: new Date().toISOString().slice(0, 10),
      platform: "Built-in Demo",
      duration_seconds: 1800,
      display_title: "[Demo Batch] Class 1 - Physics: Snell's Law & Refraction (Interactive Demo)",
    },
    page_count: 1,
    page_groups: [],
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    source_lock_verified: true,
    checkpoint_count: 1,
  };

  const notePayload = {
    mode: "smart",
    source_lock: { allowed_sources: ["teacher_subtitles", "board_image", "web_verified"] },
    sections: [
      {
        id: "demo_s1",
        kind: "theory",
        heading: "Snell's Law at a Planar Interface",
        page_ids: [1],
        lines: [
          {
            line_id: "dl1",
            text: "When a light ray travels from medium 1 into medium 2, the product of refractive index and sine of the angle measured from the normal stays constant.",
            latex: "n_1 \\sin\\theta_1 = n_2 \\sin\\theta_2",
            source_refs: ["teacher_p01"],
            tags: ["snell_law", "refraction", "normal", "optics"],
            box_links: ["demo_b1"],
            term_refs: ["refractive_index"],
          },
        ],
      },
      {
        id: "demo_s2",
        kind: "exam_point",
        heading: "High-Weightage Exam Trap",
        page_ids: [1],
        lines: [
          {
            line_id: "dl2",
            text: "Always measure angles $\\theta_1$ and $\\theta_2$ from the normal line, NEVER from the boundary surface. Frequency $f$ stays unchanged across media while speed $v = \\frac{c}{n}$ changes.",
            latex: null,
            source_refs: ["teacher_p01"],
            tags: ["exam_trap", "normal", "frequency", "snell_law"],
            box_links: ["demo_b1"],
            term_refs: ["refractive_index"],
          },
        ],
      },
      {
        id: "demo_s3",
        kind: "teacher_trick",
        heading: "Quick Memory Check (Rarer vs Denser)",
        page_ids: [1],
        lines: [
          {
            line_id: "dl3",
            text: "Rarer to Denser bends TOWARD the normal ($n_2 > n_1 \\Rightarrow \\theta_2 < \\theta_1$). Denser to Rarer bends AWAY from the normal (watch for Total Internal Reflection!).",
            latex: "\\sin\\theta_c = \\frac{n_2}{n_1}",
            source_refs: ["teacher_p01"],
            tags: ["teacher_trick", "total_internal_reflection", "critical_angle"],
            box_links: [],
            term_refs: ["critical_angle"],
          },
        ],
      },
    ],
    page_explanations: [],
    boxes: [
      {
        box_id: "demo_b1",
        box_number: 1,
        page: 1,
        x: 0.2,
        y: 0.16,
        w: 0.56,
        h: 0.72,
        label: "Incident & Refracted Ray across Normal",
      },
    ],
    procedural_diagrams: [
      {
        diagram_id: "demo_diag_1",
        renderer: "svg_spec",
        title: "Animated Ray Refraction (Click Animate)",
        spec: {
          elements: [
            { type: "line", x1: 8, y1: 52, x2: 92, y2: 52, color: "#60a5fa", width: 2 },
            { type: "line", x1: 50, y1: 10, x2: 50, y2: 92, color: "#94a3b8", dashed: true, width: 1.5 },
            { type: "arrow", x1: 22, y1: 16, x2: 50, y2: 52, color: "#f59e0b", label: "θ1", width: 2.2 },
            { type: "arrow", x1: 50, y1: 52, x2: 66, y2: 88, color: "#38c172", label: "θ2", width: 2.2 },
            { type: "text", x: 10, y: 46, text: "n1 = 1.0 (Air)", color: "#93c5fd", size: 4 },
            { type: "text", x: 10, y: 60, text: "n2 = 1.5 (Glass)", color: "#86efac", size: 4 },
          ],
        },
      },
    ],
    local_graph: {
      nodes: [
        { id: "n_snell", label: "Snell's Law", kind: "concept" },
        { id: "n_ref", label: "Refractive Index", kind: "concept" },
        { id: "n_tir", label: "Critical Angle / TIR", kind: "concept" },
        { id: "n_p1", label: "Board Page 1", kind: "page" },
      ],
      edges: [
        { from: "n_p1", to: "n_snell", relation: "explains" },
        { from: "n_snell", to: "n_ref", relation: "uses" },
        { from: "n_snell", to: "n_tir", relation: "leads_to" },
      ],
    },
    next_class_notes: [
      "Click 'Box 1' above to preview dynamic bounding-box overlays on the board slide.",
      "Click 'Refractive Index' or 'Critical Angle' to test offline Study Dictionary popovers.",
      "Press Ctrl+K (or open Search) and search 'snells' or 'frequency' to test Hybrid Search!",
    ],
  };

  const dictRefs = {
    schema_version: "1.0",
    entries: [
      {
        term_id: "refractive_index",
        term: "Refractive Index",
        base_definition: "Dimensionless ratio of the speed of light in vacuum $c$ to its phase speed $v$ in a medium.",
        short_summary: "$n = \\frac{c}{v}$",
        context_note: "Higher $n$ means light slows down and bends closer to the normal.",
      },
      {
        term_id: "critical_angle",
        term: "Critical Angle",
        base_definition: "Minimum angle of incidence in the denser medium for which the refracted ray grazes the interface ($\\theta_2 = 90^\\circ$).",
        short_summary: "$\\sin\\theta_c = \\frac{n_{\\text{rarer}}}{n_{\\text{denser}}}$",
        context_note: "Beyond $\\theta_c$, Total Internal Reflection occurs.",
      },
    ],
  };

  const searchIndex = {
    schema_version: "1.0",
    note_id: manifest.note_id,
    embedding_model: null,
    lines: [
      {
        line_id: "dl1",
        page: 1,
        section_kind: "theory",
        text: "Snell's Law: n1 sin(theta1) = n2 sin(theta2) across refractive boundary.",
        tags: ["snell_law", "refraction", "normal", "optics"],
        keywords: ["snell", "sine", "refraction", "boundary"],
        source_ref: "teacher_p01",
        base_weight: 1.1,
      },
      {
        line_id: "dl2",
        page: 1,
        section_kind: "exam_point",
        text: "Always measure angles from the normal; frequency stays unchanged while speed v = c/n changes.",
        tags: ["exam_trap", "normal", "frequency", "snell_law"],
        keywords: ["normal", "frequency", "speed", "angle"],
        source_ref: "teacher_p01",
        base_weight: 1.25,
      },
      {
        line_id: "dl3",
        page: 1,
        section_kind: "teacher_trick",
        text: "Rarer to Denser bends toward normal; Denser to Rarer beyond critical angle gives Total Internal Reflection.",
        tags: ["teacher_trick", "total_internal_reflection", "critical_angle"],
        keywords: ["rarer", "denser", "critical", "reflection"],
        source_ref: "teacher_p01",
        base_weight: 1.2,
      },
    ],
  };

  const srt = "1\n00:00:01,000 --> 00:00:06,000\n[p01] [Teacher] Snell's Law relates refractive indices and angles measured from the normal.\n";
  const indexHtml = "<!DOCTYPE html><html><body><h1>AutoNotes Built-in Demo</h1></body></html>";

  const makeEntry = (name, bytes) => ({
    name,
    compressed_bytes: bytes.length,
    uncompressed_bytes: bytes.length,
    async getBytes() {
      return bytes;
    },
  });

  const byName = new Map([
    ["manifest.json", makeEntry("manifest.json", enc.encode(JSON.stringify(manifest, null, 2)))],
    ["note.json", makeEntry("note.json", enc.encode(JSON.stringify(notePayload, null, 2)))],
    ["dict_refs.json", makeEntry("dict_refs.json", enc.encode(JSON.stringify(dictRefs, null, 2)))],
    ["search_index.json", makeEntry("search_index.json", enc.encode(JSON.stringify(searchIndex, null, 2)))],
    ["subtitles.srt", makeEntry("subtitles.srt", enc.encode(srt))],
    ["index.html", makeEntry("index.html", enc.encode(indexHtml))],
    ["fallback.pdf", makeEntry("fallback.pdf", enc.encode("%PDF-1.4\n%%EOF\n"))],
    ["pages/p01.png", makeEntry("pages/p01.png", imgBytes)],
  ]);

  registerInMemorySnoteEntries(byName);

  const preview = {
    file_path: "builtin_demo_optics.snote",
    file_name: "builtin_demo_optics.snote",
    archive_size_bytes: [...byName.values()].reduce((s, e) => s + e.uncompressed_bytes, 0),
    manifest,
    validation: {
      is_valid: true,
      schema_supported: true,
      has_manifest: true,
      has_note_json: true,
      has_dict_refs: true,
      has_search_index: true,
      has_subtitles_srt: true,
      has_index_html: true,
      has_fallback_pdf: true,
      page_image_count: 1,
      missing_recommended: [],
      warnings: [],
    },
    stats: {
      total_entries: byName.size,
      total_uncompressed_bytes: [...byName.values()].reduce((s, e) => s + e.uncompressed_bytes, 0),
      subtitle_cue_count: 1,
      dict_entry_count: 2,
      search_line_count: 3,
      unique_tag_count: 8,
      note_block_count: 3,
    },
    page_images: ["pages/p01.png"],
    entries: [...byName.values()].map((e) => ({
      name: e.name,
      uncompressed_bytes: e.uncompressed_bytes,
      compressed_bytes: e.compressed_bytes,
    })),
  };

  await onOpenDemo(preview);
  showBanner("Loaded Built-in Interactive Demo Note! Try clicking Box 1, Refractive Index, or Animate.", "ok");
}

function renderStep(switchView) {
  const step = STEPS[stepIndex];
  if (!step) return;
  if (step.view) switchView(step.view);

  $("tut-step-badge").textContent = `Step ${stepIndex + 1} of ${STEPS.length}`;
  $("tut-title").textContent = step.title;
  $("tut-body").textContent = step.body;
  $("tut-tip").textContent = step.tip || "";
  $("tut-back-btn").disabled = stepIndex === 0;
  $("tut-next-btn").textContent = stepIndex === STEPS.length - 1 ? "Finish" : "Next";
}

export function openTutorial(switchView) {
  const modal = $("tutorial-modal");
  if (!modal) return;
  stepIndex = 0;
  modal.hidden = false;
  renderStep(switchView);
}

export function closeTutorial(markDone = true) {
  const modal = $("tutorial-modal");
  if (modal) modal.hidden = true;
  if (markDone) {
    localStorage.setItem(TUTORIAL_DONE_KEY, "1");
  }
}

export function initTutorialUi(switchView, onOpenDemo, showBanner) {
  const modal = $("tutorial-modal");
  if (!modal) return;

  $("tut-skip-btn")?.addEventListener("click", () => {
    closeTutorial(true);
    showBanner("Tutorial skipped. You can replay it anytime from Settings.", "ok");
  });

  $("tut-back-btn")?.addEventListener("click", () => {
    if (stepIndex > 0) {
      stepIndex -= 1;
      renderStep(switchView);
    }
  });

  $("tut-next-btn")?.addEventListener("click", () => {
    if (stepIndex < STEPS.length - 1) {
      stepIndex += 1;
      renderStep(switchView);
    } else {
      closeTutorial(true);
      switchView("library");
      showBanner("You're all set! Open a .snote, load the Demo Note, or start capturing.", "ok");
    }
  });

  $("tut-demo-btn")?.addEventListener("click", async () => {
    closeTutorial(true);
    await loadBuiltInDemoNote(onOpenDemo, showBanner);
  });

  $("load-demo-btn")?.addEventListener("click", async () => {
    await loadBuiltInDemoNote(onOpenDemo, showBanner);
  });

  $("replay-tutorial-btn")?.addEventListener("click", () => {
    openTutorial(switchView);
  });

  if (!localStorage.getItem(TUTORIAL_DONE_KEY)) {
    openTutorial(switchView);
  }
}
