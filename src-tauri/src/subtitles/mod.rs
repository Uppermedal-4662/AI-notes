//! Phase 4 Subtitle Engine:
//! - Page-timeline alignment (`page_timeline.json` -> `[p01]`, `[p02]`, ...)
//! - Multi-speaker + `[Overlap: Teacher + Student A]` cue formatting
//! - Standalone `.srt` and `.vtt` file writer in `<app_data>/subtitles/`
//!   AND `<session_dir>/subtitles.srt` + `<session_dir>/transcript.json`
//! - Pure-Rust SRT/VTT parser for the Live + Recorded Auto-Sync Subtitle Player.

pub mod diarizer;

use crate::detector::PageTimeline;
use diarizer::{diarize_wav_samples, read_pcm16_wav, DiarizedSegment};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

/// One structured transcript cue shared between STT, `.srt`/`.vtt`, and `.snote`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SubtitleCue {
    pub index: u32,
    pub start_ms: u64,
    pub end_ms: u64,
    pub page_id: u32,
    pub speaker: String,
    pub is_overlap: bool,
    #[serde(default)]
    pub overlap_speakers: Vec<String>,
    pub text: String,
    #[serde(default)]
    pub language: Option<String>,
}

/// Summary of saved standalone subtitle files.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExportedSubtitleResult {
    pub srt_path: String,
    pub vtt_path: String,
    pub transcript_json_path: Option<String>,
    pub cue_count: usize,
    pub overlap_count: usize,
    pub speaker_count: usize,
}

/// Lightweight entry for listing saved standalone `.srt` / `.vtt` files.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StandaloneSubtitleFile {
    pub file_name: String,
    pub file_path: String,
    pub format: String,
    pub size_bytes: u64,
}

/// Formats milliseconds as SRT timestamp `HH:MM:SS,mmm`.
pub fn format_srt_ts(ms: u64) -> String {
    let total_secs = ms / 1000;
    let millis = ms % 1000;
    let h = total_secs / 3600;
    let m = (total_secs % 3600) / 60;
    let s = total_secs % 60;
    format!("{h:02}:{m:02}:{s:02},{millis:03}")
}

/// Formats milliseconds as WebVTT timestamp `HH:MM:SS.mmm`.
pub fn format_vtt_ts(ms: u64) -> String {
    let total_secs = ms / 1000;
    let millis = ms % 1000;
    let h = total_secs / 3600;
    let m = (total_secs % 3600) / 60;
    let s = total_secs % 60;
    format!("{h:02}:{m:02}:{s:02}.{millis:03}")
}

/// Parses an SRT (`00:01:02,340`) or VTT (`00:01:02.340` or `01:02.340`) timestamp into ms.
pub fn parse_timestamp_ms(ts: &str) -> Option<u64> {
    let clean = ts.trim().replace(',', ".");
    let (hms, frac) = match clean.split_once('.') {
        Some((l, r)) => (l, r),
        None => (clean.as_str(), "0"),
    };
    let parts: Vec<u64> = hms.split(':').filter_map(|p| p.trim().parse().ok()).collect();
    let (h, m, s) = match parts.as_slice() {
        [m, s] => (0, *m, *s),
        [h, m, s] => (*h, *m, *s),
        _ => return None,
    };
    let ms_str = format!("{frac:0<3}");
    let ms: u64 = ms_str.chars().take(3).collect::<String>().parse().ok()?;
    Some(((h * 3600 + m * 60 + s) * 1000) + ms)
}

/// Formats the prefix tag `[p01] [Teacher]` or `[p02] [Overlap: Teacher + Student A]`.
pub fn format_cue_prefix(cue: &SubtitleCue) -> String {
    let page_tag = format!("[p{:02}]", cue.page_id.max(1));
    let speaker_tag = if cue.is_overlap && !cue.overlap_speakers.is_empty() {
        format!("[Overlap: {}]", cue.overlap_speakers.join(" + "))
    } else {
        format!("[{}]", cue.speaker)
    };
    format!("{page_tag} {speaker_tag}")
}

/// Renders structured cues to standard UTF-8 `.srt` format.
pub fn render_srt(cues: &[SubtitleCue]) -> String {
    let mut out = String::new();
    for (i, cue) in cues.iter().enumerate() {
        let idx = i + 1;
        out.push_str(&format!(
            "{idx}\n{} --> {}\n{} {}\n\n",
            format_srt_ts(cue.start_ms),
            format_srt_ts(cue.end_ms.max(cue.start_ms + 200)),
            format_cue_prefix(cue),
            cue.text.trim()
        ));
    }
    out
}

/// Renders structured cues to standard WebVTT (`.vtt`) format.
pub fn render_vtt(cues: &[SubtitleCue]) -> String {
    let mut out = String::from("WEBVTT\n\n");
    for cue in cues {
        out.push_str(&format!(
            "{} --> {}\n{} {}\n\n",
            format_vtt_ts(cue.start_ms),
            format_vtt_ts(cue.end_ms.max(cue.start_ms + 200)),
            format_cue_prefix(cue),
            cue.text.trim()
        ));
    }
    out
}

/// Parses `.srt` or `.vtt` text back into structured `SubtitleCue` items.
pub fn parse_subtitles(raw: &str) -> Vec<SubtitleCue> {
    let mut cues = Vec::new();
    let lines: Vec<&str> = raw.lines().collect();
    let mut i = 0usize;

    while i < lines.len() {
        let line = lines[i].trim();
        if !line.contains("-->") {
            i += 1;
            continue;
        }
        let Some((lhs, rhs)) = line.split_once("-->") else {
            i += 1;
            continue;
        };
        let Some(start_ms) = parse_timestamp_ms(lhs) else {
            i += 1;
            continue;
        };
        // Strip optional VTT cue settings after end timestamp.
        let rhs_clean = rhs.split_whitespace().next().unwrap_or("");
        let Some(end_ms) = parse_timestamp_ms(rhs_clean) else {
            i += 1;
            continue;
        };

        i += 1;
        let mut body_lines = Vec::new();
        while i < lines.len() && !lines[i].trim().is_empty() {
            body_lines.push(lines[i].trim());
            i += 1;
        }
        let full_text = body_lines.join(" ");
        let (page_id, speaker, is_overlap, overlap_speakers, clean_text) =
            parse_prefix_tags(&full_text);

        cues.push(SubtitleCue {
            index: (cues.len() as u32) + 1,
            start_ms,
            end_ms,
            page_id,
            speaker,
            is_overlap,
            overlap_speakers,
            text: clean_text,
            language: None,
        });
    }
    cues
}

fn parse_prefix_tags(text: &str) -> (u32, String, bool, Vec<String>, String) {
    let mut rest = text.trim();
    let mut page_id = 1u32;
    let mut speaker = "Teacher".to_string();
    let mut is_overlap = false;
    let mut overlap_speakers = Vec::new();

    // Parse optional `[pXX]` tag
    if let Some(after_p) = rest.strip_prefix("[p") {
        if let Some(close) = after_p.find(']') {
            if let Ok(num) = after_p[..close].parse::<u32>() {
                page_id = num.max(1);
                rest = after_p[close + 1..].trim_start();
            }
        }
    }

    // Parse optional `[Overlap: A + B]` or `[Speaker]` tag
    if let Some(after_b) = rest.strip_prefix('[') {
        if let Some(close) = after_b.find(']') {
            let inside = after_b[..close].trim();
            if let Some(ov) = inside.strip_prefix("Overlap:") {
                is_overlap = true;
                overlap_speakers = ov
                    .split('+')
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .collect();
                speaker = overlap_speakers
                    .first()
                    .cloned()
                    .unwrap_or_else(|| "Teacher".to_string());
            } else if !inside.is_empty() {
                speaker = inside.to_string();
            }
            rest = after_b[close + 1..].trim_start();
        }
    }

    (page_id, speaker, is_overlap, overlap_speakers, rest.to_string())
}

/// Aligns cues against Phase 3's `page_timeline.json` so every subtitle line
/// carries the exact active `page_id` (including revisit spans).
pub fn align_cues_with_page_timeline(cues: &mut [SubtitleCue], timeline: &PageTimeline) {
    for cue in cues.iter_mut() {
        let mid_ms = (cue.start_ms + cue.end_ms) / 2;
        if let Some(span) = timeline
            .spans
            .iter()
            .find(|sp| mid_ms >= sp.start_ms && mid_ms <= sp.end_ms)
        {
            cue.page_id = span.page_id;
        } else if let Some(last) = timeline.spans.iter().rfind(|sp| sp.start_ms <= mid_ms) {
            cue.page_id = last.page_id;
        }
    }
}

/// Runs local CPU diarization across all `audio/chunk_*.wav` files in a session directory.
pub fn diarize_session_audio_dir(
    session_dir: &Path,
    chunk_seconds: u64,
) -> Result<Vec<DiarizedSegment>, String> {
    let audio_dir = session_dir.join("audio");
    if !audio_dir.is_dir() {
        return Err(format!("No audio/ folder found in '{}'.", session_dir.display()));
    }

    let mut wavs: Vec<PathBuf> = std::fs::read_dir(&audio_dir)
        .map_err(|e| format!("Failed listing audio/: {e}"))?
        .filter_map(|e| e.ok().map(|x| x.path()))
        .filter(|p| {
            p.extension()
                .and_then(|e| e.to_str())
                .map(|ext| ext.eq_ignore_ascii_case("wav"))
                .unwrap_or(false)
        })
        .collect();
    wavs.sort();

    let mut all_segments = Vec::new();
    for (idx, wav) in wavs.iter().enumerate() {
        let (sr, samples) = read_pcm16_wav(wav)?;
        let offset_ms = (idx as u64) * chunk_seconds * 1000;
        let mut segs = diarize_wav_samples(&samples, sr, offset_ms, 5);
        all_segments.append(&mut segs);
    }

    Ok(all_segments)
}

/// Saves standalone `.srt` and `.vtt` into `<subtitles_dir>` (and optionally into `<session_dir>`).
pub fn export_subtitles(
    subtitles_dir: &Path,
    session_dir: Option<&Path>,
    base_name: &str,
    mut cues: Vec<SubtitleCue>,
) -> Result<ExportedSubtitleResult, String> {
    std::fs::create_dir_all(subtitles_dir)
        .map_err(|e| format!("Failed creating subtitles dir: {e}"))?;

    // If session has Phase 3 `page_timeline.json`, align cues automatically.
    if let Some(sdir) = session_dir {
        let tl_path = sdir.join("page_timeline.json");
        if tl_path.is_file() {
            if let Ok(raw) = std::fs::read_to_string(&tl_path) {
                if let Ok(tl) = serde_json::from_str::<PageTimeline>(&raw) {
                    align_cues_with_page_timeline(&mut cues, &tl);
                }
            }
        }
    }

    let safe_base: String = base_name
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
        .collect();
    let stem = if safe_base.is_empty() { "lecture" } else { safe_base.as_str() };

    let srt_text = render_srt(&cues);
    let vtt_text = render_vtt(&cues);

    let srt_path = subtitles_dir.join(format!("{stem}.srt"));
    let vtt_path = subtitles_dir.join(format!("{stem}.vtt"));
    std::fs::write(&srt_path, &srt_text)
        .map_err(|e| format!("Failed writing standalone SRT: {e}"))?;
    std::fs::write(&vtt_path, &vtt_text)
        .map_err(|e| format!("Failed writing standalone VTT: {e}"))?;

    let mut transcript_json_path = None;
    if let Some(sdir) = session_dir {
        let _ = std::fs::write(sdir.join("subtitles.srt"), &srt_text);
        let _ = std::fs::write(sdir.join("subtitles.vtt"), &vtt_text);
        let tpath = sdir.join("transcript.json");
        let tjson = serde_json::to_string_pretty(&cues)
            .map_err(|e| format!("Failed serializing transcript.json: {e}"))?;
        std::fs::write(&tpath, tjson)
            .map_err(|e| format!("Failed writing transcript.json: {e}"))?;
        transcript_json_path = Some(tpath.to_string_lossy().to_string());
    }

    let overlap_count = cues.iter().filter(|c| c.is_overlap).count();
    let mut speakers = std::collections::BTreeSet::new();
    for c in &cues {
        speakers.insert(c.speaker.clone());
        for os in &c.overlap_speakers {
            speakers.insert(os.clone());
        }
    }

    Ok(ExportedSubtitleResult {
        srt_path: srt_path.to_string_lossy().to_string(),
        vtt_path: vtt_path.to_string_lossy().to_string(),
        transcript_json_path,
        cue_count: cues.len(),
        overlap_count,
        speaker_count: speakers.len(),
    })
}

/// Lists all standalone `.srt` and `.vtt` files saved in `<subtitles_dir>`.
pub fn list_standalone_subtitles(subtitles_dir: &Path) -> Result<Vec<StandaloneSubtitleFile>, String> {
    if !subtitles_dir.is_dir() {
        return Ok(Vec::new());
    }
    let mut items = Vec::new();
    for entry in std::fs::read_dir(subtitles_dir).map_err(|e| e.to_string())? {
        let Ok(ent) = entry else { continue };
        let path = ent.path();
        if !path.is_file() {
            continue;
        }
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if ext != "srt" && ext != "vtt" {
            continue;
        }
        let size = ent.metadata().map(|m| m.len()).unwrap_or(0);
        items.push(StandaloneSubtitleFile {
            file_name: path
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_default(),
            file_path: path.to_string_lossy().to_string(),
            format: ext,
            size_bytes: size,
        });
    }
    items.sort_by(|a, b| b.file_name.cmp(&a.file_name));
    Ok(items)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trips_srt_and_vtt_with_overlap_and_page_tags() {
        let cues = vec![
            SubtitleCue {
                index: 1,
                start_ms: 1200,
                end_ms: 4850,
                page_id: 2,
                speaker: "Teacher".into(),
                is_overlap: false,
                overlap_speakers: vec![],
                text: "Dekho work energy theorem mein net work equals delta K.".into(),
                language: Some("hi-en".into()),
            },
            SubtitleCue {
                index: 2,
                start_ms: 5000,
                end_ms: 7400,
                page_id: 2,
                speaker: "Teacher".into(),
                is_overlap: true,
                overlap_speakers: vec!["Teacher".into(), "Student A".into()],
                text: "Sir friction bhi count hoga? Haan all forces!".into(),
                language: Some("hi-en".into()),
            },
        ];

        let srt = render_srt(&cues);
        assert!(srt.contains("[p02] [Teacher]"));
        assert!(srt.contains("[p02] [Overlap: Teacher + Student A]"));

        let parsed_srt = parse_subtitles(&srt);
        assert_eq!(parsed_srt.len(), 2);
        assert_eq!(parsed_srt[0].page_id, 2);
        assert_eq!(parsed_srt[0].start_ms, 1200);
        assert!(parsed_srt[1].is_overlap);
        assert_eq!(parsed_srt[1].overlap_speakers, vec!["Teacher", "Student A"]);

        let vtt = render_vtt(&cues);
        assert!(vtt.starts_with("WEBVTT"));
        let parsed_vtt = parse_subtitles(&vtt);
        assert_eq!(parsed_vtt.len(), 2);
    }
}
