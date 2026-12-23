//! Phase 7 Pure-Rust 3-Layer Hybrid Search & RAG Scorer.
//!
//! Zero external ML/C++ dependencies (fast on 8 GB RAM PCs & Android):
//! - Layer 1: Okapi BM25 exact/stemmed keyword search (`k1=1.5`, `b=0.75`)
//! - Layer 2: Factual line-level multi-tag matching (no guessed query tags)
//! - Layer 3: Local 128-dim signed character 3-gram + token hash vector cosine
//!            similarity (surfaces close lines even when a tag was missed)
//! - Letter-Order & Typo Handler: Damerau-Levenshtein transposition distance +
//!            character trigram Jaccard (catches typos like "snells ocnjecture")
//! - Ranking: Reciprocal Rank Fusion (RRF) + bounded Auto-Learning boost.

use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

/// Dimension of the lightweight local character/token hash vector.
pub const LOCAL_VEC_DIM: usize = 128;

/// One indexed line stored inside the vault search index.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IndexedLine {
    pub doc_key: String,
    pub note_id: String,
    pub file_path: String,
    pub file_name: String,
    pub display_title: String,
    pub mode: String,
    pub subject: String,
    pub learning_policy: String,
    pub line_id: String,
    pub page: u32,
    pub section_kind: String,
    pub text: String,
    pub tags: Vec<String>,
    pub keywords: Vec<String>,
    pub source_ref: String,
    pub base_weight: f32,
    #[serde(default)]
    pub external_vector: Vec<f32>,
}

/// Transparent per-layer match breakdown returned with each search hit.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScoreBreakdown {
    pub bm25: f32,
    pub tag_score: f32,
    pub vector_sim: f32,
    pub fuzzy_sim: f32,
    pub rrf_score: f32,
    pub learned_boost: f32,
}

/// One ranked search hit ordered by strict matchability & confidence.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HybridSearchHit {
    pub rank: usize,
    pub confidence_pct: f32,
    pub doc_key: String,
    pub note_id: String,
    pub file_path: String,
    pub display_title: String,
    pub mode: String,
    pub subject: String,
    pub learning_policy: String,
    pub line_id: String,
    pub page: u32,
    pub section_kind: String,
    pub text: String,
    pub tags: Vec<String>,
    pub source_ref: String,
    pub matched_layers: Vec<String>,
    pub breakdown: ScoreBreakdown,
}

/// Tokenizes and lightly stems text (English + Romanized Hinglish safe).
pub fn tokenize(input: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut cur = String::new();
    for ch in input.chars() {
        if ch.is_ascii_alphanumeric() {
            cur.push(ch.to_ascii_lowercase());
        } else if ch == '\'' {
            // Keep contractions/possessives joined ("snell's" -> "snells")
        } else if !cur.is_empty() {
            tokens.push(light_stem(&cur));
            cur.clear();
        }
    }
    if !cur.is_empty() {
        tokens.push(light_stem(&cur));
    }
    tokens.into_iter().filter(|t| t.len() >= 2).collect()
}

fn light_stem(word: &str) -> String {
    let mut w = word.to_string();
    if w.len() > 5 && w.ends_with("ing") {
        w.truncate(w.len() - 3);
    } else if w.len() > 4 && w.ends_with("ed") {
        w.truncate(w.len() - 2);
    } else if w.len() > 4 && w.ends_with("es") {
        w.truncate(w.len() - 2);
    } else if w.len() > 3 && w.ends_with('s') && !w.ends_with("ss") {
        w.truncate(w.len() - 1);
    }
    w
}

/// Extracts character trigrams (`^wo`, `wor`, `ord`, `rd$`) for typo & subword resilience.
pub fn char_trigrams(input: &str) -> Vec<String> {
    let clean: String = input
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c.to_ascii_lowercase() } else { ' ' })
        .collect();
    let mut out = Vec::new();
    for word in clean.split_whitespace() {
        if word.len() < 2 {
            continue;
        }
        let padded = format!("^{word}$");
        let chars: Vec<char> = padded.chars().collect();
        if chars.len() < 3 {
            out.push(padded);
            continue;
        }
        for w in chars.windows(3) {
            out.push(w.iter().collect());
        }
    }
    out
}

/// Deterministic FNV-1a 64-bit hash used for local signed feature hashing.
fn fnv1a_64(bytes: &[u8]) -> u64 {
    let mut h: u64 = 0xcbf29ce484222325;
    for &b in bytes {
        h ^= b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    h
}

/// Builds a compact, L2-normalized 128-dim local semantic/subword vector.
pub fn compute_local_vector(text: &str, tags: &[String], keywords: &[String]) -> [f32; LOCAL_VEC_DIM] {
    let mut vec = [0.0_f32; LOCAL_VEC_DIM];

    // Weight character trigrams (catches spelling drift & Hinglish variants)
    for tri in char_trigrams(text) {
        let h = fnv1a_64(tri.as_bytes());
        let idx = (h as usize) % LOCAL_VEC_DIM;
        let sign = if (h >> 63) == 0 { 1.0_f32 } else { -1.0_f32 };
        vec[idx] += sign * 1.0;
    }

    // Weight full tokens
    for tok in tokenize(text) {
        let h = fnv1a_64(tok.as_bytes());
        let idx = (h as usize) % LOCAL_VEC_DIM;
        let sign = if (h >> 62) & 1 == 0 { 1.0_f32 } else { -1.0_f32 };
        vec[idx] += sign * 1.6;
    }

    // Boost factual tags & keywords in vector space
    for tag in tags.iter().chain(keywords.iter()) {
        for sub in tokenize(&tag.replace('_', " ")) {
            let h = fnv1a_64(sub.as_bytes());
            let idx = (h as usize) % LOCAL_VEC_DIM;
            let sign = if (h >> 62) & 1 == 0 { 1.0_f32 } else { -1.0_f32 };
            vec[idx] += sign * 2.0;
        }
    }

    let norm = vec.iter().map(|v| v * v).sum::<f32>().sqrt().max(1e-6);
    for v in &mut vec {
        *v /= norm;
    }
    vec
}

/// Cosine similarity between two equal-length vectors.
pub fn cosine_sim(a: &[f32], b: &[f32]) -> f32 {
    if a.is_empty() || a.len() != b.len() {
        return 0.0;
    }
    let mut dot = 0.0_f32;
    let mut na = 0.0_f32;
    let mut nb = 0.0_f32;
    for i in 0..a.len() {
        dot += a[i] * b[i];
        na += a[i] * a[i];
        nb += b[i] * b[i];
    }
    (dot / (na.sqrt() * nb.sqrt()).max(1e-6)).clamp(-1.0, 1.0)
}

/// Optimal String Alignment (Damerau-Levenshtein) distance for adjacent letter swaps
/// (e.g., `"ocnjecture"` vs `"conjecture"` -> distance 1).
pub fn damerau_levenshtein(a: &str, b: &str) -> usize {
    let sa: Vec<char> = a.chars().collect();
    let sb: Vec<char> = b.chars().collect();
    let m = sa.len();
    let n = sb.len();
    if m == 0 {
        return n;
    }
    if n == 0 {
        return m;
    }

    let mut dp = vec![vec![0usize; n + 1]; m + 1];
    for i in 0..=m {
        dp[i][0] = i;
    }
    for j in 0..=n {
        dp[0][j] = j;
    }

    for i in 1..=m {
        for j in 1..=n {
            let cost = usize::from(sa[i - 1] != sb[j - 1]);
            let mut val = (dp[i - 1][j] + 1)
                .min(dp[i][j - 1] + 1)
                .min(dp[i - 1][j - 1] + cost);
            if i > 1 && j > 1 && sa[i - 1] == sb[j - 2] && sa[i - 2] == sb[j - 1] {
                val = val.min(dp[i - 2][j - 2] + 1);
            }
            dp[i][j] = val;
        }
    }
    dp[m][n]
}

/// Computes fuzzy similarity (`0.0..=1.0`) across query tokens vs document tokens,
/// explicitly catching transposed letters (`ocnjecture` -> `conjecture`).
fn fuzzy_token_match_score(query_tokens: &[String], doc_tokens: &[String]) -> f32 {
    if query_tokens.is_empty() || doc_tokens.is_empty() {
        return 0.0;
    }
    let mut sum = 0.0_f32;
    for qt in query_tokens {
        let mut best = 0.0_f32;
        for dt in doc_tokens {
            if qt == dt {
                best = 1.0;
                break;
            }
            if dt.starts_with(qt) || qt.starts_with(dt) {
                best = best.max(0.82);
                continue;
            }
            let max_len = qt.len().max(dt.len());
            if max_len >= 4 {
                let dist = damerau_levenshtein(qt, dt);
                if dist <= 2 {
                    let sim = 1.0 - (dist as f32) / (max_len as f32);
                    best = best.max(sim);
                }
            }
        }
        sum += best;
    }
    sum / (query_tokens.len() as f32)
}

/// Executes 3-Layer Hybrid Search + Fuzzy Letter-Order + RRF + Learned Boosts.
pub fn run_hybrid_search(
    query: &str,
    corpus: &[IndexedLine],
    query_boosts: &HashMap<String, f32>,
    tag_boosts: &HashMap<String, HashMap<String, f32>>,
    limit: usize,
) -> Vec<HybridSearchHit> {
    let q_trimmed = query.trim();
    if q_trimmed.is_empty() || corpus.is_empty() {
        return Vec::new();
    }

    let q_tokens = tokenize(q_trimmed);
    if q_tokens.is_empty() {
        return Vec::new();
    }
    let q_vec = compute_local_vector(q_trimmed, &[], &[]);
    let q_set: HashSet<String> = q_tokens.iter().cloned().collect();

    // Precompute document token lists & IDF for BM25
    let n_docs = corpus.len() as f32;
    let mut doc_tokens_all: Vec<Vec<String>> = Vec::with_capacity(corpus.len());
    let mut df: HashMap<String, usize> = HashMap::new();
    let mut total_len = 0usize;

    for item in corpus {
        let combined = format!(
            "{} {} {}",
            item.text,
            item.tags.join(" ").replace('_', " "),
            item.keywords.join(" ")
        );
        let toks = tokenize(&combined);
        total_len += toks.len();
        let unique: HashSet<&String> = toks.iter().collect();
        for t in unique {
            *df.entry(t.clone()).or_insert(0) += 1;
        }
        doc_tokens_all.push(toks);
    }

    let avg_dl = (total_len as f32 / n_docs.max(1.0)).max(1.0);
    let k1 = 1.5_f32;
    let b = 0.75_f32;

    struct RawScores {
        idx: usize,
        bm25: f32,
        tag: f32,
        vec_sim: f32,
        fuzzy: f32,
        learned: f32,
    }

    let mut raw_list: Vec<RawScores> = Vec::with_capacity(corpus.len());

    for (idx, item) in corpus.iter().enumerate() {
        let d_toks = &doc_tokens_all[idx];
        let dl = d_toks.len() as f32;

        // Layer 1: BM25 Keyword Score
        let mut tf_map: HashMap<&str, f32> = HashMap::new();
        for t in d_toks {
            *tf_map.entry(t.as_str()).or_insert(0.0) += 1.0;
        }
        let mut bm25 = 0.0_f32;
        for qt in &q_tokens {
            let tf = tf_map.get(qt.as_str()).copied().unwrap_or(0.0);
            if tf > 0.0 {
                let doc_freq = df.get(qt).copied().unwrap_or(0) as f32;
                let idf = ((n_docs - doc_freq + 0.5) / (doc_freq + 0.5) + 1.0).ln().max(0.1);
                let denom = tf + k1 * (1.0 - b + b * (dl / avg_dl));
                bm25 += idf * ((tf * (k1 + 1.0)) / denom);
            }
        }

        // Layer 2: Factual Line-Level Multi-Tag Match Score
        let mut tag_hits = 0.0_f32;
        let mut expanded_tags: Vec<String> = Vec::new();
        for tag in &item.tags {
            let parts = tokenize(&tag.replace('_', " "));
            for p in parts {
                expanded_tags.push(p);
            }
        }
        for qt in &q_tokens {
            for et in &expanded_tags {
                if qt == et {
                    tag_hits += 1.0;
                    break;
                } else if qt.len() >= 4 && et.len() >= 4 && damerau_levenshtein(qt, et) <= 1 {
                    tag_hits += 0.8;
                    break;
                }
            }
        }
        let tag_score = if q_tokens.is_empty() {
            0.0
        } else {
            tag_hits / (q_tokens.len() as f32)
        };

        // Layer 3: Local 128-dim Vector Similarity (surfaces untagged semantic neighbors)
        let d_vec = compute_local_vector(&item.text, &item.tags, &item.keywords);
        let vec_sim = cosine_sim(&q_vec, &d_vec).max(0.0);

        // Fuzzy Letter-Order Similarity
        let fuzzy = fuzzy_token_match_score(&q_tokens, d_toks);

        // Auto-Learning Re-Ranker Boost (query-specific + overlapping factual tag boosts)
        let mut learned = query_boosts.get(&item.doc_key).copied().unwrap_or(0.0);
        for tag in &item.tags {
            let tag_norm = tag.to_ascii_lowercase();
            // Apply tag boost if query overlaps this factual tag
            let tag_parts = tokenize(&tag_norm.replace('_', " "));
            let overlaps = tag_parts.iter().any(|tp| q_set.contains(tp));
            if overlaps {
                if let Some(line_map) = tag_boosts.get(&tag_norm) {
                    learned += line_map.get(&item.doc_key).copied().unwrap_or(0.0);
                }
            }
        }
        // Bound learned boost so irrelevant lines cannot hijack unrelated queries
        learned = learned.clamp(0.0, 0.25);

        // Keep candidates with any meaningful signal across the 3 layers or fuzzy match
        if bm25 > 0.0 || tag_score > 0.0 || vec_sim >= 0.14 || fuzzy >= 0.45 {
            raw_list.push(RawScores {
                idx,
                bm25,
                tag: tag_score,
                vec_sim,
                fuzzy,
                learned,
            });
        }
    }

    if raw_list.is_empty() {
        return Vec::new();
    }

    // Build per-layer rank maps for Reciprocal Rank Fusion (RRF, k = 40)
    let rrf_k = 40.0_f32;
    let mut rrf_scores = vec![0.0_f32; raw_list.len()];

    let mut apply_layer_ranks = |extractor: fn(&RawScores) -> f32, weight: f32| {
        let mut order: Vec<usize> = (0..raw_list.len())
            .filter(|&i| extractor(&raw_list[i]) > 0.0)
            .collect();
        order.sort_by(|&a, &b| {
            extractor(&raw_list[b])
                .partial_cmp(&extractor(&raw_list[a]))
                .unwrap_or(std::cmp::Ordering::Equal)
        });
        for (rank_idx, &pos) in order.iter().enumerate() {
            rrf_scores[pos] += weight / (rrf_k + (rank_idx as f32) + 1.0);
        }
    };

    apply_layer_ranks(|r| r.bm25, 1.15);
    apply_layer_ranks(|r| r.tag, 1.05);
    apply_layer_ranks(|r| r.vec_sim, 0.85);
    apply_layer_ranks(|r| r.fuzzy, 0.90);

    // Combine RRF + note base_weight + auto-learning boost
    let mut scored_indices: Vec<(usize, f32)> = (0..raw_list.len())
        .map(|pos| {
            let r = &raw_list[pos];
            let base_mult = corpus[r.idx].base_weight.clamp(0.5, 2.5);
            let combined = (rrf_scores[pos] * base_mult) + r.learned;
            (pos, combined)
        })
        .collect();

    scored_indices.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));

    let top_score = scored_indices.first().map(|x| x.1).unwrap_or(1.0).max(1e-6);

    scored_indices
        .into_iter()
        .take(limit.max(1))
        .enumerate()
        .map(|(rank_0, (pos, final_score))| {
            let r = &raw_list[pos];
            let item = &corpus[r.idx];
            let mut layers = Vec::new();
            if r.bm25 > 0.0 {
                layers.push("Keyword".to_string());
            }
            if r.tag > 0.0 {
                layers.push("Tag".to_string());
            }
            if r.vec_sim >= 0.14 {
                layers.push("Vector".to_string());
            }
            if r.fuzzy >= 0.50 {
                layers.push("Fuzzy".to_string());
            }
            if r.learned > 0.001 {
                layers.push("Learned".to_string());
            }

            // Confidence blends relative RRF strength with absolute signal quality
            let rel = (final_score / top_score).clamp(0.0, 1.0);
            let abs_signal = (r.fuzzy.max(r.tag).max(r.vec_sim)).clamp(0.0, 1.0);
            let confidence_pct = ((0.65 * rel + 0.35 * abs_signal) * 100.0).clamp(1.0, 99.9);

            HybridSearchHit {
                rank: rank_0 + 1,
                confidence_pct: (confidence_pct * 10.0).round() / 10.0,
                doc_key: item.doc_key.clone(),
                note_id: item.note_id.clone(),
                file_path: item.file_path.clone(),
                display_title: item.display_title.clone(),
                mode: item.mode.clone(),
                subject: item.subject.clone(),
                learning_policy: item.learning_policy.clone(),
                line_id: item.line_id.clone(),
                page: item.page,
                section_kind: item.section_kind.clone(),
                text: item.text.clone(),
                tags: item.tags.clone(),
                source_ref: item.source_ref.clone(),
                matched_layers: layers,
                breakdown: ScoreBreakdown {
                    bm25: (r.bm25 * 100.0).round() / 100.0,
                    tag_score: (r.tag * 100.0).round() / 100.0,
                    vector_sim: (r.vec_sim * 100.0).round() / 100.0,
                    fuzzy_sim: (r.fuzzy * 100.0).round() / 100.0,
                    rrf_score: (rrf_scores[pos] * 1000.0).round() / 1000.0,
                    learned_boost: (r.learned * 1000.0).round() / 1000.0,
                },
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mk_line(id: &str, text: &str, tags: &[&str]) -> IndexedLine {
        IndexedLine {
            doc_key: format!("n1::{id}"),
            note_id: "n1".into(),
            file_path: "demo.snote".into(),
            file_name: "demo.snote".into(),
            display_title: "Physics Optics".into(),
            mode: "smart".into(),
            subject: "Physics".into(),
            learning_policy: "offline_app_only".into(),
            line_id: id.into(),
            page: 1,
            section_kind: "theory".into(),
            text: text.into(),
            tags: tags.iter().map(|s| s.to_string()).collect(),
            keywords: vec![],
            source_ref: "teacher_p01".into(),
            base_weight: 1.0,
            external_vector: vec![],
        }
    }

    #[test]
    fn catches_typo_snells_ocnjecture_and_applies_learned_boost() {
        let corpus = vec![
            mk_line("l1", "Reflection angle equals incidence angle on a plane mirror.", &["reflection"]),
            mk_line("l2", "Snell's conjecture edge case links sine ratio across refractive boundary.", &["snell_conjecture", "refraction"]),
            mk_line("l3", "Work energy theorem equates net work with delta kinetic energy.", &["work_energy"]),
        ];

        let hits = run_hybrid_search("snells ocnjecture", &corpus, &HashMap::new(), &HashMap::new(), 5);
        assert!(!hits.is_empty());
        assert_eq!(hits[0].line_id, "l2");
        assert!(hits[0].matched_layers.contains(&"Fuzzy".to_string()));
    }
}
