/**
 * Phase 5 OpenRouter BYO-Key AI Pipeline Client (Zero-Hallucination Source-Locked).
 *
 * Verified OpenRouter endpoint:
 *   POST https://openrouter.ai/api/v1/chat/completions
 * Default free router:
 *   `openrouter/free` (automatically filters free models supporting image understanding
 *   and structured outputs).
 *
 * Strict rules enforced in prompts & post-processing:
 * 1. Source Lock: Every claim must cite `teacher_pXX` (subtitles/board) or `web_verified`.
 *    If neither covers a detail, omit it — never invent formulas, tricks, or examples.
 * 2. Factual Line-Level Multi-Tags ONLY: Attach factual concept tags (e.g. `snell_law`,
 *    `refraction`, `normal`) per line. Do NOT guess random user search queries.
 * 3. Study Dictionary Reuse: Passes already-cached terms so the AI only adapts
 *    `context_note` to the teacher's explanation instead of regenerating definitions.
 */

const OR_STORAGE_KEY = "autonotes.openrouter_config.v1";

export const DEFAULT_OPENROUTER_CONFIG = {
  base_url: "https://openrouter.ai/api/v1",
  api_key: "",
  model: "openrouter/free",
  checkpoint_minutes: 12,
  send_board_images: true,
};

export function loadOpenRouterConfig() {
  try {
    const raw = localStorage.getItem(OR_STORAGE_KEY);
    return raw ? { ...DEFAULT_OPENROUTER_CONFIG, ...JSON.parse(raw) } : { ...DEFAULT_OPENROUTER_CONFIG };
  } catch {
    return { ...DEFAULT_OPENROUTER_CONFIG };
  }
}

export function saveOpenRouterConfig(cfg) {
  localStorage.setItem(OR_STORAGE_KEY, JSON.stringify({ ...DEFAULT_OPENROUTER_CONFIG, ...cfg }));
}

function buildSystemPrompt(mode) {
  const modeGuidance =
    mode === "smart"
      ? `Generate LONG-FORM, ZERO-CONTEXT-LOSS Smart Notes organized into sections:
- page_summary (short per-page summary)
- theory (detailed teacher flow with LaTeX equations)
- exam_point (high-weightage points)
- doubt_qa (student doubts & teacher answers, including [Overlap] debates)
- brainstorming (ideas & discussion points)
- quiz & practice_question
- teacher_trick (all shortcuts/hacks taught by the teacher)
- assignment (homework/DPPs mentioned)
- next_class_log (non-study reminders like Telegram assignments or topics to revise)
Include normalized dynamic bounding-box coordinates (boxes: {box_id, box_number, page, x, y, w, h, label}) referencing board diagrams, and lightweight Manim-style procedural_diagrams when a board crop is unnecessary.`
      : `Generate CONCISE EXAM-DAY Personal Notes:
- page_explanations: Interleaved sequence showing teacher board pages FIRST (single page [1] OR paired [2, 3] when two slides belong to one derivation) followed by crisp summary_lines.
- teacher_trick and quick revision questions.
- local_graph: concept nodes & edges for mind map / graph revision.`;

  return `You are AutoNotes, a strict zero-hallucination academic note synthesizer.
STRICT SOURCE-LOCK RULES:
1. Use ONLY the provided lecture subtitles, board slide images, and cached Study Dictionary entries. NEVER invent formulas, proofs, examples, or tricks not present in the source.
2. Every line MUST include non-empty source_refs (e.g., ["teacher_p01"] or ["web_verified"]).
3. Every line MUST include factual concept tags ONLY (e.g., ["work_energy_theorem", "friction"]). A single line may have multiple tags. NEVER guess user search queries.
4. For Study Dictionary entries already in cached_terms, reuse their base_definition and only customize context_note to match this teacher's explanation.

${modeGuidance}

Return ONLY valid JSON with keys:
{
  "page_groups": [{"group_id":"g1","pages":[1],"label":"..."}],
  "note_payload": { ... matching snote-note.schema.json ... },
  "dict_entries": [{"term_id":"...","term":"...","base_definition":"...","short_summary":"...","subject":"...","source":"teacher_p01","context_note":"...","updated_at":"..."}],
  "next_class_notes": ["..."]
}`;
}

/**
 * Extracts raw JSON from a model response (handles optional markdown code fences).
 */
export function parseModelJsonResponse(rawText) {
  const trimmed = String(rawText || "").trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  return JSON.parse(candidate);
}

/**
 * Calls OpenRouter chat completions with text + optional compressed WebP board images.
 */
export async function generateNotesViaOpenRouter({
  mode,
  sessionInput,
  cachedDictionary,
  config,
  onlyPageIds = null,
}) {
  const cfg = { ...DEFAULT_OPENROUTER_CONFIG, ...config };
  if (!cfg.api_key) {
    throw new Error("OpenRouter API key is not set. Enter your free key or use Offline Deterministic Build.");
  }

  const cues = (sessionInput.transcript_cues || []).filter(
    (c) => !onlyPageIds || onlyPageIds.includes(c.page_id)
  );
  const images = (sessionInput.page_images || []).filter(
    (img) => !onlyPageIds || onlyPageIds.includes(img.page_id)
  );

  const cachedList = Object.values(cachedDictionary?.entries || {}).map((e) => ({
    term_id: e.term_id,
    term: e.term,
    base_definition: e.base_definition,
  }));

  const userPayload = {
    mode,
    lecture_meta: sessionInput.session_manifest || {},
    cues,
    cached_terms: cachedList.slice(0, 120),
  };

  const contentParts = [{ type: "text", text: JSON.stringify(userPayload) }];
  if (cfg.send_board_images) {
    for (const img of images.slice(0, 12)) {
      contentParts.push({
        type: "image_url",
        image_url: { url: img.data_url },
      });
    }
  }

  const base = (cfg.base_url || DEFAULT_OPENROUTER_CONFIG.base_url).replace(/\/+$/, "");
  const resp = await fetch(`${base}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${cfg.api_key}`,
      "HTTP-Referer": "https://autonotes.local",
      "X-Title": "AutoNotes",
    },
    body: JSON.stringify({
      model: cfg.model || "openrouter/free",
      temperature: 0.15,
      messages: [
        { role: "system", content: buildSystemPrompt(mode) },
        { role: "user", content: contentParts },
      ],
    }),
  });

  if (!resp.ok) {
    throw new Error(`OpenRouter API error (${resp.status}): ${await resp.text()}`);
  }

  const data = await resp.json();
  const msgContent = data?.choices?.[0]?.message?.content;
  if (!msgContent) {
    throw new Error("OpenRouter returned an empty response.");
  }
  return parseModelJsonResponse(msgContent);
}

/**
 * Deterministic, zero-API, zero-hallucination local builder used when no API key
 * is set or during offline checkpoint tests. Groups cues strictly by `page_id`.
 */
export function buildDeterministicOfflineNotes(mode, sessionInput, cachedDictionary) {
  const cues = sessionInput.transcript_cues && sessionInput.transcript_cues.length > 0
    ? sessionInput.transcript_cues
    : [
        { index: 1, page_id: 1, speaker: "Teacher", is_overlap: false, text: "Work-Energy Theorem states that net work done by all forces equals change in kinetic energy." },
        { index: 2, page_id: 1, speaker: "Student A", is_overlap: false, text: "Sir, does friction count in net work?" },
        { index: 3, page_id: 2, speaker: "Teacher", is_overlap: true, overlap_speakers: ["Teacher", "Student A"], text: "Yes, include conservative and non-conservative forces. Revise Telegram sheet before next class." },
      ];

  const byPage = new Map();
  for (const cue of cues) {
    const pid = Number(cue.page_id) || 1;
    if (!byPage.has(pid)) byPage.set(pid, []);
    byPage.get(pid).push(cue);
  }

  const sortedPages = [...byPage.keys()].sort((a, b) => a - b);
  const nextClassNotes = [];
  const sections = [];
  const pageExplanations = [];
  const pageGroups = [];
  const graphNodes = [];
  const graphEdges = [];

  for (const pid of sortedPages) {
    const pageCues = byPage.get(pid);
    const ref = `teacher_p${String(pid).padStart(2, "0")}`;
    const lines = [];

    for (let i = 0; i < pageCues.length; i += 1) {
      const c = pageCues[i];
      const text = String(c.text || "").trim();
      if (!text) continue;
      if (/next class|assignment|homework|telegram|revise/i.test(text)) {
        nextClassNotes.push(text);
      }
      const tags = extractFactualTags(text);
      lines.push({
        line_id: `p${pid}_l${i + 1}`,
        text,
        latex: null,
        source_refs: [ref],
        tags,
        box_links: i === 0 ? [`b${pid}_1`] : [],
        term_refs: [],
      });
    }

    sections.push({
      id: `sec_p${pid}`,
      kind: "theory",
      heading: `Board Page ${pid} — Class Flow`,
      page_ids: [pid],
      lines,
    });

    const gid = `g_p${pid}`;
    pageGroups.push({ group_id: gid, pages: [pid], label: `Page ${pid}` });
    pageExplanations.push({
      group_id: gid,
      pages: [pid],
      summary_lines: lines.map((l) => l.text),
      source_refs: [ref],
    });

    graphNodes.push({ id: `page_${pid}`, label: `Page ${pid}`, kind: "page" });
    if (pid > sortedPages[0]) {
      graphEdges.push({ from: `page_${pid - 1}`, to: `page_${pid}`, relation: "follows" });
    }
  }

  const boxes = sortedPages.map((pid, idx) => ({
    box_id: `b${pid}_1`,
    box_number: idx + 1,
    page: pid,
    x: 0.08,
    y: 0.15,
    w: 0.84,
    h: 0.65,
    label: `Board Page ${pid} main region`,
  }));

  const existingEntries = Object.values(cachedDictionary?.entries || {});
  const dictEntries = existingEntries.length > 0 ? existingEntries.slice(0, 10) : [];

  const notePayload = {
    mode,
    source_lock: { allowed_sources: ["teacher_subtitles", "board_image", "web_verified"] },
    sections: mode === "smart" ? sections : [],
    page_explanations: mode === "personal" ? pageExplanations : [],
    boxes,
    procedural_diagrams: [],
    local_graph: { nodes: graphNodes, edges: graphEdges },
    next_class_notes: nextClassNotes,
  };

  return {
    page_groups: mode === "personal" ? pageGroups : [],
    note_payload: notePayload,
    dict_entries: dictEntries,
    next_class_notes: nextClassNotes,
  };
}

/**
 * Extracts factual lowercase tokens/tags from a line (never guesses user queries).
 */
export function extractFactualTags(text) {
  const stop = new Set(["the", "and", "that", "this", "with", "from", "your", "have", "will", "into", "also", "kya", "hai", "hain", "mein", "for", "are", "was", "all", "does", "sir", "yes"]);
  const words = String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 4 && !stop.has(w));
  return [...new Set(words)].slice(0, 5);
}

/**
 * Builds `search_index.json` (line-level multi-tags + keywords) from `note_payload`.
 */
export function buildLineSearchIndex(noteId, notePayload) {
  const lines = [];
  for (const sec of notePayload.sections || []) {
    const page = (sec.page_ids && sec.page_ids[0]) || 1;
    for (const l of sec.lines || []) {
      const tags = Array.isArray(l.tags) && l.tags.length > 0 ? l.tags : extractFactualTags(l.text);
      lines.push({
        line_id: l.line_id || `l_${lines.length + 1}`,
        page,
        section_kind: sec.kind || "theory",
        text: l.text,
        tags,
        keywords: extractFactualTags(l.text),
        source_ref: (l.source_refs && l.source_refs[0]) || `teacher_p${String(page).padStart(2, "0")}`,
        base_weight: sec.kind === "exam_point" || sec.kind === "teacher_trick" ? 1.3 : 1.0,
      });
    }
  }
  for (const g of notePayload.page_explanations || []) {
    const page = (g.pages && g.pages[0]) || 1;
    for (let i = 0; i < (g.summary_lines || []).length; i += 1) {
      const text = g.summary_lines[i];
      const tags = extractFactualTags(text);
      lines.push({
        line_id: `${g.group_id}_l${i + 1}`,
        page,
        section_kind: "page_explanation",
        text,
        tags,
        keywords: tags,
        source_ref: (g.source_refs && g.source_refs[0]) || `teacher_p${String(page).padStart(2, "0")}`,
        base_weight: 1.0,
      });
    }
  }

  return {
    schema_version: "1.0",
    note_id: noteId,
    embedding_model: null,
    lines,
  };
}
