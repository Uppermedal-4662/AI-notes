//! Android MediaProjection + AudioPlaybackCapture IPC bridge.
//!
//! Coordinates with `AutoNotesCaptureService.kt` (injected by
//! `scripts/patch_android_capture.py`) via atomic JSON control/status files in
//! `app_cache_dir`, avoiding fragile JNI glue across Tauri v2 Android releases.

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
        let _ = write_control_json(&self.control_file, "stop", true, true, None, 15);
        if let Some(h) = self.poll_thread.take() {
            let _ = h.join();
        }
    }
}

pub fn list_targets() -> Vec<CaptureTarget> {
    vec![CaptureTarget {
        id: "android:media_projection".to_string(),
        kind: "screen".to_string(),
        label: "Android Screen + Playback Audio (MediaProjection)".to_string(),
    }]
}

pub fn write_control_json(
    control_file: &PathBuf,
    command: &str,
    pause_video: bool,
    pause_audio: bool,
    session_dir: Option<&PathBuf>,
    chunk_seconds: u32,
) -> Result<(), String> {
    let payload = json!({
        "command": command,
        "pause_video": pause_video,
        "pause_audio": pause_audio,
        "session_dir": session_dir.map(|p| p.to_string_lossy().to_string()),
        "chunk_seconds": chunk_seconds,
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

    write_control_json(
        &control_file,
        "start",
        flags.pause_video.load(Ordering::SeqCst),
        flags.pause_audio.load(Ordering::SeqCst),
        Some(&session_dir),
        chunk_seconds,
    )?;

    let poll_control = control_file.clone();
    let poll_flags = Arc::clone(&flags);
    let poll_counters = Arc::clone(&counters);

    let poll_thread = thread::Builder::new()
        .name("autonotes-android-bridge".to_string())
        .spawn(move || {
            let mut last_pv = poll_flags.pause_video.load(Ordering::SeqCst);
            let mut last_pa = poll_flags.pause_audio.load(Ordering::SeqCst);

            while !poll_flags.stop.load(Ordering::SeqCst) {
                let pv = poll_flags.pause_video.load(Ordering::SeqCst);
                let pa = poll_flags.pause_audio.load(Ordering::SeqCst);
                if pv != last_pv || pa != last_pa {
                    let _ = write_control_json(
                        &poll_control,
                        "update",
                        pv,
                        pa,
                        Some(&session_dir),
                        chunk_seconds,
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
