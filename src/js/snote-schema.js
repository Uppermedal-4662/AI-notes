/**
 * Shared `.snote` v1.0 schema helpers and pure-JS minimal ZIP reader
 * for standalone browser preview mode (when running outside Tauri 2).
 */

export const SUPPORTED_SCHEMA_MAJOR = "1";

/**
 * Formats a rich, platform-neutral display title for a lecture package.
 * @param {object} titleMeta
 * @returns {string}
 */
export function formatDisplayTitle(titleMeta) {
  if (!titleMeta) return "Untitled Lecture";
  if (titleMeta.display_title && titleMeta.display_title.trim().length > 0) {
    return titleMeta.display_title.trim();
  }
  const batch = titleMeta.batch_name ? `[${titleMeta.batch_name}] ` : "";
  const classNo = titleMeta.class_number ? `Class ${titleMeta.class_number} - ` : "";
  const subject = titleMeta.subject ? `${titleMeta.subject}: ` : "";
  const topic = titleMeta.topic || "Untitled";
  return `${batch}${classNo}${subject}${topic}`;
}

/**
 * Formats bytes into readable units.
 * @param {number} bytes
 * @returns {string}
 */
export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * Formats duration in seconds to H:MM:SS or MM:SS.
 * @param {number|null|undefined} seconds
 * @returns {string}
 */
export function formatDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return "—";
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  const pad = (v) => String(v).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

/**
 * Minimal zero-dependency ZIP parser for browser-only preview mode.
 * Supports stored (method 0) and deflate (method 8, via browser DecompressionStream).
 * Enforces basic zip-slip validation matching the Rust backend.
 *
 * @param {ArrayBuffer} buffer
 * @returns {Promise<{entries: Array<{name: string, method: number, compressed_bytes: number, uncompressed_bytes: number, getBytes: () => Promise<Uint8Array>}>}>}
 */
export async function parseZipBufferInBrowser(buffer) {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);

  // Locate End of Central Directory (EOCD) signature: 0x06054b50
  let eocdOffset = -1;
  const minOffset = Math.max(0, bytes.length - 65557);
  for (let i = bytes.length - 22; i >= minOffset; i -= 1) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error("File is not a valid ZIP / .snote archive (EOCD marker not found).");
  }

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  if (totalEntries === 0xffff || cdOffset === 0xffffffff) {
    throw new Error("ZIP64 archives are not supported in browser preview mode.");
  }
  const decoder = new TextDecoder("utf-8");

  let cursor = cdOffset;
  const entries = [];

  for (let idx = 0; idx < totalEntries; idx += 1) {
    if (cursor + 46 > bytes.length || view.getUint32(cursor, true) !== 0x02014b50) {
      throw new Error("Corrupted ZIP central directory.");
    }

    const method = view.getUint16(cursor + 10, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const uncompressedSize = view.getUint32(cursor + 24, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const localHeaderOffset = view.getUint32(cursor + 42, true);

    const name = decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + nameLen));
    cursor += 46 + nameLen + extraLen + commentLen;

    // Match Rust zip-slip safety checks
    if (!name || name.startsWith("/") || name.includes("\\") || name.split("/").includes("..")) {
      throw new Error(`Rejected unsafe archive path: ${name}`);
    }

    entries.push({
      name,
      method,
      compressed_bytes: compressedSize,
      uncompressed_bytes: uncompressedSize,
      async getBytes() {
        if (view.getUint32(localHeaderOffset, true) !== 0x04034b50) {
          throw new Error(`Corrupted local header for '${name}'.`);
        }
        const localNameLen = view.getUint16(localHeaderOffset + 26, true);
        const localExtraLen = view.getUint16(localHeaderOffset + 28, true);
        const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
        const slice = bytes.subarray(dataStart, dataStart + compressedSize);

        if (method === 0) {
          return slice.slice();
        }
        if (method === 8) {
          if (typeof DecompressionStream === "undefined") {
            throw new Error("Browser lacks DecompressionStream('deflate-raw'). Open in Tauri app or a modern Chromium/Firefox browser.");
          }
          const ds = new DecompressionStream("deflate-raw");
          const writer = ds.writable.getWriter();
          await writer.write(slice);
          await writer.close();
          const outBuf = await new Response(ds.readable).arrayBuffer();
          return new Uint8Array(outBuf);
        }
        throw new Error(`Unsupported ZIP compression method (${method}) for '${name}'.`);
      },
    });
  }

  return { entries };
}

/**
 * Inspects a `.snote` File object inside standalone browser mode, returning
 * the exact same preview contract produced by the Rust backend.
 *
 * @param {File} file
 */
export async function inspectSnoteFileInBrowser(file) {
  const buffer = await file.arrayBuffer();
  const { entries } = await parseZipBufferInBrowser(buffer);
  const byName = new Map(entries.map((e) => [e.name, e]));
  const decoder = new TextDecoder("utf-8");

  const readText = async (name) => {
    const entry = byName.get(name);
    if (!entry) return null;
    const raw = await entry.getBytes();
    return decoder.decode(raw);
  };

  const manifestRaw = await readText("manifest.json");
  if (!manifestRaw) {
    throw new Error("Invalid .snote package: required 'manifest.json' is missing.");
  }

  const manifest = JSON.parse(manifestRaw);
  const warnings = [];
  const missing = [];

  const checkNames = [
    "note.json",
    "dict_refs.json",
    "search_index.json",
    "subtitles.srt",
    "index.html",
    "fallback.pdf",
  ];
  for (const name of checkNames) {
    if (!byName.has(name)) missing.push(name);
  }

  const schemaSupported = String(manifest.schema_version || "").startsWith(`${SUPPORTED_SCHEMA_MAJOR}.`);
  if (!schemaSupported) {
    warnings.push(`Schema version '${manifest.schema_version}' differs from supported major line '1.x'.`);
  }
  if (!manifest.source_lock_verified) {
    warnings.push("source_lock_verified is false: claims are not marked teacher/web verified.");
  }

  const pageImages = entries
    .map((e) => e.name)
    .filter((n) => n.startsWith("pages/") && /\.(webp|png|jpe?g)$/i.test(n))
    .sort();

  if (Number(manifest.page_count) !== pageImages.length) {
    warnings.push(`Manifest lists ${manifest.page_count} page(s), but archive holds ${pageImages.length} image file(s) under pages/.`);
  }

  let noteBlockCount = 0;
  const noteRaw = await readText("note.json");
  if (noteRaw) {
    try {
      const note = JSON.parse(noteRaw);
      noteBlockCount += Array.isArray(note.sections) ? note.sections.length : 0;
      noteBlockCount += Array.isArray(note.page_explanations) ? note.page_explanations.length : 0;
    } catch (err) {
      warnings.push(`Could not parse note.json: ${err.message}`);
    }
  }

  let dictEntryCount = 0;
  const dictRaw = await readText("dict_refs.json");
  if (dictRaw) {
    try {
      const dict = JSON.parse(dictRaw);
      dictEntryCount = Array.isArray(dict.entries) ? dict.entries.length : 0;
    } catch (err) {
      warnings.push(`Could not parse dict_refs.json: ${err.message}`);
    }
  }

  let searchLineCount = 0;
  const uniqueTags = new Set();
  const searchRaw = await readText("search_index.json");
  if (searchRaw) {
    try {
      const idx = JSON.parse(searchRaw);
      if (Array.isArray(idx.lines)) {
        searchLineCount = idx.lines.length;
        for (const line of idx.lines) {
          if (Array.isArray(line.tags)) {
            for (const tag of line.tags) {
              uniqueTags.add(String(tag).toLowerCase());
            }
          }
        }
      }
    } catch (err) {
      warnings.push(`Could not parse search_index.json: ${err.message}`);
    }
  }

  const srtRaw = await readText("subtitles.srt");
  const subtitleCueCount = srtRaw ? srtRaw.split(/\r?\n/).filter((l) => l.includes("-->")).length : 0;

  const preview = {
    file_path: file.name,
    file_name: file.name,
    archive_size_bytes: file.size,
    manifest,
    validation: {
      is_valid: schemaSupported && byName.has("note.json"),
      schema_supported: schemaSupported,
      has_manifest: true,
      has_note_json: byName.has("note.json"),
      has_dict_refs: byName.has("dict_refs.json"),
      has_search_index: byName.has("search_index.json"),
      has_subtitles_srt: byName.has("subtitles.srt"),
      has_index_html: byName.has("index.html"),
      has_fallback_pdf: byName.has("fallback.pdf"),
      page_image_count: pageImages.length,
      missing_recommended: missing,
      warnings,
    },
    stats: {
      total_entries: entries.length,
      total_uncompressed_bytes: entries.reduce((sum, e) => sum + e.uncompressed_bytes, 0),
      subtitle_cue_count: subtitleCueCount,
      dict_entry_count: dictEntryCount,
      search_line_count: searchLineCount,
      unique_tag_count: uniqueTags.size,
      note_block_count: noteBlockCount,
    },
    page_images: pageImages,
    entries: entries.map((e) => ({
      name: e.name,
      uncompressed_bytes: e.uncompressed_bytes,
      compressed_bytes: e.compressed_bytes,
    })),
  };

  return { preview, byName };
}
