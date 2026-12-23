/**
 * Phase 4 Hinglish Speech-to-Text (STT) Adapter (BYO-Key, Zero Committed Secrets).
 *
 * Supported providers:
 * 1. Sarvam AI (`saaras:v4`) — POST https://api.sarvam.ai/speech-to-text
 *    Supports `codemix` (Hinglish), `translit` (Romanized Hinglish), `transcribe`, `translate`.
 * 2. Groq Whisper (`whisper-large-v3-turbo`) — POST https://api.groq.com/openai/v1/audio/transcriptions
 *    OpenAI-compatible `verbose_json` with segment timestamps.
 * 3. Custom OpenAI-compatible local/remote endpoint (e.g., local whisper.cpp server).
 */

const STT_KEY_STORAGE = "autonotes.stt_config.v1";

export const DEFAULT_STT_CONFIG = {
  provider: "sarvam",
  api_key: "",
  sarvam_mode: "translit",
  groq_model: "whisper-large-v3-turbo",
  custom_url: "http://127.0.0.1:8081/v1/audio/transcriptions",
  keyterms: "",
};

export function loadSttConfig() {
  try {
    const raw = localStorage.getItem(STT_KEY_STORAGE);
    return raw ? { ...DEFAULT_STT_CONFIG, ...JSON.parse(raw) } : { ...DEFAULT_STT_CONFIG };
  } catch {
    return { ...DEFAULT_STT_CONFIG };
  }
}

export function saveSttConfig(cfg) {
  localStorage.setItem(STT_KEY_STORAGE, JSON.stringify({ ...DEFAULT_STT_CONFIG, ...cfg }));
}

function base64ToBlob(b64, mime = "audio/wav") {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    bytes[i] = bin.charCodeAt(i);
  }
  return new Blob([bytes], { type: mime });
}

/**
 * Transcribes one 16 kHz WAV Blob (`<= 30s`) and returns normalized cue segments
 * relative to `chunkOffsetMs`.
 *
 * @param {Blob} wavBlob
 * @param {number} chunkOffsetMs
 * @param {object} config
 * @returns {Promise<Array<{start_ms: number, end_ms: number, text: string, language: string|null}>>}
 */
export async function transcribeWavChunk(wavBlob, chunkOffsetMs, config) {
  const cfg = { ...DEFAULT_STT_CONFIG, ...config };

  if (cfg.provider === "sarvam") {
    if (!cfg.api_key) throw new Error("Enter your Sarvam AI API key in the Subtitles tab first.");
    const form = new FormData();
    form.append("file", wavBlob, "chunk.wav");
    form.append("model", "saaras:v4");
    form.append("mode", cfg.sarvam_mode || "translit");
    form.append("timestamp_granularity", "segment");

    const resp = await fetch("https://api.sarvam.ai/speech-to-text", {
      method: "POST",
      headers: { "api-subscription-key": cfg.api_key },
      body: form,
    });
    if (!resp.ok) {
      throw new Error(`Sarvam STT error (${resp.status}): ${await resp.text()}`);
    }
    const data = await resp.json();
    const lang = data.language_code || "hi-en";

    if (Array.isArray(data.segments) && data.segments.length > 0) {
      return data.segments.map((seg) => ({
        start_ms: chunkOffsetMs + Math.round((Number(seg.start) || 0) * 1000),
        end_ms: chunkOffsetMs + Math.round((Number(seg.end) || 2) * 1000),
        text: String(seg.text || "").trim(),
        language: lang,
      })).filter((s) => s.text.length > 0);
    }

    const text = String(data.transcript || "").trim();
    return text
      ? [{ start_ms: chunkOffsetMs, end_ms: chunkOffsetMs + 14500, text, language: lang }]
      : [];
  }

  // Groq Whisper or Custom OpenAI-compatible endpoint
  const endpoint =
    cfg.provider === "groq"
      ? "https://api.groq.com/openai/v1/audio/transcriptions"
      : cfg.custom_url;

  if (cfg.provider === "groq" && !cfg.api_key) {
    throw new Error("Enter your Groq API key in the Subtitles tab first.");
  }

  const form = new FormData();
  form.append("file", wavBlob, "chunk.wav");
  form.append("model", cfg.groq_model || "whisper-large-v3-turbo");
  form.append("response_format", "verbose_json");
  form.append("timestamp_granularities[]", "segment");

  const headers = {};
  if (cfg.api_key) {
    headers.Authorization = `Bearer ${cfg.api_key}`;
  }

  const resp = await fetch(endpoint, { method: "POST", headers, body: form });
  if (!resp.ok) {
    throw new Error(`STT error (${resp.status}): ${await resp.text()}`);
  }
  const data = await resp.json();
  const lang = data.language || "hi-en";

  if (Array.isArray(data.segments) && data.segments.length > 0) {
    return data.segments.map((seg) => ({
      start_ms: chunkOffsetMs + Math.round((Number(seg.start) || 0) * 1000),
      end_ms: chunkOffsetMs + Math.round((Number(seg.end) || 2) * 1000),
      text: String(seg.text || "").trim(),
      language: lang,
    })).filter((s) => s.text.length > 0);
  }

  const text = String(data.text || "").trim();
  return text
    ? [{ start_ms: chunkOffsetMs, end_ms: chunkOffsetMs + 14500, text, language: lang }]
    : [];
}

/**
 * Merges transcribed text segments with local CPU diarization segments so each
 * cue gets `[Teacher]`, `[Student A]`, or `[Overlap: Teacher + Student A]`.
 */
export function attachDiarizationToCues(sttSegments, diarizedSegments) {
  return sttSegments.map((seg, idx) => {
    const mid = (seg.start_ms + seg.end_ms) / 2;
    let matched = diarizedSegments.find((d) => mid >= d.start_ms && mid <= d.end_ms);
    if (!matched && diarizedSegments.length > 0) {
      matched = diarizedSegments.reduce((best, cur) => {
        const bestDist = Math.abs((best.start_ms + best.end_ms) / 2 - mid);
        const curDist = Math.abs((cur.start_ms + cur.end_ms) / 2 - mid);
        return curDist < bestDist ? cur : best;
      }, diarizedSegments[0]);
    }

    return {
      index: idx + 1,
      start_ms: seg.start_ms,
      end_ms: Math.max(seg.end_ms, seg.start_ms + 300),
      page_id: 1,
      speaker: matched ? matched.speaker : "Teacher",
      is_overlap: Boolean(matched && matched.is_overlap),
      overlap_speakers: matched ? matched.overlap_speakers || [] : [],
      text: seg.text,
      language: seg.language || "hi-en",
    };
  });
}

export { base64ToBlob };
