//! Complete `.snote` ZIP package writer.
//!
//! Writes a schema-compliant `.snote` v1.0 archive into `<library_dir>/`:
//! - `manifest.json`
//! - `note.json`
//! - `dict_refs.json`
//! - `search_index.json`
//! - `subtitles.srt`
//! - `index.html` (standalone progressive-enhancement fallback)
//! - `fallback.pdf` (pure-Rust static PDF backup)
//! - `pages/pXX.webp` (compressed board snapshots copied from session dir)

use super::dictionary::{upsert_entries, StudyDictEntry};
use super::pdf_fallback::generate_fallback_pdf;
use crate::snote::SnoteManifest;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs::File;
use std::io::Write;
use std::path::{Path, PathBuf};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

/// Full build payload sent from the Phase 5 pipeline to package a `.snote` ZIP.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SnoteBuildRequest {
    pub output_file_name: String,
    pub session_dir: Option<String>,
    pub manifest: SnoteManifest,
    pub note_payload: Value,
    pub dict_entries: Vec<StudyDictEntry>,
    pub search_index: Value,
    pub subtitles_srt: String,
}

/// Summary returned after writing a `.snote` archive to disk.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BuiltSnoteResult {
    pub snote_path: String,
    pub file_name: String,
    pub archive_size_bytes: u64,
    pub mode: String,
    pub page_images_bundled: usize,
    pub dict_terms_cached: usize,
    pub fallback_pdf_bytes: usize,
}

fn sanitize_filename(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.' { c } else { '_' })
        .collect();
    let trimmed = cleaned.trim_matches('_');
    if trimmed.is_empty() {
        "lecture.snote".to_string()
    } else if trimmed.to_ascii_lowercase().ends_with(".snote") {
        trimmed.to_string()
    } else {
        format!("{trimmed}.snote")
    }
}

fn escape_html(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

/// Extracts readable plain-text lines from `note.json` for `fallback.pdf` and `index.html`.
fn extract_readable_lines(note_payload: &Value) -> Vec<String> {
    let mut lines = Vec::new();

    if let Some(sections) = note_payload.get("sections").and_then(Value::as_array) {
        for sec in sections {
            if let Some(h) = sec.get("heading").and_then(Value::as_str) {
                lines.push(format!("## {h}"));
            }
            if let Some(sec_lines) = sec.get("lines").and_then(Value::as_array) {
                for item in sec_lines {
                    if let Some(t) = item.get("text").and_then(Value::as_str) {
                        lines.push(format!("- {t}"));
                    }
                    if let Some(ltx) = item.get("latex").and_then(Value::as_str) {
                        if !ltx.trim().is_empty() {
                            lines.push(format!("  Equation: {ltx}"));
                        }
                    }
                }
            }
        }
    }

    if let Some(groups) = note_payload.get("page_explanations").and_then(Value::as_array) {
        for g in groups {
            let pages: Vec<String> = g
                .get("pages")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_u64)
                        .map(|n| format!("Page {n}"))
                        .collect()
                })
                .unwrap_or_default();
            lines.push(format!("## Board Slides: {}", pages.join(" + ")));
            if let Some(sum_lines) = g.get("summary_lines").and_then(Value::as_array) {
                for sl in sum_lines {
                    if let Some(t) = sl.as_str() {
                        lines.push(format!("- {t}"));
                    }
                }
            }
        }
    }

    if let Some(next_notes) = note_payload.get("next_class_notes").and_then(Value::as_array) {
        if !next_notes.is_empty() {
            lines.push("## Notes for Next Class".to_string());
            for n in next_notes {
                if let Some(t) = n.as_str() {
                    lines.push(format!("- [ ] {t}"));
                }
            }
        }
    }

    lines
}

/// Renders a standalone progressive-enhancement `index.html` fallback.
fn render_fallback_html(manifest: &SnoteManifest, readable_lines: &[String], note_json_str: &str) -> String {
    let title = escape_html(&manifest.title.display_title);
    let meta = escape_html(&format!(
        "{} | {} | {} | {}",
        manifest.title.batch_name,
        manifest.title.subject,
        manifest.title.teacher_name,
        manifest.title.class_date
    ));
    let mut body = String::new();
    for line in readable_lines {
        if let Some(h) = line.strip_prefix("## ") {
            body.push_str(&format!("  <h2>{}</h2>\n", escape_html(h)));
        } else {
            body.push_str(&format!("  <p>{}</p>\n", escape_html(line)));
        }
    }

    // Escape `</script>` safely inside embedded JSON data tag
    let safe_json = note_json_str.replace("</script", "<\\/script");
    format!(
        "<!DOCTYPE html>\n<html lang=\"en\">\n<head>\n  <meta charset=\"UTF-8\">\n  <meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">\n  <title>{title}</title>\n  <style>body{{font-family:system-ui,sans-serif;max-width:780px;margin:2rem auto;padding:0 1rem;line-height:1.6;background:#11151d;color:#e8edf5}}h1,h2{{color:#63a4ff}}.meta{{color:#98a4b8;font-size:.9rem;margin-bottom:1.5rem}}</style>\n</head>\n<body>\n  <h1>{title}</h1>\n  <div class=\"meta\">{meta}</div>\n{body}  <script type=\"application/json\" id=\"smart-note-data\">{safe_json}</script>\n</body>\n</html>\n"
    )
}

/// Packages everything into `<library_dir>/<output_file_name>.snote` and updates `study_dict.json`.
pub fn build_snote_archive(
    library_dir: &Path,
    dict_dir: &Path,
    req: SnoteBuildRequest,
) -> Result<BuiltSnoteResult, String> {
    std::fs::create_dir_all(library_dir)
        .map_err(|e| format!("Failed creating library dir: {e}"))?;

    // 1. Update persistent Study Dictionary cache
    let updated_dict = upsert_entries(dict_dir, req.dict_entries.clone())?;

    // 2. Collect compressed board page images from `<session_dir>/pages/` if present
    let mut page_files: Vec<(String, Vec<u8>)> = Vec::new();
    if let Some(sdir) = req.session_dir.as_deref().filter(|s| !s.trim().is_empty()) {
        let pages_dir = Path::new(sdir).join("pages");
        if pages_dir.is_dir() {
            let mut entries: Vec<PathBuf> = std::fs::read_dir(&pages_dir)
                .map_err(|e| format!("Failed listing pages/: {e}"))?
                .filter_map(|e| e.ok().map(|x| x.path()))
                .filter(|p| p.is_file())
                .collect();
            entries.sort();
            for p in entries {
                if let Some(fname) = p.file_name().and_then(|n| n.to_str()) {
                    let bytes = std::fs::read(&p)
                        .map_err(|e| format!("Failed reading board image '{}': {e}", p.display()))?;
                    page_files.push((format!("pages/{fname}"), bytes));
                }
            }
        }
    }

    let mut manifest = req.manifest;
    if !page_files.is_empty() {
        manifest.page_count = page_files.len() as u32;
    }

    let manifest_str = serde_json::to_string_pretty(&manifest)
        .map_err(|e| format!("Failed serializing manifest.json: {e}"))?;
    let note_str = serde_json::to_string_pretty(&req.note_payload)
        .map_err(|e| format!("Failed serializing note.json: {e}"))?;
    let dict_refs_val = serde_json::json!({
        "schema_version": "1.0",
        "entries": req.dict_entries,
    });
    let dict_refs_str = serde_json::to_string_pretty(&dict_refs_val)
        .map_err(|e| format!("Failed serializing dict_refs.json: {e}"))?;
    let search_str = serde_json::to_string_pretty(&req.search_index)
        .map_err(|e| format!("Failed serializing search_index.json: {e}"))?;

    let readable_lines = extract_readable_lines(&req.note_payload);
    let subtitle_line = format!(
        "{} | {} | {} | {}",
        manifest.title.batch_name,
        manifest.title.subject,
        manifest.title.teacher_name,
        manifest.title.class_date
    );
    let fallback_pdf = generate_fallback_pdf(&manifest.title.display_title, &subtitle_line, &readable_lines);
    let fallback_html = render_fallback_html(&manifest, &readable_lines, &note_str);

    let file_name = sanitize_filename(&req.output_file_name);
    let out_path = library_dir.join(&file_name);
    let file = File::create(&out_path)
        .map_err(|e| format!("Failed creating '{}': {e}", out_path.display()))?;

    let mut zip = ZipWriter::new(file);
    let deflate = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    let stored = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);

    for (name, content) in [
        ("manifest.json", manifest_str.as_bytes()),
        ("note.json", note_str.as_bytes()),
        ("dict_refs.json", dict_refs_str.as_bytes()),
        ("search_index.json", search_str.as_bytes()),
        ("subtitles.srt", req.subtitles_srt.as_bytes()),
        ("index.html", fallback_html.as_bytes()),
        ("fallback.pdf", fallback_pdf.as_slice()),
    ] {
        zip.start_file(name, deflate).map_err(|e| e.to_string())?;
        zip.write_all(content).map_err(|e| e.to_string())?;
    }

    // Board images are already WebP/PNG compressed, so store them without wasting CPU re-deflating.
    for (arc_name, bytes) in &page_files {
        zip.start_file(arc_name, stored).map_err(|e| e.to_string())?;
        zip.write_all(bytes).map_err(|e| e.to_string())?;
    }

    zip.finish().map_err(|e| format!("Failed finalizing .snote ZIP: {e}"))?;

    let archive_size_bytes = std::fs::metadata(&out_path).map(|m| m.len()).unwrap_or(0);
    let mode_str = format!("{:?}", manifest.mode).to_ascii_lowercase();

    Ok(BuiltSnoteResult {
        snote_path: out_path.to_string_lossy().to_string(),
        file_name,
        archive_size_bytes,
        mode: mode_str,
        page_images_bundled: page_files.len(),
        dict_terms_cached: updated_dict.entries.len(),
        fallback_pdf_bytes: fallback_pdf.len(),
    })
}
