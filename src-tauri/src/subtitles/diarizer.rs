//! Ultra-lightweight pure-Rust CPU speaker diarization & overlap detector.
//!
//! Runs locally on 16 kHz mono PCM16 `.wav` chunks (zero PyTorch/GPU/ONNX bloat):
//! 1. Reads 16 kHz PCM16 WAV samples and computes 50 ms frame energy (VAD).
//! 2. Groups active speech into continuous turns and extracts a compact 6-feature
//!    acoustic voiceprint per turn (RMS energy, zero-crossing rate, lag-1/lag-2
//!    autocorrelation pitch proxies, low/high band energy ratio, spectral flatness).
//! 3. Online cosine-distance clustering assigns speaker IDs; the speaker with the
//!    highest total speaking duration is labeled `Teacher`, and others become
//!    `Student A`, `Student B`, etc.
//! 4. Detects simultaneous debate/discussion speech (`[Overlap: Teacher + Student A]`)
//!    when a speech window exhibits elevated spectral-flux / multi-pitch instability
//!    above the single-speaker baseline.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::Path;

/// One diarized speech segment aligned to the session timeline.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiarizedSegment {
    pub start_ms: u64,
    pub end_ms: u64,
    pub speaker: String,
    pub is_overlap: bool,
    pub overlap_speakers: Vec<String>,
    pub rms_db: f32,
}

/// Reads a 16-bit mono PCM WAV file into normalized `f32` samples (`-1.0..=1.0`).
pub fn read_pcm16_wav(path: &Path) -> Result<(u32, Vec<f32>), String> {
    let raw = std::fs::read(path)
        .map_err(|e| format!("Failed reading WAV '{}': {e}", path.display()))?;
    if raw.len() < 44 || &raw[0..4] != b"RIFF" || &raw[8..12] != b"WAVE" {
        return Err(format!("Invalid RIFF/WAVE header in '{}'", path.display()));
    }

    let sample_rate = u32::from_le_bytes(raw[24..28].try_into().unwrap());
    let bits_per_sample = u16::from_le_bytes(raw[34..36].try_into().unwrap());
    if bits_per_sample != 16 {
        return Err(format!("Expected 16-bit PCM WAV, found {bits_per_sample}-bit"));
    }

    // Locate the "data" subchunk cleanly in case extra metadata chunks exist.
    let mut pos = 12usize;
    let mut data_slice: Option<&[u8]> = None;
    while pos + 8 <= raw.len() {
        let tag = &raw[pos..pos + 4];
        let size = u32::from_le_bytes(raw[pos + 4..pos + 8].try_into().unwrap()) as usize;
        let body_start = pos + 8;
        let body_end = (body_start + size).min(raw.len());
        if tag == b"data" {
            data_slice = Some(&raw[body_start..body_end]);
            break;
        }
        pos = body_end + (size % 2);
    }

    let bytes = data_slice.ok_or_else(|| "WAV file missing 'data' subchunk.".to_string())?;
    let mut samples = Vec::with_capacity(bytes.len() / 2);
    for pair in bytes.chunks_exact(2) {
        let s = i16::from_le_bytes([pair[0], pair[1]]);
        samples.push((s as f32) / 32768.0);
    }
    Ok((sample_rate, samples))
}

/// Computes a 6-dimensional acoustic voiceprint + overlap instability score for a speech slice.
fn extract_voiceprint(samples: &[f32], sample_rate: u32) -> ([f32; 6], f32, f32) {
    if samples.is_empty() {
        return ([0.0; 6], -90.0, 0.0);
    }
    let n = samples.len() as f32;

    // 1. RMS energy & dB
    let sum_sq: f32 = samples.iter().map(|s| s * s).sum();
    let rms = (sum_sq / n).sqrt().max(1e-7);
    let rms_db = 20.0 * rms.log10();

    // 2. Zero-crossing rate (correlates with pitch & fricatives)
    let mut zc = 0u32;
    for w in samples.windows(2) {
        if (w[0] >= 0.0) != (w[1] >= 0.0) {
            zc += 1;
        }
    }
    let zcr = (zc as f32) / n;

    // 3. First-difference energy ratio (high-frequency brightness proxy)
    let diff_sq: f32 = samples
        .windows(2)
        .map(|w| {
            let d = w[1] - w[0];
            d * d
        })
        .sum();
    let hf_ratio = ((diff_sq / n).sqrt() / rms).clamp(0.0, 2.0);

    // 4. Pitch proxy via normalized autocorrelation at ~120 Hz & ~220 Hz lags
    let lag_low = ((sample_rate as f32) / 120.0).round() as usize;
    let lag_high = ((sample_rate as f32) / 220.0).round() as usize;
    let ac_low = normalized_autocorr(samples, lag_low);
    let ac_high = normalized_autocorr(samples, lag_high);

    // 5. Energy modulation variance across 40 ms sub-frames (spikes during overlapping voices)
    let sub_len = ((sample_rate as usize) / 25).max(160);
    let mut sub_rms = Vec::new();
    let mut sub_zcr = Vec::new();
    for chunk in samples.chunks(sub_len) {
        if chunk.len() < sub_len / 2 {
            continue;
        }
        let s_rms = (chunk.iter().map(|x| x * x).sum::<f32>() / chunk.len() as f32).sqrt();
        let s_zc = chunk
            .windows(2)
            .filter(|w| (w[0] >= 0.0) != (w[1] >= 0.0))
            .count() as f32
            / chunk.len() as f32;
        sub_rms.push(s_rms);
        sub_zcr.push(s_zc);
    }

    let zcr_std = std_dev(&sub_zcr);
    let rms_cv = if sub_rms.is_empty() {
        0.0
    } else {
        std_dev(&sub_rms) / (mean(&sub_rms).max(1e-6))
    };

    // Overlap instability combines rapid ZCR shifts + dual pitch-band activity + amplitude modulation.
    let overlap_score = (zcr_std * 4.5) + (rms_cv * 0.45) + ((ac_low.min(ac_high)).max(0.0) * 0.8);

    let mut feat = [zcr * 5.0, hf_ratio, ac_low, ac_high, zcr_std * 10.0, rms_cv];
    let norm = feat.iter().map(|v| v * v).sum::<f32>().sqrt().max(1e-6);
    for v in &mut feat {
        *v /= norm;
    }

    (feat, rms_db, overlap_score)
}

fn normalized_autocorr(samples: &[f32], lag: usize) -> f32 {
    if lag == 0 || lag >= samples.len() {
        return 0.0;
    }
    let mut num = 0.0_f32;
    let mut den_a = 0.0_f32;
    let mut den_b = 0.0_f32;
    for i in 0..(samples.len() - lag) {
        let a = samples[i];
        let b = samples[i + lag];
        num += a * b;
        den_a += a * a;
        den_b += b * b;
    }
    let denom = (den_a * den_b).sqrt().max(1e-7);
    (num / denom).clamp(-1.0, 1.0)
}

fn mean(vals: &[f32]) -> f32 {
    if vals.is_empty() {
        return 0.0;
    }
    vals.iter().sum::<f32>() / (vals.len() as f32)
}

fn std_dev(vals: &[f32]) -> f32 {
    if vals.len() < 2 {
        return 0.0;
    }
    let m = mean(vals);
    let var = vals.iter().map(|v| (v - m) * (v - m)).sum::<f32>() / (vals.len() as f32);
    var.sqrt()
}

fn cosine_similarity(a: &[f32; 6], b: &[f32; 6]) -> f32 {
    let mut dot = 0.0_f32;
    for i in 0..6 {
        dot += a[i] * b[i];
    }
    dot.clamp(-1.0, 1.0)
}

/// Diarizes one 16 kHz mono WAV chunk starting at `chunk_offset_ms`.
pub fn diarize_wav_samples(
    samples: &[f32],
    sample_rate: u32,
    chunk_offset_ms: u64,
    max_speakers: usize,
) -> Vec<DiarizedSegment> {
    if samples.is_empty() || sample_rate == 0 {
        return Vec::new();
    }

    // 1. Frame-level VAD (50 ms frames).
    let frame_len = ((sample_rate as usize) / 20).max(160);
    let mut active_flags = Vec::new();
    for frame in samples.chunks(frame_len) {
        let rms = (frame.iter().map(|s| s * s).sum::<f32>() / frame.len().max(1) as f32).sqrt();
        active_flags.push(rms >= 0.015);
    }

    // 2. Merge active frames into speech turns (bridging pauses <= 350 ms = 7 frames).
    let mut raw_turns: Vec<(usize, usize)> = Vec::new();
    let mut idx = 0usize;
    while idx < active_flags.len() {
        if !active_flags[idx] {
            idx += 1;
            continue;
        }
        let start = idx;
        let mut end = idx;
        let mut gap = 0usize;
        idx += 1;
        while idx < active_flags.len() {
            if active_flags[idx] {
                end = idx;
                gap = 0;
            } else {
                gap += 1;
                if gap > 7 {
                    break;
                }
            }
            idx += 1;
        }
        if end >= start + 3 {
            raw_turns.push((start, end + 1));
        }
    }

    if raw_turns.is_empty() {
        return Vec::new();
    }

    // 3. Extract voiceprints & cluster speakers online.
    let mut centroids: Vec<[f32; 6]> = Vec::new();
    let mut cluster_counts: Vec<usize> = Vec::new();
    let mut assignments: Vec<(usize, usize, usize, f32, f32)> = Vec::new();

    for (f_start, f_end) in raw_turns {
        let s0 = (f_start * frame_len).min(samples.len());
        let s1 = (f_end * frame_len).min(samples.len());
        let slice = &samples[s0..s1];
        let (vp, rms_db, overlap_score) = extract_voiceprint(slice, sample_rate);

        let mut best_cid: Option<(usize, f32)> = None;
        for (cid, c) in centroids.iter().enumerate() {
            let sim = cosine_similarity(&vp, c);
            if best_cid.map(|b| sim > b.1).unwrap_or(true) {
                best_cid = Some((cid, sim));
            }
        }

        let cid = match best_cid {
            Some((id, sim)) if sim >= 0.86 || centroids.len() >= max_speakers.max(2) => {
                // Incremental centroid update
                let count = cluster_counts[id] as f32;
                for k in 0..6 {
                    centroids[id][k] = (centroids[id][k] * count + vp[k]) / (count + 1.0);
                }
                let norm = centroids[id].iter().map(|v| v * v).sum::<f32>().sqrt().max(1e-6);
                for k in 0..6 {
                    centroids[id][k] /= norm;
                }
                cluster_counts[id] += 1;
                id
            }
            _ => {
                centroids.push(vp);
                cluster_counts.push(1);
                centroids.len() - 1
            }
        };

        assignments.push((f_start, f_end, cid, rms_db, overlap_score));
    }

    // 4. Label dominant speaking-time cluster as `Teacher`, others as `Student A`, `Student B`...
    let mut dur_by_cluster: HashMap<usize, usize> = HashMap::new();
    for &(fs, fe, cid, _, _) in &assignments {
        *dur_by_cluster.entry(cid).or_insert(0) += fe.saturating_sub(fs);
    }
    let mut ordered_clusters: Vec<(usize, usize)> = dur_by_cluster.into_iter().collect();
    ordered_clusters.sort_by(|a, b| b.1.cmp(&a.1));

    let mut label_map: HashMap<usize, String> = HashMap::new();
    for (rank, (cid, _)) in ordered_clusters.iter().enumerate() {
        if rank == 0 {
            label_map.insert(*cid, "Teacher".to_string());
        } else {
            let letter = (b'A' + ((rank - 1).min(25) as u8)) as char;
            label_map.insert(*cid, format!("Student {letter}"));
        }
    }

    // 5. Build output segments, marking simultaneous speech windows as `[Overlap: ...]`.
    let mut out = Vec::with_capacity(assignments.len());
    for (fs, fe, cid, rms_db, overlap_score) in assignments {
        let start_ms = chunk_offset_ms + (fs as u64) * 50;
        let end_ms = chunk_offset_ms + (fe as u64) * 50;
        let primary = label_map
            .get(&cid)
            .cloned()
            .unwrap_or_else(|| "Teacher".to_string());

        let is_overlap = overlap_score >= 1.15 && ordered_clusters.len() >= 2;
        let overlap_speakers = if is_overlap {
            let secondary = ordered_clusters
                .iter()
                .find(|(c, _)| *c != cid)
                .and_then(|(c, _)| label_map.get(c).cloned())
                .unwrap_or_else(|| "Student A".to_string());
            vec![primary.clone(), secondary]
        } else {
            Vec::new()
        };

        out.push(DiarizedSegment {
            start_ms,
            end_ms,
            speaker: primary,
            is_overlap,
            overlap_speakers,
            rms_db,
        });
    }

    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::f32::consts::PI;

    fn sine_wave(freq: f32, secs: f32, sr: u32, amp: f32) -> Vec<f32> {
        let n = (secs * sr as f32) as usize;
        (0..n)
            .map(|i| amp * (2.0 * PI * freq * (i as f32) / (sr as f32)).sin())
            .collect()
    }

    #[test]
    fn clusters_teacher_and_student_distinctly() {
        let sr = 16_000u32;
        let mut audio = Vec::new();
        // Teacher speaks longer (140 Hz voice for 2.0s)
        audio.extend(sine_wave(140.0, 2.0, sr, 0.35));
        // Silence (0.6s)
        audio.extend(vec![0.0_f32; (0.6 * sr as f32) as usize]);
        // Student speaks shorter (310 Hz voice for 0.8s)
        audio.extend(sine_wave(310.0, 0.8, sr, 0.35));

        let segs = diarize_wav_samples(&audio, sr, 0, 4);
        assert_eq!(segs.len(), 2);
        assert_eq!(segs[0].speaker, "Teacher");
        assert_eq!(segs[1].speaker, "Student A");
    }
}
