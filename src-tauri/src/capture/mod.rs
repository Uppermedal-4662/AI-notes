//! Phase 2 OS-Level Capture Session Manager.
//!
//! Coordinates:
//! - Session folder layout inside `recordings_tmp/<session_id>/`
//! - Independent `pause_video`, `pause_audio`, and `pause_both` controls
//! - Manual page-break markers (`manual_page_mark`) for Phase 3 page detection
//! - Append-only `events.jsonl` timeline + `session.json` metadata manifest
//! - Platform-specific workers (Windows `xcap` + WASAPI loopback, Android
//!   `MediaProjection` + `AudioPlaybackCapture` bridge, or dry-run on Linux/macOS CI).

pub mod wav_writer;

#[cfg(target_os = "windows")]
mod windows_capture;

#[cfg(target_os = "android")]
mod android_bridge;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs::OpenOptions;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

/// Selectable screen/window capture target exposed to the UI.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CaptureTarget {
    pub id: String,
    pub kind: String,
    pub label: String,
}

/// Request payload to start a new lecture capture session.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StartCaptureRequest {
    pub target_id: String,
    pub batch_name: String,
    pub class_number: Option<u32>,
    pub subject: String,
    pub topic: String,
    pub teacher_name: String,
    pub class_date: String,
    pub platform: String,
    #[serde(default = "default_chunk_seconds")]
    pub audio_chunk_seconds: u32,
}

fn default_chunk_seconds() -> u32 {
    15
}

/// Request payload for independent audio/video pause controls.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PauseUpdateRequest {
    pub pause_video: Option<bool>,
    pub pause_audio: Option<bool>,
    pub pause_both: Option<bool>,
}

/// Live session status snapshot returned to the UI.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CaptureStatus {
    pub active: bool,
    pub serial_id: Option<String>,
    pub session_id: Option<String>,
    pub session_dir: Option<String>,
    pub backend: String,
    pub target_id: Option<String>,
    pub elapsed_seconds: u64,
    pub pause_video: bool,
    pub pause_audio: bool,
    pub frames_saved: u64,
    pub audio_chunks_saved: u64,
    pub manual_page_marks: u64,
    pub last_error: Option<String>,
}

/// Persisted `session.json` manifest written inside each capture session folder.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionManifest {
    pub schema_version: String,
    #[serde(default)]
    pub serial_id: String,
    pub session_id: String,
    pub backend: String,
    pub target_id: String,
    pub batch_name: String,
    pub class_number: Option<u32>,
    pub subject: String,
    pub topic: String,
    pub teacher_name: String,
    pub class_date: String,
    pub platform: String,
    pub audio_sample_rate: u32,
    pub audio_channels: u16,
    pub audio_chunk_seconds: u32,
    pub started_unix_ms: u64,
    pub stopped_unix_ms: Option<u64>,
    pub frames_saved: u64,
    pub audio_chunks_saved: u64,
    pub manual_page_marks: u64,
}

/// Shared lock-free flags checked by capture loops every tick.
#[derive(Default)]
pub struct CaptureControlFlags {
    pub stop: AtomicBool,
    pub pause_video: AtomicBool,
    pub pause_audio: AtomicBool,
    pub last_error: Mutex<Option<String>>,
}

impl CaptureControlFlags {
    pub fn set_error(&self, msg: &str) {
        if let Ok(mut g) = self.last_error.lock() {
            *g = Some(msg.to_string());
        }
    }

    pub fn clear_error(&self) {
        if let Ok(mut g) = self.last_error.lock() {
            *g = None;
        }
    }

    pub fn get_error(&self) -> Option<String> {
        self.last_error.lock().ok().and_then(|g| g.clone())
    }
}

/// Shared lock-free counters updated by capture workers.
#[derive(Default)]
pub struct CaptureCounters {
    pub frames_saved: AtomicU64,
    pub audio_chunks_saved: AtomicU64,
    pub manual_page_marks: AtomicU64,
}

#[cfg(not(any(target_os = "windows", target_os = "android")))]
struct DryRunHandle;

#[cfg(not(any(target_os = "windows", target_os = "android")))]
impl DryRunHandle {
    fn stop_and_join(self, stop_flag: &AtomicBool) {
        stop_flag.store(true, Ordering::SeqCst);
    }
}

struct ActiveSession {
    manifest: SessionManifest,
    session_dir: PathBuf,
    started_at: Instant,
    flags: Arc<CaptureControlFlags>,
    counters: Arc<CaptureCounters>,
    #[cfg(target_os = "windows")]
    platform_handle: windows_capture::PlatformCaptureHandle,
    #[cfg(target_os = "android")]
    platform_handle: android_bridge::PlatformCaptureHandle,
    #[cfg(not(any(target_os = "windows", target_os = "android")))]
    platform_handle: DryRunHandle,
}

/// Thread-safe capture state managed by Tauri.
#[derive(Default)]
pub struct CaptureManager {
    active: Mutex<Option<ActiveSession>>,
}


/// Summary of a stored capture session for the searchable UI Session Picker.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CaptureSessionSummary {
    pub serial_id: String,
    pub session_id: String,
    pub session_dir: String,
    pub batch_name: String,
    pub class_number: Option<u32>,
    pub subject: String,
    pub topic: String,
    pub teacher_name: String,
    pub class_date: String,
    pub started_unix_ms: u64,
    pub frames_count: usize,
    pub audio_chunks_count: usize,
    pub has_timeline: bool,
    pub has_subtitles: bool,
}

/// Formats a 1-based monotonic counter into A1..A10000, B1..B10000, ..., Z1..Z10000, AA1...
pub fn format_serial_id(counter: u64) -> String {
    let n = counter.max(1) - 1;
    let letter_idx = n / 10_000;
    let num = (n % 10_000) + 1;

    let mut prefix = String::new();
    let mut rem = letter_idx;
    loop {
        let ch = (b'A' + ((rem % 26) as u8)) as char;
        prefix.insert(0, ch);
        if rem < 26 {
            break;
        }
        rem = (rem / 26) - 1;
    }
    format!("{prefix}{num}")
}

/// Allocates and persists the next session serial ID in `<recordings_root>/session_counter.json`.
pub fn allocate_next_serial_id(recordings_root: &Path) -> String {
    let counter_path = recordings_root.join("session_counter.json");
    let current = std::fs::read_to_string(&counter_path)
        .ok()
        .and_then(|s| serde_json::from_str::<Value>(&s).ok())
        .and_then(|v| v.get("next").and_then(Value::as_u64))
        .unwrap_or(1)
        .max(1);
    let serial = format_serial_id(current);
    let _ = std::fs::create_dir_all(recordings_root);
    let _ = std::fs::write(
        &counter_path,
        serde_json::json!({ "next": current + 1, "last_serial": serial }).to_string(),
    );
    serial
}

/// Builds a `CaptureSessionSummary` from a session directory (containing `session.json`).
pub fn summarize_session_dir(session_dir: &Path) -> Result<CaptureSessionSummary, String> {
    let manifest_path = session_dir.join("session.json");
    let raw = std::fs::read_to_string(&manifest_path)
        .map_err(|e| format!("Cannot read session.json in '{}': {e}", session_dir.display()))?;
    let m: SessionManifest = serde_json::from_str(&raw)
        .map_err(|e| format!("Invalid session.json: {e}"))?;

    let count_files = |sub: &str| -> usize {
        let p = session_dir.join(sub);
        std::fs::read_dir(p)
            .ok()
            .map(|rd| rd.filter_map(|e| e.ok()).filter(|e| e.path().is_file()).count())
            .unwrap_or(0)
    };

    let serial = if m.serial_id.trim().is_empty() {
        "LEGACY".to_string()
    } else {
        m.serial_id
    };

    Ok(CaptureSessionSummary {
        serial_id: serial,
        session_id: m.session_id,
        session_dir: session_dir.to_string_lossy().to_string(),
        batch_name: m.batch_name,
        class_number: m.class_number,
        subject: m.subject,
        topic: m.topic,
        teacher_name: m.teacher_name,
        class_date: m.class_date,
        started_unix_ms: m.started_unix_ms,
        frames_count: count_files("frames"),
        audio_chunks_count: count_files("audio"),
        has_timeline: session_dir.join("page_timeline.json").is_file(),
        has_subtitles: session_dir.join("subtitles.srt").is_file()
            || session_dir.join("transcript.json").is_file(),
    })
}

/// Lists all capture sessions inside `<recordings_root>`, newest first.
pub fn list_capture_sessions(recordings_root: &Path) -> Vec<CaptureSessionSummary> {
    if !recordings_root.is_dir() {
        return Vec::new();
    }
    let mut out = Vec::new();
    if let Ok(rd) = std::fs::read_dir(recordings_root) {
        for entry in rd.flatten() {
            let p = entry.path();
            if p.is_dir() && p.join("session.json").is_file() {
                if let Ok(sum) = summarize_session_dir(&p) {
                    out.push(sum);
                }
            }
        }
    }
    out.sort_by(|a, b| b.started_unix_ms.cmp(&a.started_unix_ms));
    out
}

/// Returns current UNIX timestamp in milliseconds.
pub fn now_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Sanitizes a text segment for safe filesystem session folder names.
pub fn sanitize_slug(input: &str) -> String {
    let cleaned: String = input
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() {
                c.to_ascii_lowercase()
            } else {
                '_'
            }
        })
        .collect();
    let collapsed: Vec<&str> = cleaned.split('_').filter(|s| !s.is_empty()).collect();
    if collapsed.is_empty() {
        "lecture".to_string()
    } else {
        collapsed.join("_").chars().take(36).collect()
    }
}

/// Appends one structured JSON line to `events.jsonl`.
pub fn append_event(events_path: &Path, event_type: &str, data: Value) -> Result<(), String> {
    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(events_path)
        .map_err(|e| format!("Failed opening events log '{}': {e}", events_path.display()))?;

    let record = serde_json::json!({
        "ts_unix_ms": now_unix_ms(),
        "event": event_type,
        "data": data,
    });
    writeln!(file, "{record}")
        .map_err(|e| format!("Failed writing event '{event_type}': {e}"))
}

fn current_backend_name() -> &'static str {
    #[cfg(target_os = "windows")]
    {
        "windows-wgc-wasapi"
    }
    #[cfg(target_os = "android")]
    {
        "android-mediaprojection-playback"
    }
    #[cfg(not(any(target_os = "windows", target_os = "android")))]
    {
        "desktop-dry-run"
    }
}

impl CaptureManager {
    /// Lists captureable monitors/windows on Windows or screen capture mode on Android.
    pub fn list_targets(&self) -> Vec<CaptureTarget> {
        #[cfg(target_os = "windows")]
        {
            windows_capture::list_targets()
        }
        #[cfg(target_os = "android")]
        {
            android_bridge::list_targets()
        }
        #[cfg(not(any(target_os = "windows", target_os = "android")))]
        {
            vec![CaptureTarget {
                id: "dry-run:primary".to_string(),
                kind: "monitor".to_string(),
                label: "Dry-Run Session Target (Non-Windows/Android host)".to_string(),
            }]
        }
    }

    /// Starts a new capture session inside `recordings_root/<session_id>/`.
    pub fn start_session(
        &self,
        recordings_root: &Path,
        #[allow(unused_variables)] cache_dir: &Path,
        req: StartCaptureRequest,
    ) -> Result<CaptureStatus, String> {
        let mut guard = self
            .active
            .lock()
            .map_err(|_| "Capture state lock poisoned.".to_string())?;
        if guard.is_some() {
            return Err("A capture session is already running. Stop it before starting a new one.".to_string());
        }

        let started_unix_ms = now_unix_ms();
        let serial_id = allocate_next_serial_id(recordings_root);
        let slug = sanitize_slug(&format!("{}_{}", req.subject, req.topic));
        let session_id = format!("{serial_id}_{started_unix_ms}_{slug}");
        let session_dir = recordings_root.join(&session_id);

        std::fs::create_dir_all(session_dir.join("frames"))
            .map_err(|e| format!("Failed creating frames dir: {e}"))?;
        std::fs::create_dir_all(session_dir.join("audio"))
            .map_err(|e| format!("Failed creating audio dir: {e}"))?;

        let chunk_seconds = req.audio_chunk_seconds.clamp(5, 60);
        let manifest = SessionManifest {
            schema_version: "1.0".to_string(),
            serial_id: serial_id.clone(),
            session_id: session_id.clone(),
            backend: current_backend_name().to_string(),
            target_id: req.target_id.clone(),
            batch_name: req.batch_name,
            class_number: req.class_number,
            subject: req.subject,
            topic: req.topic,
            teacher_name: req.teacher_name,
            class_date: req.class_date,
            platform: req.platform,
            audio_sample_rate: wav_writer::TARGET_SAMPLE_RATE,
            audio_channels: 1,
            audio_chunk_seconds: chunk_seconds,
            started_unix_ms,
            stopped_unix_ms: None,
            frames_saved: 0,
            audio_chunks_saved: 0,
            manual_page_marks: 0,
        };

        let manifest_path = session_dir.join("session.json");
        let manifest_json = serde_json::to_string_pretty(&manifest)
            .map_err(|e| format!("Failed serializing session.json: {e}"))?;
        std::fs::write(&manifest_path, manifest_json)
            .map_err(|e| format!("Failed writing session.json: {e}"))?;

        let events_path = session_dir.join("events.jsonl");
        append_event(
            &events_path,
            "session_start",
            serde_json::json!({
                "session_id": session_id,
                "backend": manifest.backend,
                "target_id": manifest.target_id,
            }),
        )?;

        let flags = Arc::new(CaptureControlFlags::default());
        let counters = Arc::new(CaptureCounters::default());

        #[cfg(target_os = "windows")]
        let platform_handle = windows_capture::start_capture(
            session_dir.clone(),
            manifest.target_id.clone(),
            chunk_seconds,
            Arc::clone(&flags),
            Arc::clone(&counters),
        )?;

        #[cfg(target_os = "android")]
        let platform_handle = android_bridge::start_capture(
            cache_dir.to_path_buf(),
            session_dir.clone(),
            chunk_seconds,
            Arc::clone(&flags),
            Arc::clone(&counters),
        )?;

        #[cfg(not(any(target_os = "windows", target_os = "android")))]
        let platform_handle = DryRunHandle;

        let active = ActiveSession {
            manifest,
            session_dir,
            started_at: Instant::now(),
            flags,
            counters,
            platform_handle,
        };

        let status = build_status(&active);
        *guard = Some(active);
        Ok(status)
    }

    /// Updates independent `pause_video`, `pause_audio`, or `pause_both` states.
    pub fn update_pause(&self, req: PauseUpdateRequest) -> Result<CaptureStatus, String> {
        let guard = self
            .active
            .lock()
            .map_err(|_| "Capture state lock poisoned.".to_string())?;
        let active = guard
            .as_ref()
            .ok_or_else(|| "No active capture session to pause or resume.".to_string())?;

        let mut next_video = active.flags.pause_video.load(Ordering::SeqCst);
        let mut next_audio = active.flags.pause_audio.load(Ordering::SeqCst);

        if let Some(both) = req.pause_both {
            next_video = both;
            next_audio = both;
        }
        if let Some(v) = req.pause_video {
            next_video = v;
        }
        if let Some(a) = req.pause_audio {
            next_audio = a;
        }

        let prev_video = active.flags.pause_video.swap(next_video, Ordering::SeqCst);
        let prev_audio = active.flags.pause_audio.swap(next_audio, Ordering::SeqCst);

        let events_path = active.session_dir.join("events.jsonl");
        let elapsed_ms = active.started_at.elapsed().as_millis() as u64;

        if prev_video != next_video {
            let ev = if next_video { "pause_video" } else { "resume_video" };
            let _ = append_event(&events_path, ev, serde_json::json!({ "elapsed_ms": elapsed_ms }));
        }
        if prev_audio != next_audio {
            let ev = if next_audio { "pause_audio" } else { "resume_audio" };
            let _ = append_event(&events_path, ev, serde_json::json!({ "elapsed_ms": elapsed_ms }));
        }

        Ok(build_status(active))
    }

    /// Records a manual page-change marker (used if teacher flips slide and user hits hotkey).
    pub fn mark_manual_page(&self, note: Option<String>) -> Result<CaptureStatus, String> {
        let guard = self
            .active
            .lock()
            .map_err(|_| "Capture state lock poisoned.".to_string())?;
        let active = guard
            .as_ref()
            .ok_or_else(|| "No active capture session for manual page mark.".to_string())?;

        let count = active.counters.manual_page_marks.fetch_add(1, Ordering::SeqCst) + 1;
        let elapsed_ms = active.started_at.elapsed().as_millis() as u64;
        let events_path = active.session_dir.join("events.jsonl");
        append_event(
            &events_path,
            "manual_page_mark",
            serde_json::json!({
                "mark_index": count,
                "elapsed_ms": elapsed_ms,
                "note": note,
            }),
        )?;

        Ok(build_status(active))
    }

    /// Returns current capture session status (active or idle).
    pub fn get_status(&self) -> CaptureStatus {
        match self.active.lock() {
            Ok(guard) => match guard.as_ref() {
                Some(active) => build_status(active),
                None => idle_status(),
            },
            Err(_) => idle_status(),
        }
    }

    /// Stops the active capture session, flushes final WAV chunk, and updates `session.json`.
    pub fn stop_session(&self) -> Result<SessionManifest, String> {
        let mut guard = self
            .active
            .lock()
            .map_err(|_| "Capture state lock poisoned.".to_string())?;
        let mut active = guard
            .take()
            .ok_or_else(|| "No active capture session to stop.".to_string())?;

        active.platform_handle.stop_and_join(&active.flags.stop);

        active.manifest.stopped_unix_ms = Some(now_unix_ms());
        active.manifest.frames_saved = active.counters.frames_saved.load(Ordering::SeqCst);
        active.manifest.audio_chunks_saved = active.counters.audio_chunks_saved.load(Ordering::SeqCst);
        active.manifest.manual_page_marks = active.counters.manual_page_marks.load(Ordering::SeqCst);

        let events_path = active.session_dir.join("events.jsonl");
        let _ = append_event(
            &events_path,
            "session_stop",
            serde_json::json!({
                "frames_saved": active.manifest.frames_saved,
                "audio_chunks_saved": active.manifest.audio_chunks_saved,
                "manual_page_marks": active.manifest.manual_page_marks,
            }),
        );

        let manifest_path = active.session_dir.join("session.json");
        let manifest_json = serde_json::to_string_pretty(&active.manifest)
            .map_err(|e| format!("Failed serializing final session.json: {e}"))?;
        std::fs::write(&manifest_path, manifest_json)
            .map_err(|e| format!("Failed writing final session.json: {e}"))?;

        Ok(active.manifest)
    }
}

fn build_status(active: &ActiveSession) -> CaptureStatus {
    CaptureStatus {
        active: true,
        serial_id: Some(active.manifest.serial_id.clone()),
        session_id: Some(active.manifest.session_id.clone()),
        session_dir: Some(active.session_dir.to_string_lossy().to_string()),
        backend: active.manifest.backend.clone(),
        target_id: Some(active.manifest.target_id.clone()),
        elapsed_seconds: active.started_at.elapsed().as_secs(),
        pause_video: active.flags.pause_video.load(Ordering::SeqCst),
        pause_audio: active.flags.pause_audio.load(Ordering::SeqCst),
        frames_saved: active.counters.frames_saved.load(Ordering::SeqCst),
        audio_chunks_saved: active.counters.audio_chunks_saved.load(Ordering::SeqCst),
        manual_page_marks: active.counters.manual_page_marks.load(Ordering::SeqCst),
        last_error: active.flags.get_error(),
    }
}

fn idle_status() -> CaptureStatus {
    CaptureStatus {
        active: false,
        serial_id: None,
        session_id: None,
        session_dir: None,
        backend: current_backend_name().to_string(),
        target_id: None,
        elapsed_seconds: 0,
        pause_video: false,
        pause_audio: false,
        frames_saved: 0,
        audio_chunks_saved: 0,
        manual_page_marks: 0,
        last_error: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitizes_session_slugs() {
        assert_eq!(sanitize_slug("Physics: Work & Energy!"), "physics_work_energy");
        assert_eq!(sanitize_slug("   "), "lecture");
    }

    #[test]
    fn independent_pause_controls_and_lifecycle() {
        let root = std::env::temp_dir().join(format!("autonotes_cap_test_{}", now_unix_ms()));
        let cache = root.join("cache");
        std::fs::create_dir_all(&cache).unwrap();

        let mgr = CaptureManager::default();
        assert!(!mgr.get_status().active);

        let status = mgr
            .start_session(
                &root,
                &cache,
                StartCaptureRequest {
                    target_id: "dry-run:primary".into(),
                    batch_name: "Pre-Aarambh".into(),
                    class_number: Some(5),
                    subject: "Physics".into(),
                    topic: "Ray Optics".into(),
                    teacher_name: "Teacher A".into(),
                    class_date: "2026-12-22".into(),
                    platform: "Browser".into(),
                    audio_chunk_seconds: 15,
                },
            )
            .unwrap();
        assert!(status.active);
        assert!(!status.pause_video);
        assert!(!status.pause_audio);

        let s1 = mgr
            .update_pause(PauseUpdateRequest {
                pause_video: Some(true),
                pause_audio: None,
                pause_both: None,
            })
            .unwrap();
        assert!(s1.pause_video);
        assert!(!s1.pause_audio);

        let s2 = mgr
            .update_pause(PauseUpdateRequest {
                pause_video: Some(false),
                pause_audio: Some(true),
                pause_both: None,
            })
            .unwrap();
        assert!(!s2.pause_video);
        assert!(s2.pause_audio);

        let s3 = mgr
            .update_pause(PauseUpdateRequest {
                pause_video: None,
                pause_audio: None,
                pause_both: Some(true),
            })
            .unwrap();
        assert!(s3.pause_video);
        assert!(s3.pause_audio);

        let s4 = mgr.mark_manual_page(Some("Teacher flipped slide".into())).unwrap();
        assert_eq!(s4.manual_page_marks, 1);

        let manifest = mgr.stop_session().unwrap();
        assert!(manifest.stopped_unix_ms.is_some());
        assert_eq!(manifest.manual_page_marks, 1);
        assert!(!mgr.get_status().active);

        let _ = std::fs::remove_dir_all(&root);
    }
}
