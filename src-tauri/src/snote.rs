//! Safe, pure-Rust `.snote` ZIP package reader and validator.
//!
//! A `.snote` file is a standard ZIP archive containing:
//! - `manifest.json`      (required: schema version, rich title metadata, mode, learning policy)
//! - `note.json`          (Smart long-form theory or Personal short interleaved revision notes)
//! - `dict_refs.json`     (study dictionary entries and class-adapted definitions)
//! - `search_index.json`  (factual line-level multi-tags, keyword chunks, vector metadata)
//! - `subtitles.srt`      (timestamped multi-speaker + `[Overlap]` transcript with page IDs)
//! - `index.html`         (standalone readable fallback if unzipped in a browser)
//! - `fallback.pdf`       (short static PDF backup for emergency viewing)
//! - `pages/`             (compressed final board slide photos, e.g., `p01.webp`)
//!
//! Security limits guard against zip-slip paths and oversized decompression payloads.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeSet;
use std::fs::File;
use std::io::{Read, Seek};
use std::path::{Component, Path};
use zip::ZipArchive;

/// Supported `.snote` container schema major version.
pub const SUPPORTED_SCHEMA_VERSION: &str = "1.0";

/// Maximum allowed archive entry count to prevent resource exhaustion.
const MAX_ARCHIVE_ENTRIES: usize = 2000;

/// Maximum uncompressed size for UTF-8 JSON/SRT/HTML entries (20 MiB).
const MAX_TEXT_ENTRY_BYTES: u64 = 20 * 1024 * 1024;

/// Maximum uncompressed size for a single board image entry (15 MiB).
const MAX_IMAGE_ENTRY_BYTES: u64 = 15 * 1024 * 1024;

/// Dual-mode classification for a `.snote` lecture package.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum SnoteMode {
    /// Long-form structured theory and revision notes with zero context loss.
    Smart,
    /// Condensed revision notes with interleaved board pages (single or paired),
    /// mind maps, teacher tricks, and exam-day quick revision questions.
    Personal,
}

/// Controls whether search/re-ranking feedback edits the `.snote` itself.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum LearningPolicy {
    /// Offline `.snote` files stay immutable; learned weights live only in global app storage.
    OfflineAppOnly,
    /// Future cloud-synced notes may persist learned boosts inside the note package as well.
    CloudSyncMutable,
}

/// Rich, universal lecture title metadata (platform-independent across coaching sources).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SnoteTitleMeta {
    pub batch_name: String,
    pub class_number: Option<u32>,
    pub subject: String,
    pub topic: String,
    pub teacher_name: String,
    pub class_date: String,
    pub platform: Option<String>,
    pub duration_seconds: Option<u64>,
    pub display_title: String,
}

/// Optional grouping for Personal Notes when two or more board pages are explained together.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PageGroup {
    pub group_id: String,
    pub pages: Vec<u32>,
    pub label: String,
}

/// Core `manifest.json` structure inside every `.snote` archive.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SnoteManifest {
    pub schema_version: String,
    pub note_id: String,
    pub mode: SnoteMode,
    pub title: SnoteTitleMeta,
    pub learning_policy: LearningPolicy,
    pub page_count: u32,
    #[serde(default)]
    pub page_groups: Vec<PageGroup>,
    pub created_at: String,
    pub updated_at: String,
    #[serde(default)]
    pub source_lock_verified: bool,
    #[serde(default)]
    pub checkpoint_count: u32,
}

/// Per-file presence and size summary inside the `.snote` archive.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ArchiveEntryInfo {
    pub name: String,
    pub uncompressed_bytes: u64,
    pub compressed_bytes: u64,
}

/// Health and schema-readiness report for an inspected `.snote` file.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SnoteValidationReport {
    pub is_valid: bool,
    pub schema_supported: bool,
    pub has_manifest: bool,
    pub has_note_json: bool,
    pub has_dict_refs: bool,
    pub has_search_index: bool,
    pub has_subtitles_srt: bool,
    pub has_index_html: bool,
    pub has_fallback_pdf: bool,
    pub page_image_count: usize,
    pub missing_recommended: Vec<String>,
    pub warnings: Vec<String>,
}

/// High-level package metrics derived directly from the archive contents.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SnoteStats {
    pub total_entries: usize,
    pub total_uncompressed_bytes: u64,
    pub subtitle_cue_count: usize,
    pub dict_entry_count: usize,
    pub search_line_count: usize,
    pub unique_tag_count: usize,
    pub note_block_count: usize,
}

/// Complete Phase 1 inspection payload returned to the WebView.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SnotePackagePreview {
    pub file_path: String,
    pub file_name: String,
    pub archive_size_bytes: u64,
    pub manifest: SnoteManifest,
    pub validation: SnoteValidationReport,
    pub stats: SnoteStats,
    pub page_images: Vec<String>,
    pub entries: Vec<ArchiveEntryInfo>,
}

/// Rejects absolute paths, parent traversal (`..`), and null bytes inside ZIP entry names.
pub fn validate_archive_path(entry_name: &str) -> Result<(), String> {
    if entry_name.is_empty() || entry_name.contains('\0') {
        return Err("Archive entry name is empty or contains null byte.".to_string());
    }
    if entry_name.starts_with('/') || entry_name.starts_with('\\') {
        return Err(format!("Rejected absolute archive path: {entry_name}"));
    }
    if entry_name.contains('\\') {
        return Err(format!("Rejected backslash path separator in entry: {entry_name}"));
    }

    let path = Path::new(entry_name);
    for component in path.components() {
        match component {
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(format!("Rejected unsafe archive path: {entry_name}"));
            }
            Component::Normal(_) | Component::CurDir => {}
        }
    }
    Ok(())
}

/// Reads an archive entry into a UTF-8 String while enforcing a strict byte cap.
fn read_entry_string<R: Read + Seek>(
    archive: &mut ZipArchive<R>,
    entry_name: &str,
    max_bytes: u64,
) -> Result<String, String> {
    validate_archive_path(entry_name)?;
    let entry = archive
        .by_name(entry_name)
        .map_err(|err| format!("Failed to locate '{entry_name}' in archive: {err}"))?;

    if entry.size() > max_bytes {
        return Err(format!(
            "Entry '{entry_name}' exceeds max allowed size ({} > {} bytes).",
            entry.size(),
            max_bytes
        ));
    }

    // Use `take` to protect against dishonest ZIP central-directory sizes.
    let mut limited = entry.take(max_bytes + 1);
    let mut contents = String::new();
    limited
        .read_to_string(&mut contents)
        .map_err(|err| format!("Failed to read UTF-8 entry '{entry_name}': {err}"))?;

    if contents.len() as u64 > max_bytes {
        return Err(format!(
            "Decompressed entry '{entry_name}' exceeded safety cap ({max_bytes} bytes)."
        ));
    }
    Ok(contents)
}

/// Reads an archive entry into raw bytes while enforcing a strict byte cap.
fn read_entry_bytes<R: Read + Seek>(
    archive: &mut ZipArchive<R>,
    entry_name: &str,
    max_bytes: u64,
) -> Result<Vec<u8>, String> {
    validate_archive_path(entry_name)?;
    let entry = archive
        .by_name(entry_name)
        .map_err(|err| format!("Failed to locate '{entry_name}' in archive: {err}"))?;

    if entry.size() > max_bytes {
        return Err(format!(
            "Entry '{entry_name}' exceeds max allowed size ({} > {} bytes).",
            entry.size(),
            max_bytes
        ));
    }

    let mut limited = entry.take(max_bytes + 1);
    let mut bytes = Vec::with_capacity(usize::min(max_bytes as usize, 64 * 1024));
    limited
        .read_to_end(&mut bytes)
        .map_err(|err| format!("Failed to read binary entry '{entry_name}': {err}"))?;

    if bytes.len() as u64 > max_bytes {
        return Err(format!(
            "Decompressed binary entry '{entry_name}' exceeded safety cap ({max_bytes} bytes)."
        ));
    }
    Ok(bytes)
}

/// Counts SRT cues by detecting timestamp range lines containing `-->`.
pub fn count_srt_cues(srt_text: &str) -> usize {
    srt_text.lines().filter(|line| line.contains("-->")).count()
}

/// Returns true if an archive entry is a supported board slide image under `pages/`.
fn is_board_page_image(name: &str) -> bool {
    if !name.starts_with("pages/") || name.ends_with('/') {
        return false;
    }
    let lower = name.to_ascii_lowercase();
    lower.ends_with(".webp")
        || lower.ends_with(".png")
        || lower.ends_with(".jpg")
        || lower.ends_with(".jpeg")
}

/// Parses and validates a `.snote` ZIP archive from any `Read + Seek` stream.
pub fn inspect_archive<R: Read + Seek>(
    reader: R,
    file_path: String,
    file_name: String,
    archive_size_bytes: u64,
) -> Result<SnotePackagePreview, String> {
    let mut archive = ZipArchive::new(reader)
        .map_err(|err| format!("Not a valid .snote (ZIP) archive: {err}"))?;

    let entry_count = archive.len();
    if entry_count > MAX_ARCHIVE_ENTRIES {
        return Err(format!(
            "Archive contains {entry_count} entries, exceeding safety limit ({MAX_ARCHIVE_ENTRIES})."
        ));
    }

    let mut entries = Vec::with_capacity(entry_count);
    let mut page_images = Vec::new();
    let mut total_uncompressed_bytes: u64 = 0;

    let mut has_manifest = false;
    let mut has_note_json = false;
    let mut has_dict_refs = false;
    let mut has_search_index = false;
    let mut has_subtitles_srt = false;
    let mut has_index_html = false;
    let mut has_fallback_pdf = false;

    for i in 0..entry_count {
        let entry = archive
            .by_index(i)
            .map_err(|err| format!("Failed reading archive index {i}: {err}"))?;
        let name = entry.name().to_string();
        validate_archive_path(&name)?;

        let uncompressed = entry.size();
        let compressed = entry.compressed_size();
        total_uncompressed_bytes = total_uncompressed_bytes.saturating_add(uncompressed);

        match name.as_str() {
            "manifest.json" => has_manifest = true,
            "note.json" => has_note_json = true,
            "dict_refs.json" => has_dict_refs = true,
            "search_index.json" => has_search_index = true,
            "subtitles.srt" => has_subtitles_srt = true,
            "index.html" => has_index_html = true,
            "fallback.pdf" => has_fallback_pdf = true,
            _ => {
                if is_board_page_image(&name) {
                    page_images.push(name.clone());
                }
            }
        }

        entries.push(ArchiveEntryInfo {
            name,
            uncompressed_bytes: uncompressed,
            compressed_bytes: compressed,
        });
    }

    page_images.sort();

    if !has_manifest {
        return Err("Invalid .snote package: required 'manifest.json' is missing.".to_string());
    }

    let manifest_raw = read_entry_string(&mut archive, "manifest.json", MAX_TEXT_ENTRY_BYTES)?;
    let manifest: SnoteManifest = serde_json::from_str(&manifest_raw)
        .map_err(|err| format!("Invalid JSON in 'manifest.json': {err}"))?;

    let mut warnings = Vec::new();
    let mut missing_recommended = Vec::new();

    for (present, name) in [
        (has_note_json, "note.json"),
        (has_dict_refs, "dict_refs.json"),
        (has_search_index, "search_index.json"),
        (has_subtitles_srt, "subtitles.srt"),
        (has_index_html, "index.html"),
        (has_fallback_pdf, "fallback.pdf"),
    ] {
        if !present {
            missing_recommended.push(name.to_string());
        }
    }

    let schema_supported = manifest.schema_version == SUPPORTED_SCHEMA_VERSION
        || manifest.schema_version.starts_with("1.");
    if !schema_supported {
        warnings.push(format!(
            "Schema version '{}' differs from supported major line '{SUPPORTED_SCHEMA_VERSION}'.",
            manifest.schema_version
        ));
    }

    if !manifest.source_lock_verified {
        warnings.push(
            "source_lock_verified is false: claims in this archive have not been marked teacher/web verified."
                .to_string(),
        );
    }

    if manifest.page_count as usize != page_images.len() {
        warnings.push(format!(
            "Manifest lists {} page(s), but archive holds {} image file(s) under pages/.",
            manifest.page_count,
            page_images.len()
        ));
    }

    let mut note_block_count = 0usize;
    if has_note_json {
        match read_entry_string(&mut archive, "note.json", MAX_TEXT_ENTRY_BYTES)
            .and_then(|s| serde_json::from_str::<Value>(&s).map_err(|e| format!("{e}")))
        {
            Ok(val) => {
                if let Some(sections) = val.get("sections").and_then(Value::as_array) {
                    note_block_count += sections.len();
                }
                if let Some(groups) = val.get("page_explanations").and_then(Value::as_array) {
                    note_block_count += groups.len();
                }
            }
            Err(err) => warnings.push(format!("Could not parse note.json: {err}")),
        }
    }

    let mut dict_entry_count = 0usize;
    if has_dict_refs {
        match read_entry_string(&mut archive, "dict_refs.json", MAX_TEXT_ENTRY_BYTES)
            .and_then(|s| serde_json::from_str::<Value>(&s).map_err(|e| format!("{e}")))
        {
            Ok(val) => {
                if let Some(terms) = val.get("entries").and_then(Value::as_array) {
                    dict_entry_count = terms.len();
                }
            }
            Err(err) => warnings.push(format!("Could not parse dict_refs.json: {err}")),
        }
    }

    let mut search_line_count = 0usize;
    let mut unique_tags: BTreeSet<String> = BTreeSet::new();
    if has_search_index {
        match read_entry_string(&mut archive, "search_index.json", MAX_TEXT_ENTRY_BYTES)
            .and_then(|s| serde_json::from_str::<Value>(&s).map_err(|e| format!("{e}")))
        {
            Ok(val) => {
                if let Some(lines) = val.get("lines").and_then(Value::as_array) {
                    search_line_count = lines.len();
                    for line in lines {
                        if let Some(tags) = line.get("tags").and_then(Value::as_array) {
                            for tag in tags {
                                if let Some(tag_str) = tag.as_str() {
                                    unique_tags.insert(tag_str.to_ascii_lowercase());
                                }
                            }
                        }
                    }
                }
            }
            Err(err) => warnings.push(format!("Could not parse search_index.json: {err}")),
        }
    }

    let mut subtitle_cue_count = 0usize;
    if has_subtitles_srt {
        match read_entry_string(&mut archive, "subtitles.srt", MAX_TEXT_ENTRY_BYTES) {
            Ok(srt) => subtitle_cue_count = count_srt_cues(&srt),
            Err(err) => warnings.push(format!("Could not read subtitles.srt: {err}")),
        }
    }

    let validation = SnoteValidationReport {
        is_valid: has_manifest && schema_supported && has_note_json,
        schema_supported,
        has_manifest,
        has_note_json,
        has_dict_refs,
        has_search_index,
        has_subtitles_srt,
        has_index_html,
        has_fallback_pdf,
        page_image_count: page_images.len(),
        missing_recommended,
        warnings,
    };

    let stats = SnoteStats {
        total_entries: entry_count,
        total_uncompressed_bytes,
        subtitle_cue_count,
        dict_entry_count,
        search_line_count,
        unique_tag_count: unique_tags.len(),
        note_block_count,
    };

    Ok(SnotePackagePreview {
        file_path,
        file_name,
        archive_size_bytes,
        manifest,
        validation,
        stats,
        page_images,
        entries,
    })
}

/// Opens a `.snote` file from disk and returns its validated inspection preview.
pub fn inspect_snote_file(path: &Path) -> Result<SnotePackagePreview, String> {
    let metadata = std::fs::metadata(path)
        .map_err(|err| format!("Cannot access '{}': {err}", path.display()))?;
    if !metadata.is_file() {
        return Err(format!("Path is not a file: '{}'", path.display()));
    }

    let file = File::open(path)
        .map_err(|err| format!("Cannot open '{}': {err}", path.display()))?;
    let file_name = path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "lecture.snote".to_string());

    inspect_archive(
        file,
        path.to_string_lossy().to_string(),
        file_name,
        metadata.len(),
    )
}

/// Reads a single UTF-8 entry (`note.json`, `dict_refs.json`, `search_index.json`, `subtitles.srt`, `index.html`).
pub fn read_text_entry_from_file(path: &Path, entry_name: &str) -> Result<String, String> {
    let file = File::open(path)
        .map_err(|err| format!("Cannot open '{}': {err}", path.display()))?;
    let mut archive = ZipArchive::new(file)
        .map_err(|err| format!("Not a valid .snote (ZIP) archive: {err}"))?;
    read_entry_string(&mut archive, entry_name, MAX_TEXT_ENTRY_BYTES)
}

/// Reads a board image entry from `pages/` inside a `.snote` archive.
pub fn read_image_entry_from_file(
    path: &Path,
    entry_name: &str,
) -> Result<(String, Vec<u8>), String> {
    if !is_board_page_image(entry_name) {
        return Err(format!(
            "Entry '{entry_name}' is not a permitted pages/ image."
        ));
    }
    let file = File::open(path)
        .map_err(|err| format!("Cannot open '{}': {err}", path.display()))?;
    let mut archive = ZipArchive::new(file)
        .map_err(|err| format!("Not a valid .snote (ZIP) archive: {err}"))?;

    let bytes = read_entry_bytes(&mut archive, entry_name, MAX_IMAGE_ENTRY_BYTES)?;
    let lower = entry_name.to_ascii_lowercase();
    let mime = if lower.ends_with(".webp") {
        "image/webp"
    } else if lower.ends_with(".png") {
        "image/png"
    } else {
        "image/jpeg"
    };
    Ok((mime.to_string(), bytes))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Cursor, Write};
    use zip::write::SimpleFileOptions;
    use zip::ZipWriter;

    fn build_test_zip(entries: &[(&str, &[u8])]) -> Cursor<Vec<u8>> {
        let mut buf = Vec::new();
        {
            let mut writer = ZipWriter::new(Cursor::new(&mut buf));
            let opts =
                SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
            for (name, data) in entries {
                writer.start_file(*name, opts).unwrap();
                writer.write_all(data).unwrap();
            }
            writer.finish().unwrap();
        }
        Cursor::new(buf)
    }

    #[test]
    fn rejects_zip_slip_paths() {
        assert!(validate_archive_path("../evil.json").is_err());
        assert!(validate_archive_path("/etc/passwd").is_err());
        assert!(validate_archive_path("pages\\p01.webp").is_err());
        assert!(validate_archive_path("").is_err());
        assert!(validate_archive_path("pages/p01.webp").is_ok());
    }

    #[test]
    fn counts_srt_cues_with_overlaps() {
        let srt = "1\n00:00:01,000 --> 00:00:05,000\n[p01] [Teacher] Today we study Snell's Law.\n\n2\n00:00:05,100 --> 00:00:07,800\n[p01] [Overlap: Teacher + Student A] Wait, is n relative?\n";
        assert_eq!(count_srt_cues(srt), 2);
    }

    #[test]
    fn inspects_valid_personal_snote_archive() {
        let manifest = r#"{
            "schema_version": "1.0",
            "note_id": "test-001",
            "mode": "personal",
            "title": {
                "batch_name": "Demo Batch",
                "class_number": 4,
                "subject": "Physics",
                "topic": "Work-Energy Theorem",
                "teacher_name": "Instructor A",
                "class_date": "2026-12-22",
                "platform": "Generic Browser",
                "duration_seconds": 3600,
                "display_title": "[Demo Batch] Class 4 - Physics: Work-Energy Theorem"
            },
            "learning_policy": "offline_app_only",
            "page_count": 2,
            "page_groups": [{"group_id": "g1", "pages": [1, 2], "label": "Derivation"}],
            "created_at": "2026-12-22T12:00:00Z",
            "updated_at": "2026-12-22T13:00:00Z",
            "source_lock_verified": true,
            "checkpoint_count": 4
        }"#;
        let note_json = r#"{"page_explanations": [{"group_id": "g1", "text": "Summary"}]}"#;
        let search_json =
            r#"{"lines": [{"id": "l1", "text": "Snell check", "tags": ["snell", "refraction"]}]}"#;
        let dict_json = r#"{"entries": [{"term": "Work", "definition": "F dot d"}]}"#;
        let srt = "1\n00:00:00,000 --> 00:00:04,000\n[p01] [Teacher] Start.\n";

        let cursor = build_test_zip(&[
            ("manifest.json", manifest.as_bytes()),
            ("note.json", note_json.as_bytes()),
            ("search_index.json", search_json.as_bytes()),
            ("dict_refs.json", dict_json.as_bytes()),
            ("subtitles.srt", srt.as_bytes()),
            ("index.html", b"<html><body>Fallback</body></html>"),
            ("fallback.pdf", b"%PDF-1.4\n"),
            ("pages/p01.webp", b"RIFF"),
            ("pages/p02.webp", b"RIFF"),
        ]);

        let size = cursor.get_ref().len() as u64;
        let preview =
            inspect_archive(cursor, "demo.snote".into(), "demo.snote".into(), size).unwrap();

        assert!(preview.validation.is_valid);
        assert_eq!(preview.manifest.mode, SnoteMode::Personal);
        assert_eq!(
            preview.manifest.learning_policy,
            LearningPolicy::OfflineAppOnly
        );
        assert_eq!(preview.stats.subtitle_cue_count, 1);
        assert_eq!(preview.stats.dict_entry_count, 1);
        assert_eq!(preview.stats.search_line_count, 1);
        assert_eq!(preview.stats.unique_tag_count, 2);
        assert_eq!(preview.page_images.len(), 2);
        assert!(preview.validation.warnings.is_empty());
    }

    #[test]
    fn fails_when_manifest_missing() {
        let cursor = build_test_zip(&[("note.json", b"{}")]);
        let res = inspect_archive(cursor, "bad.snote".into(), "bad.snote".into(), 100);
        assert!(res.is_err());
    }
}
