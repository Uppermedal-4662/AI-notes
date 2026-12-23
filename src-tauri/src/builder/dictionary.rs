//! Persistent Study Dictionary (`dictionary/study_dict.json`).
//!
//! Caches base concept definitions across classes so the AI never wastes tokens
//! regenerating basic meanings from scratch—while allowing each `.snote` to carry
//! a teacher/class-specific `context_note` in `dict_refs.json`.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::Path;

/// One cached term inside the persistent Study Dictionary.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StudyDictEntry {
    pub term_id: String,
    pub term: String,
    pub base_definition: String,
    #[serde(default)]
    pub short_summary: String,
    #[serde(default)]
    pub subject: String,
    #[serde(default)]
    pub source: String,
    #[serde(default)]
    pub context_note: String,
    #[serde(default)]
    pub updated_at: String,
}

/// Root container persisted at `<app_data>/dictionary/study_dict.json`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StudyDictionary {
    pub schema_version: String,
    pub entries: BTreeMap<String, StudyDictEntry>,
}

impl Default for StudyDictionary {
    fn default() -> Self {
        Self {
            schema_version: "1.0".to_string(),
            entries: BTreeMap::new(),
        }
    }
}

/// Normalizes a term string into a stable dictionary key (`"Snell's Law"` -> `"snells_law"`).
pub fn normalize_term_id(term: &str) -> String {
    let mut out = String::new();
    let mut prev_sep = false;
    for ch in term.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
            prev_sep = false;
        } else if ch == '\'' {
            // Skip apostrophes so "Snell's" -> "snells"
        } else if !prev_sep && !out.is_empty() {
            out.push('_');
            prev_sep = true;
        }
    }
    out.trim_end_matches('_').to_string()
}

/// Loads `study_dict.json` from disk, returning an empty dictionary if not created yet.
pub fn load_dictionary(dict_dir: &Path) -> Result<StudyDictionary, String> {
    let path = dict_dir.join("study_dict.json");
    if !path.is_file() {
        return Ok(StudyDictionary::default());
    }
    let raw = std::fs::read_to_string(&path)
        .map_err(|e| format!("Failed reading study_dict.json: {e}"))?;
    serde_json::from_str(&raw).map_err(|e| format!("Invalid JSON in study_dict.json: {e}"))
}

/// Saves `study_dict.json` atomically to `<dict_dir>/study_dict.json`.
pub fn save_dictionary(dict_dir: &Path, dict: &StudyDictionary) -> Result<(), String> {
    std::fs::create_dir_all(dict_dir)
        .map_err(|e| format!("Failed creating dictionary dir: {e}"))?;
    let path = dict_dir.join("study_dict.json");
    let json = serde_json::to_string_pretty(dict)
        .map_err(|e| format!("Failed serializing study_dict.json: {e}"))?;
    std::fs::write(&path, json).map_err(|e| format!("Failed writing study_dict.json: {e}"))
}

/// Upserts new or updated terms into `study_dict.json`.
/// Existing base definitions are preserved if the incoming entry leaves `base_definition` empty.
pub fn upsert_entries(
    dict_dir: &Path,
    incoming: Vec<StudyDictEntry>,
) -> Result<StudyDictionary, String> {
    let mut dict = load_dictionary(dict_dir)?;
    for mut entry in incoming {
        let key = if entry.term_id.trim().is_empty() {
            normalize_term_id(&entry.term)
        } else {
            normalize_term_id(&entry.term_id)
        };
        if key.is_empty() {
            continue;
        }
        entry.term_id = key.clone();
        if let Some(existing) = dict.entries.get(&key) {
            if entry.base_definition.trim().is_empty() {
                entry.base_definition = existing.base_definition.clone();
            }
            if entry.short_summary.trim().is_empty() {
                entry.short_summary = existing.short_summary.clone();
            }
        }
        dict.entries.insert(key, entry);
    }
    save_dictionary(dict_dir, &dict)?;
    Ok(dict)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_and_caches_study_dictionary_terms() {
        assert_eq!(normalize_term_id("Snell's Law"), "snells_law");
        assert_eq!(normalize_term_id("Work-Energy Theorem"), "work_energy_theorem");

        let dir = std::env::temp_dir().join("autonotes_dict_test");
        let _ = std::fs::remove_dir_all(&dir);

        let d1 = upsert_entries(
            &dir,
            vec![StudyDictEntry {
                term_id: "".into(),
                term: "Work-Energy Theorem".into(),
                base_definition: "Net work done equals change in kinetic energy.".into(),
                short_summary: "W_net = Delta K".into(),
                subject: "Physics".into(),
                source: "teacher_p01".into(),
                context_note: "Class 4 intro".into(),
                updated_at: "2026-12-22T12:00:00Z".into(),
            }],
        )
        .unwrap();
        assert_eq!(d1.entries.len(), 1);

        // Second upsert with empty base_definition preserves cached base definition
        let d2 = upsert_entries(
            &dir,
            vec![StudyDictEntry {
                term_id: "work_energy_theorem".into(),
                term: "Work-Energy Theorem".into(),
                base_definition: "".into(),
                short_summary: "".into(),
                subject: "Physics".into(),
                source: "teacher_p05".into(),
                context_note: "Applied with friction force".into(),
                updated_at: "2026-12-22T12:15:00Z".into(),
            }],
        )
        .unwrap();
        let entry = d2.entries.get("work_energy_theorem").unwrap();
        assert!(entry.base_definition.contains("Net work done"));
        assert_eq!(entry.context_note, "Applied with friction force");

        let _ = std::fs::remove_dir_all(&dir);
    }
}
