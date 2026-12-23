//! Phase 5 `.snote` Builder, Persistent Study Dictionary & Session Reader.

pub mod dictionary;
pub mod packager;
pub mod pdf_fallback;

use crate::base64_util::encode_base64;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::{Path, PathBuf};

/// One board page image read from a session dir for multimodal OpenRouter calls.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionPageImage {
    pub page_id: u32,
    pub file_name: String,
    pub data_url: String,
}

/// Complete session context bundle loaded by the Phase 5 AI pipeline.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionPipelineInput {
    pub session_dir: String,
    pub session_manifest: Option<Value>,
    pub page_timeline: Option<Value>,
    pub transcript_cues: Vec<Value>,
    pub subtitles_srt: String,
    pub page_images: Vec<SessionPageImage>,
}

/// Reads session metadata, page timeline, subtitles, and compressed WebP slides.
pub fn load_session_for_pipeline(session_dir: &Path) -> Result<SessionPipelineInput, String> {
    if !session_dir.is_dir() {
        return Err(format!("Session directory not found: '{}'", session_dir.display()));
    }

    let read_opt_json = |fname: &str| -> Option<Value> {
        let p = session_dir.join(fname);
        let raw = std::fs::read_to_string(p).ok()?;
        serde_json::from_str(&raw).ok()
    };

    let session_manifest = read_opt_json("session.json");
    let page_timeline = read_opt_json("page_timeline.json");

    let transcript_cues: Vec<Value> = read_opt_json("transcript.json")
        .and_then(|v| v.as_array().cloned())
        .unwrap_or_default();

    let subtitles_srt = std::fs::read_to_string(session_dir.join("subtitles.srt")).unwrap_or_default();

    let mut page_images = Vec::new();
    let pages_dir = session_dir.join("pages");
    if pages_dir.is_dir() {
        let mut files: Vec<PathBuf> = std::fs::read_dir(&pages_dir)
            .map_err(|e| e.to_string())?
            .filter_map(|e| e.ok().map(|x| x.path()))
            .filter(|p| p.is_file())
            .collect();
        files.sort();
        for (idx, p) in files.iter().enumerate() {
            if let Ok(bytes) = std::fs::read(p) {
                let fname = p
                    .file_name()
                    .map(|n| n.to_string_lossy().to_string())
                    .unwrap_or_else(|| format!("p{:02}.webp", idx + 1));
                let mime = if fname.to_ascii_lowercase().ends_with(".png") {
                    "image/png"
                } else {
                    "image/webp"
                };
                page_images.push(SessionPageImage {
                    page_id: (idx as u32) + 1,
                    file_name: fname,
                    data_url: format!("data:{mime};base64,{}", encode_base64(&bytes)),
                });
            }
        }
    }

    Ok(SessionPipelineInput {
        session_dir: session_dir.to_string_lossy().to_string(),
        session_manifest,
        page_timeline,
        transcript_cues,
        subtitles_srt,
        page_images,
    })
}
