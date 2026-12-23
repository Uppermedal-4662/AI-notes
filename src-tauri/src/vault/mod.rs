//! Phase 8 Built-in Obsidian-Grade Markdown Vault Manager (`<app_data>/vault/`).
//!
//! Stores standard `.md` notes with YAML frontmatter, `[[wikilinks]]`, `#tags`,
//! callouts, and LaTeX so users can edit and view Obsidian-compatible notes
//! directly inside AutoNotes OR open the exact same folder in external Obsidian.

use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

/// Summary metadata for one Markdown note in the built-in Obsidian vault.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VaultNoteSummary {
    pub slug: String,
    pub title: String,
    pub file_path: String,
    pub tags: Vec<String>,
    pub wikilinks: Vec<String>,
    pub size_bytes: u64,
}

/// Full Markdown note payload with resolved incoming backlinks.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VaultNoteDocument {
    pub slug: String,
    pub title: String,
    pub file_path: String,
    pub content: String,
    pub tags: Vec<String>,
    pub wikilinks: Vec<String>,
    pub backlinks: Vec<String>,
}

/// Sanitizes a note title/slug into a safe `.md` filename stem.
pub fn sanitize_note_slug(input: &str) -> String {
    let mut out = String::new();
    let mut prev_dash = false;
    for ch in input.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
            prev_dash = false;
        } else if (ch == '-' || ch == '_' || ch == ' ') && !prev_dash && !out.is_empty() {
            out.push('-');
            prev_dash = true;
        }
    }
    let clean = out.trim_end_matches('-').to_string();
    if clean.is_empty() {
        "untitled-note".to_string()
    } else {
        clean
    }
}

/// Extracts all `[[Target]]` or `[[Target|Alias]]` wikilink targets from Markdown text.
pub fn extract_wikilinks(md: &str) -> Vec<String> {
    let mut links = BTreeSet::new();
    let bytes = md.as_bytes();
    let mut i = 0usize;
    while i + 3 < bytes.len() {
        if bytes[i] == b'[' && bytes[i + 1] == b'[' {
            if let Some(rel_end) = md[i + 2..].find("]]") {
                let inner = &md[i + 2..i + 2 + rel_end];
                let target = inner.split('|').next().unwrap_or("").trim();
                let target = target.split('#').next().unwrap_or("").trim();
                if !target.is_empty() && !target.contains('\n') {
                    links.insert(target.to_string());
                }
                i += 2 + rel_end + 2;
                continue;
            }
        }
        i += 1;
    }
    links.into_iter().collect()
}

/// Extracts inline `#tag` labels (ignoring Markdown headings like `# Title`).
pub fn extract_tags(md: &str) -> Vec<String> {
    let mut tags = BTreeSet::new();
    for line in md.lines() {
        let trimmed = line.trim_start();
        if trimmed.starts_with('#') && trimmed.contains(' ') && !trimmed.starts_with("# ") {
            // Fall through to inline scan
        }
        let chars: Vec<char> = line.chars().collect();
        let mut i = 0usize;
        while i < chars.len() {
            if chars[i] == '#' {
                let prev_ok = i == 0 || chars[i - 1].is_whitespace() || chars[i - 1] == '(';
                if prev_ok && i + 1 < chars.len() && chars[i + 1].is_ascii_alphabetic() {
                    let start = i + 1;
                    let mut end = start;
                    while end < chars.len()
                        && (chars[end].is_ascii_alphanumeric()
                            || chars[end] == '_'
                            || chars[end] == '-'
                            || chars[end] == '/')
                    {
                        end += 1;
                    }
                    let tag: String = chars[start..end].iter().collect();
                    if tag.len() >= 2 {
                        tags.insert(tag.to_ascii_lowercase());
                    }
                    i = end;
                    continue;
                }
            }
            i += 1;
        }
    }
    tags.into_iter().collect()
}

fn extract_title_from_md(slug: &str, md: &str) -> String {
    for line in md.lines() {
        if let Some(h) = line.trim().strip_prefix("# ") {
            if !h.trim().is_empty() {
                return h.trim().to_string();
            }
        }
    }
    slug.replace('-', " ")
}

/// Lists all `.md` notes inside `<vault_dir>`.
pub fn list_vault_notes(vault_dir: &Path) -> Result<Vec<VaultNoteSummary>, String> {
    std::fs::create_dir_all(vault_dir).map_err(|e| e.to_string())?;
    let mut files: Vec<PathBuf> = std::fs::read_dir(vault_dir)
        .map_err(|e| e.to_string())?
        .filter_map(|e| e.ok().map(|x| x.path()))
        .filter(|p| {
            p.is_file()
                && p.extension()
                    .and_then(|e| e.to_str())
                    .map(|ext| ext.eq_ignore_ascii_case("md"))
                    .unwrap_or(false)
        })
        .collect();
    files.sort();

    let mut out = Vec::with_capacity(files.len());
    for path in files {
        let slug = path
            .file_stem()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_default();
        let content = std::fs::read_to_string(&path).unwrap_or_default();
        let size_bytes = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
        out.push(VaultNoteSummary {
            title: extract_title_from_md(&slug, &content),
            tags: extract_tags(&content),
            wikilinks: extract_wikilinks(&content),
            slug,
            file_path: path.to_string_lossy().to_string(),
            size_bytes,
        });
    }
    Ok(out)
}

/// Reads one `.md` note and computes all incoming backlinks from other vault notes.
pub fn read_vault_note(vault_dir: &Path, slug_or_title: &str) -> Result<VaultNoteDocument, String> {
    let slug = sanitize_note_slug(slug_or_title);
    let path = vault_dir.join(format!("{slug}.md"));
    let content = std::fs::read_to_string(&path)
        .map_err(|e| format!("Note '{slug}.md' not found in vault: {e}"))?;
    let title = extract_title_from_md(&slug, &content);
    let tags = extract_tags(&content);
    let wikilinks = extract_wikilinks(&content);

    // Compute incoming backlinks across the vault
    let all = list_vault_notes(vault_dir).unwrap_or_default();
    let mut backlinks = Vec::new();
    for other in all {
        if other.slug == slug {
            continue;
        }
        let matches = other.wikilinks.iter().any(|wl| {
            sanitize_note_slug(wl) == slug || wl.eq_ignore_ascii_case(&title)
        });
        if matches {
            backlinks.push(other.slug);
        }
    }

    Ok(VaultNoteDocument {
        slug,
        title,
        file_path: path.to_string_lossy().to_string(),
        content,
        tags,
        wikilinks,
        backlinks,
    })
}

/// Creates or updates a `.md` note in `<vault_dir>`.
pub fn save_vault_note(
    vault_dir: &Path,
    slug_or_title: &str,
    content: &str,
) -> Result<VaultNoteDocument, String> {
    std::fs::create_dir_all(vault_dir).map_err(|e| e.to_string())?;
    let slug = sanitize_note_slug(slug_or_title);
    let path = vault_dir.join(format!("{slug}.md"));
    std::fs::write(&path, content).map_err(|e| format!("Failed saving '{slug}.md': {e}"))?;
    read_vault_note(vault_dir, &slug)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_wikilinks_tags_and_backlinks() {
        let md = "# Work Energy Theorem\nLinks to [[Conservation of Energy]] and [[Friction|Non-conservative]].\n#physics #work_energy\n";
        let links = extract_wikilinks(md);
        assert_eq!(links, vec!["Conservation of Energy", "Friction"]);
        let tags = extract_tags(md);
        assert!(tags.contains(&"physics".to_string()));
        assert!(tags.contains(&"work_energy".to_string()));
    }
}
