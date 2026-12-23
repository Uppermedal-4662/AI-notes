//! Phase 7 Vault-Wide Search Indexer & Auto-Learning Re-Ranker Persistence.
//!
//! Manages:
//! - `<app_data>/search/vault_index.json` (1 `.snote` to 100s of `.snote`s)
//! - `<app_data>/search/learning_weights.json` (global app-side learned boosts)
//! - Strict Offline vs. Cloud Learning Policy split:
//!   * `offline_app_only`: `.snote` file is NEVER modified; learning stays in global app store.
//!   * `cloud_sync_mutable`: updates global app store AND persists learned `base_weight`
//!     directly inside the `.snote` archive's `search_index.json` for cloud sync/export.

pub mod scorer;

use crate::snote::SnoteManifest;
use scorer::{run_hybrid_search, tokenize, HybridSearchHit, IndexedLine};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeSet, HashMap};
use std::fs::File;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

/// Persisted vault-wide search index (`search/vault_index.json`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VaultSearchIndex {
    pub schema_version: String,
    pub indexed_notes: usize,
    pub lines: Vec<IndexedLine>,
}

impl Default for VaultSearchIndex {
    fn default() -> Self {
        Self {
            schema_version: "1.0".to_string(),
            indexed_notes: 0,
            lines: Vec::new(),
        }
    }
}

/// Persisted global auto-learning weights (`search/learning_weights.json`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LearningWeightsStore {
    pub schema_version: String,
    /// `normalized_query -> (doc_key -> boost)`
    pub query_boosts: HashMap<String, HashMap<String, f32>>,
    /// `factual_tag -> (doc_key -> boost)`
    pub tag_boosts: HashMap<String, HashMap<String, f32>>,
    pub total_feedback_events: u64,
}

impl Default for LearningWeightsStore {
    fn default() -> Self {
        Self {
            schema_version: "1.0".to_string(),
            query_boosts: HashMap::new(),
            tag_boosts: HashMap::new(),
            total_feedback_events: 0,
        }
    }
}

/// Search query parameters passed from the UI.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HybridSearchRequest {
    pub query: String,
    pub note_id_filter: Option<String>,
    pub mode_filter: Option<String>,
    pub subject_filter: Option<String>,
    pub tag_filter: Option<String>,
    pub limit: Option<usize>,
}

/// Feedback request when a user marks a result as the best match (e.g., #7).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SearchFeedbackRequest {
    pub query: String,
    pub doc_key: String,
    pub note_id: String,
    pub file_path: String,
    pub line_id: String,
    pub tags: Vec<String>,
    pub learning_policy: String,
    pub previous_rank: usize,
}

/// Outcome returned after recording auto-learning feedback.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SearchFeedbackResult {
    pub global_store_updated: bool,
    pub snote_file_modified: bool,
    pub policy_applied: String,
    pub new_query_boost: f32,
    pub total_feedback_events: u64,
}

/// High-level vault search metrics shown in the UI.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SearchVaultStats {
    pub indexed_notes: usize,
    pub indexed_lines: usize,
    pub unique_tags: Vec<String>,
    pub subjects: Vec<String>,
    pub total_feedback_events: u64,
}

pub fn normalize_query_key(query: &str) -> String {
    tokenize(query).join(" ")
}

/// Extracts all indexed lines from a single `.snote` ZIP archive.
pub fn extract_lines_from_snote(snote_path: &Path) -> Result<Vec<IndexedLine>, String> {
    let file = File::open(snote_path)
        .map_err(|e| format!("Cannot open '{}': {e}", snote_path.display()))?;
    let mut archive = ZipArchive::new(file)
        .map_err(|e| format!("Invalid .snote ZIP '{}': {e}", snote_path.display()))?;

    let mut manifest_raw = String::new();
    archive
        .by_name("manifest.json")
        .map_err(|e| format!("Missing manifest.json: {e}"))?
        .read_to_string(&mut manifest_raw)
        .map_err(|e| e.to_string())?;
    let manifest: SnoteManifest = serde_json::from_str(&manifest_raw)
        .map_err(|e| format!("Invalid manifest.json: {e}"))?;

    let mut search_raw = String::new();
    let Ok(mut s_entry) = archive.by_name("search_index.json") else {
        return Ok(Vec::new());
    };
    s_entry.read_to_string(&mut search_raw).map_err(|e| e.to_string())?;
    let val: Value = serde_json::from_str(&search_raw)
        .map_err(|e| format!("Invalid search_index.json: {e}"))?;

    let policy_str = match manifest.learning_policy {
        crate::snote::LearningPolicy::OfflineAppOnly => "offline_app_only",
        crate::snote::LearningPolicy::CloudSyncMutable => "cloud_sync_mutable",
    }
    .to_string();
    let mode_str = format!("{:?}", manifest.mode).to_ascii_lowercase();
    let file_path_str = snote_path.to_string_lossy().to_string();
    let file_name = snote_path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "lecture.snote".to_string());

    let mut out = Vec::new();
    if let Some(lines) = val.get("lines").and_then(Value::as_array) {
        for (i, l) in lines.iter().enumerate() {
            let line_id = l
                .get("line_id")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let lid = if line_id.is_empty() {
                format!("l_{}", i + 1)
            } else {
                line_id
            };
            let text = l.get("text").and_then(Value::as_str).unwrap_or("").to_string();
            if text.trim().is_empty() {
                continue;
            }
            let tags: Vec<String> = l
                .get("tags")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .map(|s| s.to_ascii_lowercase())
                        .collect()
                })
                .unwrap_or_default();
            let keywords: Vec<String> = l
                .get("keywords")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .map(|s| s.to_ascii_lowercase())
                        .collect()
                })
                .unwrap_or_default();
            let page = l.get("page").and_then(Value::as_u64).unwrap_or(1) as u32;
            let section_kind = l
                .get("section_kind")
                .and_then(Value::as_str)
                .unwrap_or("theory")
                .to_string();
            let source_ref = l
                .get("source_ref")
                .and_then(Value::as_str)
                .unwrap_or("teacher_p01")
                .to_string();
            let base_weight = l.get("base_weight").and_then(Value::as_f64).unwrap_or(1.0) as f32;

            out.push(IndexedLine {
                doc_key: format!("{}::{}", manifest.note_id, lid),
                note_id: manifest.note_id.clone(),
                file_path: file_path_str.clone(),
                file_name: file_name.clone(),
                display_title: manifest.title.display_title.clone(),
                mode: mode_str.clone(),
                subject: manifest.title.subject.clone(),
                learning_policy: policy_str.clone(),
                line_id: lid,
                page,
                section_kind,
                text,
                tags,
                keywords,
                source_ref,
                base_weight,
                external_vector: Vec::new(),
            });
        }
    }
    Ok(out)
}

pub fn load_vault_index(search_dir: &Path) -> VaultSearchIndex {
    let p = search_dir.join("vault_index.json");
    std::fs::read_to_string(p)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

pub fn save_vault_index(search_dir: &Path, index: &VaultSearchIndex) -> Result<(), String> {
    std::fs::create_dir_all(search_dir).map_err(|e| e.to_string())?;
    let json = serde_json::to_string_pretty(index).map_err(|e| e.to_string())?;
    std::fs::write(search_dir.join("vault_index.json"), json).map_err(|e| e.to_string())
}

pub fn load_learning_weights(search_dir: &Path) -> LearningWeightsStore {
    let p = search_dir.join("learning_weights.json");
    std::fs::read_to_string(p)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

pub fn save_learning_weights(search_dir: &Path, store: &LearningWeightsStore) -> Result<(), String> {
    std::fs::create_dir_all(search_dir).map_err(|e| e.to_string())?;
    let json = serde_json::to_string_pretty(store).map_err(|e| e.to_string())?;
    std::fs::write(search_dir.join("learning_weights.json"), json).map_err(|e| e.to_string())
}

/// Scans all `.snote` files in `library_dir` and rebuilds `vault_index.json`.
pub fn rebuild_vault_index(library_dir: &Path, search_dir: &Path) -> Result<SearchVaultStats, String> {
    let mut lines = Vec::new();
    let mut note_count = 0usize;

    if library_dir.is_dir() {
        let mut snotes: Vec<PathBuf> = std::fs::read_dir(library_dir)
            .map_err(|e| e.to_string())?
            .filter_map(|e| e.ok().map(|x| x.path()))
            .filter(|p| {
                p.is_file()
                    && p.extension()
                        .and_then(|e| e.to_str())
                        .map(|ext| ext.eq_ignore_ascii_case("snote"))
                        .unwrap_or(false)
            })
            .collect();
        snotes.sort();

        for path in snotes {
            if let Ok(mut extracted) = extract_lines_from_snote(&path) {
                note_count += 1;
                lines.append(&mut extracted);
            }
        }
    }

    let index = VaultSearchIndex {
        schema_version: "1.0".to_string(),
        indexed_notes: note_count,
        lines,
    };
    save_vault_index(search_dir, &index)?;
    Ok(compute_stats(&index, &load_learning_weights(search_dir)))
}

/// Upserts one `.snote` file into `vault_index.json` (used when opening external `.snote`s).
pub fn index_single_snote_file(snote_path: &Path, search_dir: &Path) -> Result<SearchVaultStats, String> {
    let extracted = extract_lines_from_snote(snote_path)?;
    let mut index = load_vault_index(search_dir);

    if let Some(first) = extracted.first() {
        let nid = first.note_id.clone();
        index.lines.retain(|l| l.note_id != nid);
    }
    index.lines.extend(extracted);

    let unique_notes: BTreeSet<&str> = index.lines.iter().map(|l| l.note_id.as_str()).collect();
    index.indexed_notes = unique_notes.len();
    save_vault_index(search_dir, &index)?;

    Ok(compute_stats(&index, &load_learning_weights(search_dir)))
}

/// Runs 3-layer hybrid search across the indexed vault with optional filters.
pub fn query_vault(search_dir: &Path, req: HybridSearchRequest) -> Vec<HybridSearchHit> {
    let index = load_vault_index(search_dir);
    let weights = load_learning_weights(search_dir);

    let filtered: Vec<IndexedLine> = index
        .lines
        .into_iter()
        .filter(|l| {
            if let Some(ref nid) = req.note_id_filter {
                if !nid.is_empty() && l.note_id != *nid {
                    return false;
                }
            }
            if let Some(ref m) = req.mode_filter {
                if !m.is_empty() && m != "all" && l.mode != *m {
                    return false;
                }
            }
            if let Some(ref subj) = req.subject_filter {
                if !subj.is_empty() && subj != "all" && !l.subject.eq_ignore_ascii_case(subj) {
                    return false;
                }
            }
            if let Some(ref tag) = req.tag_filter {
                if !tag.is_empty() && !l.tags.iter().any(|t| t.eq_ignore_ascii_case(tag)) {
                    return false;
                }
            }
            true
        })
        .collect();

    let q_key = normalize_query_key(&req.query);
    let q_boosts = weights.query_boosts.get(&q_key).cloned().unwrap_or_default();
    run_hybrid_search(
        &req.query,
        &filtered,
        &q_boosts,
        &weights.tag_boosts,
        req.limit.unwrap_or(25),
    )
}

/// Records user rating feedback (e.g., marking hit #7 as best match).
/// Enforces strict Offline-Immutable vs. Cloud-Mutable policy split!
pub fn record_feedback(search_dir: &Path, req: SearchFeedbackRequest) -> Result<SearchFeedbackResult, String> {
    let mut weights = load_learning_weights(search_dir);
    let q_key = normalize_query_key(&req.query);

    // Stronger gentle boost if the chosen answer was ranked lower (e.g., #7 -> climbs toward #3-#4)
    let rank_delta = if req.previous_rank >= 5 { 0.045 } else { 0.025 };

    let q_entry = weights
        .query_boosts
        .entry(q_key)
        .or_default()
        .entry(req.doc_key.clone())
        .or_insert(0.0);
    *q_entry = (*q_entry + rank_delta).min(0.20);
    let new_query_boost = *q_entry;

    for tag in &req.tags {
        let t_norm = tag.to_ascii_lowercase();
        let t_entry = weights
            .tag_boosts
            .entry(t_norm)
            .or_default()
            .entry(req.doc_key.clone())
            .or_insert(0.0);
        *t_entry = (*t_entry + 0.018).min(0.12);
    }

    weights.total_feedback_events += 1;
    save_learning_weights(search_dir, &weights)?;

    // Policy check: ONLY edit the `.snote` archive itself when `cloud_sync_mutable`.
    let mut snote_file_modified = false;
    if req.learning_policy == "cloud_sync_mutable" {
        let p = Path::new(&req.file_path);
        if p.is_file() {
            snote_file_modified = bump_line_weight_inside_cloud_snote(p, &req.line_id, 0.15)?;
        }
    }

    Ok(SearchFeedbackResult {
        global_store_updated: true,
        snote_file_modified,
        policy_applied: req.learning_policy,
        new_query_boost,
        total_feedback_events: weights.total_feedback_events,
    })
}

/// Safely rewrites `search_index.json` inside a `cloud_sync_mutable` `.snote` ZIP
/// to bump `base_weight` on the learned line so sync/export carries the learning.
fn bump_line_weight_inside_cloud_snote(
    snote_path: &Path,
    target_line_id: &str,
    delta: f64,
) -> Result<bool, String> {
    let original_bytes = std::fs::read(snote_path).map_err(|e| e.to_string())?;
    let mut archive = ZipArchive::new(std::io::Cursor::new(&original_bytes))
        .map_err(|e| format!("Cannot read cloud .snote: {e}"))?;

    let tmp_path = snote_path.with_extension("snote.tmp");
    let out_file = File::create(&tmp_path).map_err(|e| e.to_string())?;
    let mut writer = ZipWriter::new(out_file);
    let mut modified = false;

    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|e| e.to_string())?;
        let name = entry.name().to_string();
        let method = if name.starts_with("pages/") {
            CompressionMethod::Stored
        } else {
            CompressionMethod::Deflated
        };
        let opts = SimpleFileOptions::default().compression_method(method);

        let mut buf = Vec::new();
        entry.read_to_end(&mut buf).map_err(|e| e.to_string())?;

        if name == "search_index.json" {
            if let Ok(mut val) = serde_json::from_slice::<Value>(&buf) {
                if let Some(lines) = val.get_mut("lines").and_then(Value::as_array_mut) {
                    for l in lines {
                        if l.get("line_id").and_then(Value::as_str) == Some(target_line_id) {
                            let cur = l.get("base_weight").and_then(Value::as_f64).unwrap_or(1.0);
                            let next = (cur + delta).min(2.5);
                            l["base_weight"] = serde_json::json!(next);
                            modified = true;
                        }
                    }
                }
                if modified {
                    buf = serde_json::to_vec_pretty(&val).map_err(|e| e.to_string())?;
                }
            }
        }

        writer.start_file(&name, opts).map_err(|e| e.to_string())?;
        writer.write_all(&buf).map_err(|e| e.to_string())?;
    }

    writer.finish().map_err(|e| e.to_string())?;
    if modified {
        std::fs::rename(&tmp_path, snote_path).map_err(|e| e.to_string())?;
    } else {
        let _ = std::fs::remove_file(&tmp_path);
    }
    Ok(modified)
}

pub fn get_stats(search_dir: &Path) -> SearchVaultStats {
    compute_stats(&load_vault_index(search_dir), &load_learning_weights(search_dir))
}

fn compute_stats(index: &VaultSearchIndex, weights: &LearningWeightsStore) -> SearchVaultStats {
    let mut tags = BTreeSet::new();
    let mut subjects = BTreeSet::new();
    for l in &index.lines {
        if !l.subject.trim().is_empty() {
            subjects.insert(l.subject.clone());
        }
        for t in &l.tags {
            tags.insert(t.clone());
        }
    }
    SearchVaultStats {
        indexed_notes: index.indexed_notes,
        indexed_lines: index.lines.len(),
        unique_tags: tags.into_iter().collect(),
        subjects: subjects.into_iter().collect(),
        total_feedback_events: weights.total_feedback_events,
    }
}
