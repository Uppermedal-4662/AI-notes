//! Dependency-free 16 kHz mono 16-bit PCM WAV writer and linear downsampler.
//!
//! Converts arbitrary OS loopback streams (e.g., 48 kHz stereo f32 from Windows WASAPI)
//! into compact 16 kHz mono PCM16 `.wav` chunks ready for Phase 4 Hinglish STT.

use std::fs::File;
use std::io::{BufWriter, Write};
use std::path::Path;

/// Standard speech-recognition target sample rate (16 kHz).
pub const TARGET_SAMPLE_RATE: u32 = 16_000;

/// Downmixes interleaved multi-channel f32 audio into mono i16 samples at `TARGET_SAMPLE_RATE`.
pub fn downmix_and_resample_f32(
    interleaved: &[f32],
    channels: usize,
    source_rate: u32,
) -> Vec<i16> {
    if interleaved.is_empty() || channels == 0 || source_rate == 0 {
        return Vec::new();
    }

    let frame_count = interleaved.len() / channels;
    if frame_count == 0 {
        return Vec::new();
    }

    // Step 1: Mix all channels to mono f32.
    let mut mono = Vec::with_capacity(frame_count);
    let inv_ch = 1.0_f32 / (channels as f32);
    for frame in interleaved.chunks_exact(channels) {
        let sum: f32 = frame.iter().copied().sum();
        mono.push((sum * inv_ch).clamp(-1.0, 1.0));
    }

    // Step 2: Fast path if already 16 kHz.
    if source_rate == TARGET_SAMPLE_RATE {
        return mono
            .into_iter()
            .map(|s| (s * i16::MAX as f32).round() as i16)
            .collect();
    }

    // Step 3: Linear interpolation resampler to 16 kHz (low CPU/RAM for 8 GB PC).
    let ratio = (source_rate as f64) / (TARGET_SAMPLE_RATE as f64);
    let out_len = ((mono.len() as f64) / ratio).floor().max(1.0) as usize;
    let mut out = Vec::with_capacity(out_len);

    for i in 0..out_len {
        let src_pos = (i as f64) * ratio;
        let idx = src_pos.floor() as usize;
        let frac = (src_pos - idx as f64) as f32;
        let s0 = mono[idx.min(mono.len() - 1)];
        let s1 = mono[(idx + 1).min(mono.len() - 1)];
        let sample = s0 + (s1 - s0) * frac;
        out.push((sample.clamp(-1.0, 1.0) * i16::MAX as f32).round() as i16);
    }

    out
}

/// Writes mono 16-bit PCM samples as a standard RIFF/WAVE file.
pub fn write_pcm16_wav(path: &Path, samples: &[i16], sample_rate: u32) -> Result<u64, String> {
    let data_bytes = (samples.len() as u64).saturating_mul(2);
    if data_bytes > (u32::MAX as u64 - 36) {
        return Err("WAV chunk exceeds 4 GiB RIFF size limit.".to_string());
    }

    let file = File::create(path)
        .map_err(|err| format!("Failed creating WAV '{}': {err}", path.display()))?;
    let mut w = BufWriter::new(file);

    let channels: u16 = 1;
    let bits_per_sample: u16 = 16;
    let byte_rate: u32 = sample_rate * (channels as u32) * (bits_per_sample as u32 / 8);
    let block_align: u16 = channels * (bits_per_sample / 8);
    let riff_size: u32 = 36 + (data_bytes as u32);

    // RIFF header (12 bytes)
    w.write_all(b"RIFF").map_err(|e| e.to_string())?;
    w.write_all(&riff_size.to_le_bytes()).map_err(|e| e.to_string())?;
    w.write_all(b"WAVE").map_err(|e| e.to_string())?;

    // fmt subchunk (24 bytes)
    w.write_all(b"fmt ").map_err(|e| e.to_string())?;
    w.write_all(&16u32.to_le_bytes()).map_err(|e| e.to_string())?;
    w.write_all(&1u16.to_le_bytes()).map_err(|e| e.to_string())?;
    w.write_all(&channels.to_le_bytes()).map_err(|e| e.to_string())?;
    w.write_all(&sample_rate.to_le_bytes()).map_err(|e| e.to_string())?;
    w.write_all(&byte_rate.to_le_bytes()).map_err(|e| e.to_string())?;
    w.write_all(&block_align.to_le_bytes()).map_err(|e| e.to_string())?;
    w.write_all(&bits_per_sample.to_le_bytes()).map_err(|e| e.to_string())?;

    // data subchunk header (8 bytes) + samples
    w.write_all(b"data").map_err(|e| e.to_string())?;
    w.write_all(&(data_bytes as u32).to_le_bytes()).map_err(|e| e.to_string())?;
    for &sample in samples {
        w.write_all(&sample.to_le_bytes()).map_err(|e| e.to_string())?;
    }
    w.flush().map_err(|e| e.to_string())?;

    Ok(44 + data_bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn downmixes_48khz_stereo_to_16khz_mono() {
        let mut stereo = Vec::with_capacity(48_000 * 2);
        for _ in 0..48_000 {
            stereo.push(0.5_f32);
            stereo.push(0.5_f32);
        }
        let mono = downmix_and_resample_f32(&stereo, 2, 48_000);
        assert_eq!(mono.len(), 16_000);
        assert!((mono[100] - 16384).abs() <= 2);
    }

    #[test]
    fn writes_valid_riff_wav_header() {
        let dir = std::env::temp_dir().join("autonotes_wav_test");
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("chunk_0001.wav");
        let samples = vec![0i16, 1000, -1000, 32767, -32768];

        let written = write_pcm16_wav(&path, &samples, TARGET_SAMPLE_RATE).unwrap();
        assert_eq!(written, 44 + 10);

        let raw = std::fs::read(&path).unwrap();
        assert_eq!(&raw[0..4], b"RIFF");
        assert_eq!(&raw[8..12], b"WAVE");
        assert_eq!(&raw[12..16], b"fmt ");
        assert_eq!(&raw[36..40], b"data");
        let rate = u32::from_le_bytes(raw[24..28].try_into().unwrap());
        assert_eq!(rate, 16_000);

        let _ = std::fs::remove_file(&path);
    }
}
