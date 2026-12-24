//! Android MediaProjection + AudioPlaybackCapture + Floating Bubble IPC bridge.
//!
//! Coordinates bidirectionally with `AutoNotesCaptureService.kt` and `MainActivity.kt`
//! via atomic JSON files in `app_cache_dir`.

#![cfg(target_os = "android")]

use super::{CaptureControlFlags, CaptureCounters, CaptureTarget};
use serde_json::json;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread::{self, JoinHandle};
use std::time::Duration;

pub struct PlatformCaptureHandle {
    control_file: PathBuf,
    poll_thread: Option<JoinHandle<()>>,
}

impl PlatformCaptureHandle {
    pub fn stop_and_join(mut self, stop_flag: &AtomicBool) {
        stop_flag.store(true, Ordering::SeqCst);
        let _ = write_control_json(&self.control_file, "stop", true, true, None, 15, 0);
        if let Some(h) = self.poll_thread.take() {
            let _ = h.join();
        }
    }
}

pub fn list_targets() -> Vec<CaptureTarget> {
    vec![CaptureTarget {
        id: "android:media_projection".to_string(),
        kind: "screen".to_string(),
        label: "Android Screen + Playback Audio + Floating Bubble (MediaProjection)".to_string(),
    }]
}

pub fn write_control_json(
    control_file: &PathBuf,
    command: &str,
    pause_video: bool,
    pause_audio: bool,
    session_dir: Option<&PathBuf>,
    chunk_seconds: u32,
    rev: u64,
) -> Result<(), String> {
    let payload = json!({
        "command": command,
        "pause_video": pause_video,
        "pause_audio": pause_audio,
        "session_dir": session_dir.map(|p| p.to_string_lossy().to_string()),
        "chunk_seconds": chunk_seconds,
        "rev": rev,
    });
    std::fs::write(control_file, payload.to_string())
        .map_err(|e| format!("Failed writing Android capture control file: {e}"))
}

pub fn start_capture(
    cache_dir: PathBuf,
    session_dir: PathBuf,
    chunk_seconds: u32,
    flags: Arc<CaptureControlFlags>,
    counters: Arc<CaptureCounters>,
) -> Result<PlatformCaptureHandle, String> {
    let control_file = cache_dir.join("capture_control.json");
    let status_file = cache_dir.join("capture_status.json");
    let _ = std::fs::remove_file(&status_file);

    let initial_rev = super::now_unix_ms();
    write_control_json(
        &control_file,
        "start",
        flags.pause_video.load(Ordering::SeqCst),
        flags.pause_audio.load(Ordering::SeqCst),
        Some(&session_dir),
        chunk_seconds,
        initial_rev,
    )?;

    let poll_control = control_file.clone();
    let poll_flags = Arc::clone(&flags);
    let poll_counters = Arc::clone(&counters);

    let poll_thread = thread::Builder::new()
        .name("autonotes-android-bridge".to_string())
        .spawn(move || {
            let mut last_pv = poll_flags.pause_video.load(Ordering::SeqCst);
            let mut last_pa = poll_flags.pause_audio.load(Ordering::SeqCst);
            let mut last_overlay_rev: u64 = 0;

            while !poll_flags.stop.load(Ordering::SeqCst) {
                let pv = poll_flags.pause_video.load(Ordering::SeqCst);
                let pa = poll_flags.pause_audio.load(Ordering::SeqCst);
                if pv != last_pv || pa != last_pa {
                    let rev = super::now_unix_ms();
                    let _ = write_control_json(
                        &poll_control,
                        "update",
                        pv,
                        pa,
                        Some(&session_dir),
                        chunk_seconds,
                        rev,
                    );
                    last_pv = pv;
                    last_pa = pa;
                }

                if let Ok(raw) = std::fs::read_to_string(&status_file) {
                    if let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) {
                        if let Some(f) = val.get("frames_saved").and_then(|v| v.as_u64()) {
                            poll_counters.frames_saved.store(f, Ordering::SeqCst);
                        }
                        if let Some(a) = val.get("audio_chunks_saved").and_then(|v| v.as_u64()) {
                            poll_counters.audio_chunks_saved.store(a, Ordering::SeqCst);
                        }
                        if let Some(m) = val.get("manual_page_marks").and_then(|v| v.as_u64()) {
                            let cur = poll_counters.manual_page_marks.load(Ordering::SeqCst);
                            if m > cur {
                                poll_counters.manual_page_marks.store(m, Ordering::SeqCst);
                            }
                        }
                        if let Some(err_str) = val.get("last_error").and_then(|v| v.as_str()) {
                            if !err_str.trim().is_empty() {
                                poll_flags.set_error(err_str);
                            } else {
                                poll_flags.clear_error();
                            }
                        }
                        let overlay_rev = val.get("overlay_rev").and_then(|v| v.as_u64()).unwrap_or(0);
                        if overlay_rev > last_overlay_rev {
                            last_overlay_rev = overlay_rev;
                            if let Some(ov_pv) = val.get("pause_video").and_then(|v| v.as_bool()) {
                                poll_flags.pause_video.store(ov_pv, Ordering::SeqCst);
                                last_pv = ov_pv;
                            }
                            if let Some(ov_pa) = val.get("pause_audio").and_then(|v| v.as_bool()) {
                                poll_flags.pause_audio.store(ov_pa, Ordering::SeqCst);
                                last_pa = ov_pa;
                            }
                        }
                    }
                }
                thread::sleep(Duration::from_millis(350));
            }
        })
        .map_err(|e| format!("Failed spawning Android capture bridge thread: {e}"))?;

    Ok(PlatformCaptureHandle {
        control_file,
        poll_thread: Some(poll_thread),
    })
}
