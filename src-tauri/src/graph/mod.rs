//! Phase 8 Local & Global Knowledge Graph Builder (Obsidian / Graphify Style).
//!
//! Combines:
//! - Every `.snote` in `<app_data>/library/` (its title, subject, factual tags, and `local_graph`)
//! - Every `.md` note in `<app_data>/vault/` (its `[[wikilinks]]` and `#tags`)
//! into a unified force-directed graph saved at `<app_data>/graph/global_graph.json`.

use crate::snote::SnoteManifest;
use crate::vault::{list_vault_notes, sanitize_note_slug};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};
use std::fs::File;
use std::io::Read;
use std::path::{Path, PathBuf};
use zip::ZipArchive;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GraphNode {
    pub id: String,
    pub label: String,
    pub kind: String, // "snote" | "markdown" | "tag" | "subject" | "concept" | "page"
    pub group: String,
    pub weight: u32,
    #[serde(default)]
    pub file_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GraphEdge {
    pub source: String,
    pub target: String,
    pub relation: String, // "wikilink" | "has_tag" | "in_subject" | "follows" | "concept_link"
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KnowledgeGraph {
    pub schema_version: String,
    pub scope: String, // "global" | "local"
    pub nodes: Vec<GraphNode>,
    pub edges: Vec<GraphEdge>,
}

/// Builds the global graph across all `.snote` files in `library_dir` and `.md` notes in `vault_dir`.
pub fn build_global_graph(
    library_dir: &Path,
    vault_dir: &Path,
    graph_dir: &Path,
) -> Result<KnowledgeGraph, String> {
    let mut nodes: BTreeMap<String, GraphNode> = BTreeMap::new();
    let mut edge_set: BTreeSet<(String, String, String)> = BTreeSet::new();

    let mut add_node = |id: String, label: String, kind: &str, group: &str, fp: Option<String>| {
        nodes
            .entry(id.clone())
            .and_modify(|n| n.weight = n.weight.saturating_add(1))
            .or_insert(GraphNode {
                id,
                label,
                kind: kind.to_string(),
                group: group.to_string(),
                weight: 1,
                file_path: fp,
            });
    };

    // 1. Scan all `.snote` archives in library_dir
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
            let Ok(file) = File::open(&path) else { continue };
            let Ok(mut arc) = ZipArchive::new(file) else { continue };

            let mut m_raw = String::new();
            if arc.by_name("manifest.json").and_then(|mut f| Ok(f.read_to_string(&mut m_raw))).is_err() {
                continue;
            }
            let Ok(manifest) = serde_json::from_str::<SnoteManifest>(&m_raw) else { continue };

            let note_node_id = format!("snote:{}", manifest.note_id);
            let subj = manifest.title.subject.clone();
            add_node(
                note_node_id.clone(),
                manifest.title.display_title.clone(),
                "snote",
                &subj,
                Some(path.to_string_lossy().to_string()),
            );

            if !subj.trim().is_empty() {
                let subj_id = format!("subject:{}", sanitize_note_slug(&subj));
                add_node(subj_id.clone(), subj.clone(), "subject", &subj, None);
                edge_set.insert((note_node_id.clone(), subj_id, "in_subject".to_string()));
            }

            // Pull factual tags from search_index.json
            let mut s_raw = String::new();
            if let Ok(mut sf) = arc.by_name("search_index.json") {
                if sf.read_to_string(&mut s_raw).is_ok() {
                    if let Ok(val) = serde_json::from_str::<Value>(&s_raw) {
                        let mut note_tags = BTreeSet::new();
                        if let Some(lines) = val.get("lines").and_then(Value::as_array) {
                            for l in lines {
                                if let Some(arr) = l.get("tags").and_then(Value::as_array) {
                                    for t in arr {
                                        if let Some(ts) = t.as_str() {
                                            note_tags.insert(ts.to_ascii_lowercase());
                                        }
                                    }
                                }
                            }
                        }
                        for tag in note_tags.into_iter().take(16) {
                            let tag_id = format!("tag:{tag}");
                            add_node(tag_id.clone(), format!("#{tag}"), "tag", "Tags", None);
                            edge_set.insert((note_node_id.clone(), tag_id, "has_tag".to_string()));
                        }
                    }
                }
            };
        }
    }

    // 2. Scan all Obsidian `.md` notes in vault_dir
    if let Ok(md_notes) = list_vault_notes(vault_dir) {
        for note in md_notes {
            let md_id = format!("md:{}", note.slug);
            add_node(
                md_id.clone(),
                note.title.clone(),
                "markdown",
                "Vault",
                Some(note.file_path.clone()),
            );

            for wl in note.wikilinks {
                let target_slug = sanitize_note_slug(&wl);
                let target_id = format!("md:{target_slug}");
                add_node(target_id.clone(), wl, "markdown", "Vault", None);
                edge_set.insert((md_id.clone(), target_id, "wikilink".to_string()));
            }

            for tag in note.tags {
                let tag_id = format!("tag:{tag}");
                add_node(tag_id.clone(), format!("#{tag}"), "tag", "Tags", None);
                edge_set.insert((md_id.clone(), tag_id, "has_tag".to_string()));
            }
        }
    }

    let edges: Vec<GraphEdge> = edge_set
        .into_iter()
        .map(|(source, target, relation)| GraphEdge {
            source,
            target,
            relation,
        })
        .collect();

    let graph = KnowledgeGraph {
        schema_version: "1.0".to_string(),
        scope: "global".to_string(),
        nodes: nodes.into_values().collect(),
        edges,
    };

    std::fs::create_dir_all(graph_dir).map_err(|e| e.to_string())?;
    let json = serde_json::to_string_pretty(&graph).map_err(|e| e.to_string())?;
    std::fs::write(graph_dir.join("global_graph.json"), json).map_err(|e| e.to_string())?;

    Ok(graph)
}
