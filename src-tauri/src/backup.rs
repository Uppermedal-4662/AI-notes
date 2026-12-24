//! AutoNotes Full Backup & Restore (`.zip`) + Direct Single-File Exports.
//!
//! Packages `library/`, `vault/`, `subtitles/`, `dictionary/`, `graph/`, and optional
//! `settings_snapshot.json` into a single portable ZIP archive so users can move or
//! back up their entire workspace cleanly between Windows and Android.

use crate::snote::validate_archive_path;
use serde::{Deserialize, Serialize};
use std::fs::File;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BackupExportResult {
    pub backup_path: String,
    pub file_name: String,
    pub size_bytes: u64,
    pub files_included: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BackupRestoreResult {
    pub files_restored: usize,
    pub settings_snapshot_json: Option<String>,
}

fn collect_files_recursive(base: &Path, dir: &Path, prefix: &str, out: &mut Vec<(String, PathBuf)>) {
    let Ok(rd) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in rd.flatten() {
        let path = entry.path();
        if path.is_dir() {
            collect_files_recursive(base, &path, prefix, out);
        } else if path.is_file() {
            if let Ok(rel) = path.strip_prefix(base) {
                let rel_str = rel.to_string_lossy().replace('\\', "/");
                out.push((format!("{prefix}/{rel_str}"), path));
            }
        }
    }
}

/// Creates a full portable backup ZIP inside `backups_dir`.
pub fn export_full_backup_zip(
    folders: &[(&str, &Path)],
    backups_dir: &Path,
    timestamp_label: &str,
    settings_snapshot_json: Option<&str>,
) -> Result<BackupExportResult, String> {
    std::fs::create_dir_all(backups_dir)
        .map_err(|e| format!("Failed creating backups dir: {e}"))?;

    let file_name = format!("AutoNotes-Backup-{timestamp_label}.zip");
    let out_path = backups_dir.join(&file_name);
    let file = File::create(&out_path)
        .map_err(|e| format!("Failed creating backup ZIP '{}': {e}", out_path.display()))?;

    let mut zip = ZipWriter::new(file);
    let deflate = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    let stored = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);

    let mut items: Vec<(String, PathBuf)> = Vec::new();
    for &(prefix, dir) in folders {
        if dir.is_dir() {
            collect_files_recursive(dir, dir, prefix, &mut items);
        }
    }
    items.sort_by(|a, b| a.0.cmp(&b.0));

    let mut files_included = 0usize;
    for (arc_name, src_path) in items {
        let Ok(bytes) = std::fs::read(&src_path) else {
            continue;
        };
        let lower = arc_name.to_ascii_lowercase();
        let opts = if lower.ends_with(".snote") || lower.ends_with(".zip") || lower.ends_with(".webp") || lower.ends_with(".jpg") {
            stored
        } else {
            deflate
        };
        zip.start_file(&arc_name, opts).map_err(|e| e.to_string())?;
        zip.write_all(&bytes).map_err(|e| e.to_string())?;
        files_included += 1;
    }

    if let Some(snap) = settings_snapshot_json {
        if !snap.trim().is_empty() {
            zip.start_file("settings_snapshot.json", deflate)
                .map_err(|e| e.to_string())?;
            zip.write_all(snap.as_bytes()).map_err(|e| e.to_string())?;
            files_included += 1;
        }
    }

    zip.finish()
        .map_err(|e| format!("Failed finalizing backup ZIP: {e}"))?;
    let size_bytes = std::fs::metadata(&out_path).map(|m| m.len()).unwrap_or(0);

    Ok(BackupExportResult {
        backup_path: out_path.to_string_lossy().to_string(),
        file_name,
        size_bytes,
        files_included,
    })
}

/// Restores a backup ZIP archive safely into the corresponding workspace folders.
pub fn restore_full_backup_bytes(
    zip_bytes: &[u8],
    folder_map: &[(&str, &Path)],
) -> Result<BackupRestoreResult, String> {
    let cursor = std::io::Cursor::new(zip_bytes);
    let mut archive = ZipArchive::new(cursor)
        .map_err(|e| format!("Not a valid AutoNotes backup ZIP: {e}"))?;

    let mut files_restored = 0usize;
    let mut settings_snapshot_json = None;

    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|e| e.to_string())?;
        let name = entry.name().to_string();
        if name.ends_with('/') {
            continue;
        }
        validate_archive_path(&name)?;

        let mut buf = Vec::new();
        entry.read_to_end(&mut buf).map_err(|e| e.to_string())?;

        if name == "settings_snapshot.json" {
            if let Ok(s) = String::from_utf8(buf) {
                settings_snapshot_json = Some(s);
            }
            continue;
        }

        if let Some((prefix, rel)) = name.split_once('/') {
            if let Some(&(_, target_root)) = folder_map.iter().find(|&&(p, _)| p == prefix) {
                let dest = target_root.join(rel);
                if let Some(parent) = dest.parent() {
                    std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
                }
                std::fs::write(&dest, &buf)
                    .map_err(|e| format!("Failed restoring '{}': {e}", dest.display()))?;
                files_restored += 1;
            }
        }
    }

    Ok(BackupRestoreResult {
        files_restored,
        settings_snapshot_json,
    })
}

/// Copies a single file (`.snote`, `.md`, `.srt`, `.json`) into `exports_dir` for easy sharing.
pub fn export_single_file(
    src_path: &Path,
    exports_dir: &Path,
    preferred_name: Option<&str>,
) -> Result<String, String> {
    if !src_path.is_file() {
        return Err(format!("Source file not found: '{}'", src_path.display()));
    }
    std::fs::create_dir_all(exports_dir).map_err(|e| e.to_string())?;
    let fname = preferred_name
        .filter(|s| !s.trim().is_empty())
        .map(|s| s.to_string())
        .or_else(|| src_path.file_name().map(|n| n.to_string_lossy().to_string()))
        .unwrap_or_else(|| "export.dat".to_string());
    let dest = exports_dir.join(fname);
    std::fs::copy(src_path, &dest)
        .map_err(|e| format!("Failed exporting file to '{}': {e}", dest.display()))?;
    Ok(dest.to_string_lossy().to_string())
}
