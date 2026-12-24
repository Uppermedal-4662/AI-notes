//! Windows OS-level screen & audio loopback capture backend.
//!
//! - Screen: `xcap` (Windows Graphics Capture / DXGI) supporting specific browser
//!   window capture or monitor capture at 1 fps.
//! - Audio: `cpal` WASAPI loopback on the default output device (works with no
//!   microphone, speaker-only PCs), downmixed & resampled to 16 kHz mono WAV chunks.
//! - Respects independent `pause_video` and `pause_audio` atomic flags in real time.

#![cfg(target_os = "windows")]

use super::wav_writer::{downmix_and_resample_f32, write_pcm16_wav, TARGET_SAMPLE_RATE};
use super::{append_event, CaptureControlFlags, CaptureCounters, CaptureTarget};
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::SampleFormat;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};
use xcap::{Monitor, Window};

/// Active Windows capture worker threads.
pub struct PlatformCaptureHandle {
    video_thread: Option<JoinHandle<()>>,
    audio_thread: Option<JoinHandle<()>>,
}

impl PlatformCaptureHandle {
    /// Signals workers to exit and waits for clean flush of the last WAV chunk.
    pub fn stop_and_join(mut self, stop_flag: &AtomicBool) {
        stop_flag.store(true, Ordering::SeqCst);
        if let Some(h) = self.video_thread.take() {
            let _ = h.join();
        }
        if let Some(h) = self.audio_thread.take() {
            let _ = h.join();
        }
    }
}

/// Enumerates available monitors and non-minimized windows on Windows.
pub fn list_targets() -> Vec<CaptureTarget> {
    let mut targets = Vec::new();

    if let Ok(monitors) = Monitor::all() {
        for (idx, m) in monitors.into_iter().enumerate() {
            let name = m
                .friendly_name()
                .or_else(|_| m.name())
                .unwrap_or_else(|_| format!("Monitor {}", idx + 1));
            let is_primary = m.is_primary().unwrap_or(false);
            let w = m.width().unwrap_or(0);
            let h = m.height().unwrap_or(0);
            targets.push(CaptureTarget {
                id: format!("monitor:{idx}"),
                kind: "monitor".to_string(),
                label: if is_primary {
                    format!("{name} (Primary {w}x{h})")
                } else {
                    format!("{name} ({w}x{h})")
                },
            });
        }
    }

    if let Ok(windows) = Window::all() {
        for win in windows {
            if win.is_minimized().unwrap_or(true) {
                continue;
            }
            let title = win.title().unwrap_or_default();
            if title.trim().is_empty() {
                continue;
            }
            let id = win.id().unwrap_or(0);
            let w = win.width().unwrap_or(0);
            let h = win.height().unwrap_or(0);
            if w < 120 || h < 120 {
                continue;
            }
            targets.push(CaptureTarget {
                id: format!("window:{id}"),
                kind: "window".to_string(),
                label: format!("{title} ({w}x{h})"),
            });
        }
    }

    targets
}

/// Spawns the 1 fps screen capture thread and WASAPI loopback audio chunk thread.
pub fn start_capture(
    session_dir: PathBuf,
    target_id: String,
    chunk_seconds: u32,
    flags: Arc<CaptureControlFlags>,
    counters: Arc<CaptureCounters>,
) -> Result<PlatformCaptureHandle, String> {
    let frames_dir = session_dir.join("frames");
    let audio_dir = session_dir.join("audio");
    let events_path = session_dir.join("events.jsonl");

    // 1. Video capture thread (1 fps, skips when pause_video is true).
    let v_flags = Arc::clone(&flags);
    let v_counters = Arc::clone(&counters);
    let v_events = events_path.clone();
    let v_target = target_id.clone();

    let video_thread = thread::Builder::new()
        .name("autonotes-win-video".to_string())
        .spawn(move || {
            let started = Instant::now();
            while !v_flags.stop.load(Ordering::SeqCst) {
                let tick_start = Instant::now();

                if !v_flags.pause_video.load(Ordering::SeqCst) {
                    let elapsed_ms = started.elapsed().as_millis() as u64;
                    match capture_target_frame(&v_target) {
                    Err(err_msg) => {
                        v_flags.set_error(&format!("Screen capture error: {err_msg}"));
                    }
                    Ok(img) => {
                        let idx = v_counters.frames_saved.fetch_add(1, Ordering::SeqCst) + 1;
                        let fname = format!("f_{idx:06}_t{elapsed_ms:09}.jpg");
                        let out = frames_dir.join(&fname);
                        if save_compressed_jpeg(&img, &out, 1280, 82).is_ok() {
                            v_flags.clear_error();
                            let _ = append_event(
                                &v_events,
                                "frame_saved",
                                serde_json::json!({
                                    "index": idx,
                                    "elapsed_ms": elapsed_ms,
                                    "file": format!("frames/{fname}"),
                                }),
                            );
                        }
                    }
                    }
                }

                // Maintain 1 fps cadence while remaining responsive to Stop.
                while tick_start.elapsed() < Duration::from_secs(1) {
                    if v_flags.stop.load(Ordering::SeqCst) {
                        break;
                    }
                    thread::sleep(Duration::from_millis(100));
                }
            }
        })
        .map_err(|e| format!("Failed spawning Windows video capture thread: {e}"))?;

    // 2. WASAPI loopback audio thread (captures speaker output without mic).
    let a_flags = Arc::clone(&flags);
    let a_counters = Arc::clone(&counters);
    let a_events = events_path;
    let chunk_samples_target = (TARGET_SAMPLE_RATE as usize) * (chunk_seconds.max(5) as usize);

    let audio_thread = thread::Builder::new()
        .name("autonotes-win-audio".to_string())
        .spawn(move || {
            run_wasapi_loopback_loop(
                audio_dir,
                a_events,
                chunk_samples_target,
                a_flags,
                a_counters,
            );
        })
        .map_err(|e| format!("Failed spawning Windows audio loopback thread: {e}"))?;

    Ok(PlatformCaptureHandle {
        video_thread: Some(video_thread),
        audio_thread: Some(audio_thread),
    })
}

/// Captures one RGBA image from the selected window or monitor ID.
fn capture_target_frame(target_id: &str) -> Result<xcap::image::RgbaImage, String> {
    if let Some(win_id_str) = target_id.strip_prefix("window:") {
        let wanted: u32 = win_id_str
            .parse()
            .map_err(|_| "Invalid window target ID".to_string())?;
        let windows = Window::all().map_err(|e| e.to_string())?;
        for win in windows {
            if win.id().unwrap_or(0) == wanted && !win.is_minimized().unwrap_or(true) {
                return win.capture_image().map_err(|e| e.to_string());
            }
        }
        return Err("Target window not found or minimized.".to_string());
    }

    let monitor_idx: usize = target_id
        .strip_prefix("monitor:")
        .and_then(|s| s.parse().ok())
        .unwrap_or(0);
    let monitors = Monitor::all().map_err(|e| e.to_string())?;
    let monitor = monitors
        .into_iter()
        .nth(monitor_idx)
        .ok_or_else(|| "Target monitor not found.".to_string())?;
    monitor.capture_image().map_err(|e| e.to_string())
}

/// Runs WASAPI loopback capture on the default output device and flushes 16 kHz mono WAV chunks.
fn run_wasapi_loopback_loop(
    audio_dir: PathBuf,
    events_path: PathBuf,
    chunk_samples_target: usize,
    flags: Arc<CaptureControlFlags>,
    counters: Arc<CaptureCounters>,
) {
    let host = cpal::default_host();
    let Some(device) = host.default_output_device() else {
        flags.set_error("No default audio output device found for WASAPI loopback.");
        let _ = append_event(
            &events_path,
            "audio_error",
            serde_json::json!({ "message": "No default audio output device found for WASAPI loopback." }),
        );
        return;
    };

    let Ok(default_cfg) = device.default_output_config() else {
        let _ = append_event(
            &events_path,
            "audio_error",
            serde_json::json!({ "message": "Failed querying default output config for loopback." }),
        );
        return;
    };

    let channels = default_cfg.channels() as usize;
    let sample_rate = default_cfg.sample_rate();
    let sample_format = default_cfg.sample_format();
    let stream_config: cpal::StreamConfig = default_cfg.into();
    let _ = append_event(
        &events_path,
        "audio_format_info",
        serde_json::json!({
            "source_rate": sample_rate,
            "source_channels": channels,
            "target_rate": TARGET_SAMPLE_RATE,
            "target_channels": 1
        }),
    );

    let pcm_buffer: Arc<Mutex<Vec<i16>>> =
        Arc::new(Mutex::new(Vec::with_capacity(chunk_samples_target)));
    let cb_buf = Arc::clone(&pcm_buffer);
    let cb_flags = Arc::clone(&flags);

    let err_events = events_path.clone();
    let err_fn = move |err| {
        let _ = append_event(
            &err_events,
            "audio_error",
            serde_json::json!({ "message": format!("WASAPI loopback error: {err}") }),
        );
    };

    let stream_res = match sample_format {
        SampleFormat::F32 => device.build_input_stream(
            stream_config,
            move |data: &[f32], _| {
                if cb_flags.pause_audio.load(Ordering::Relaxed)
                    || cb_flags.stop.load(Ordering::Relaxed)
                {
                    return;
                }
                let resampled = downmix_and_resample_f32(data, channels, sample_rate);
                if let Ok(mut guard) = cb_buf.lock() {
                    guard.extend_from_slice(&resampled);
                }
            },
            err_fn,
            None,
        ),
        SampleFormat::I16 => device.build_input_stream(
            stream_config,
            move |data: &[i16], _| {
                if cb_flags.pause_audio.load(Ordering::Relaxed)
                    || cb_flags.stop.load(Ordering::Relaxed)
                {
                    return;
                }
                let as_f32: Vec<f32> = data
                    .iter()
                    .map(|&s| s as f32 / i16::MAX as f32)
                    .collect();
                let resampled = downmix_and_resample_f32(&as_f32, channels, sample_rate);
                if let Ok(mut guard) = cb_buf.lock() {
                    guard.extend_from_slice(&resampled);
                }
            },
            err_fn,
            None,
        ),
        other => {
            let _ = append_event(
                &events_path,
                "audio_error",
                serde_json::json!({ "message": format!("Unsupported WASAPI sample format: {other:?}") }),
            );
            return;
        }
    };

    let Ok(stream) = stream_res else {
        flags.set_error("Failed opening WASAPI loopback input stream.");
        let _ = append_event(
            &events_path,
            "audio_error",
            serde_json::json!({ "message": "Failed opening WASAPI loopback input stream." }),
        );
        return;
    };

    if stream.play().is_err() {
        return;
    }

    let started = Instant::now();
    while !flags.stop.load(Ordering::SeqCst) {
        thread::sleep(Duration::from_millis(250));
        let ready = {
            if let Ok(mut guard) = pcm_buffer.lock() {
                if guard.len() >= chunk_samples_target {
                    let drained: Vec<i16> = guard.drain(..chunk_samples_target).collect();
                    Some(drained)
                } else {
                    None
                }
            } else {
                None
            }
        };

        if let Some(samples) = ready {
            flush_wav_chunk(
                &audio_dir,
                &events_path,
                &counters,
                &samples,
                started.elapsed().as_millis() as u64,
            );
        }
    }

    drop(stream);

    // Flush any remaining audio samples on session stop.
    if let Ok(mut guard) = pcm_buffer.lock() {
        if !guard.is_empty() {
            let remaining: Vec<i16> = std::mem::take(&mut *guard);
            flush_wav_chunk(
                &audio_dir,
                &events_path,
                &counters,
                &remaining,
                started.elapsed().as_millis() as u64,
            );
        }
    };
}

fn flush_wav_chunk(
    audio_dir: &PathBuf,
    events_path: &PathBuf,
    counters: &CaptureCounters,
    samples: &[i16],
    elapsed_ms: u64,
) {
    let idx = counters.audio_chunks_saved.fetch_add(1, Ordering::SeqCst) + 1;
    let fname = format!("chunk_{idx:04}.wav");
    let out = audio_dir.join(&fname);
    if let Ok(bytes) = write_pcm16_wav(&out, samples, TARGET_SAMPLE_RATE) {
        let _ = append_event(
            events_path,
            "audio_chunk_saved",
            serde_json::json!({
                "index": idx,
                "elapsed_ms": elapsed_ms,
                "samples": samples.len(),
                "bytes": bytes,
                "file": format!("audio/{fname}"),
            }),
        );
    }
}


/// Converts an `xcap` RGBA capture frame into a resized (<= max_width) RGB JPEG
/// so 100-minute lectures stay compact instead of generating multi-GB raw PNGs.
fn save_compressed_jpeg(
    rgba: &xcap::image::RgbaImage,
    out_path: &std::path::Path,
    max_width: u32,
    quality: u8,
) -> Result<(), String> {
    let w = rgba.width();
    let h = rgba.height();
    let raw = rgba.as_raw().clone();
    let buf = image::RgbaImage::from_raw(w, h, raw)
        .ok_or_else(|| "Failed converting captured RGBA buffer.".to_string())?;
    let dyn_img = image::DynamicImage::ImageRgba8(buf);
    let resized = if w > max_width && max_width > 0 {
        let new_h = ((h as f64) * (max_width as f64 / w as f64))
            .round()
            .max(1.0) as u32;
        dyn_img.resize(max_width, new_h, image::imageops::FilterType::Triangle)
    } else {
        dyn_img
    };
    let rgb = resized.to_rgb8();
    let mut file = std::fs::File::create(out_path)
        .map_err(|e| format!("Failed creating JPEG '{}': {e}", out_path.display()))?;
    let mut enc = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut file, quality);
    enc.encode_image(&rgb)
        .map_err(|e| format!("JPEG encode failed: {e}"))?;
    Ok(())
}
