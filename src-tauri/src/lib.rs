//! Shared Tauri v2 library entry point for AutoNotes v1.0.0 (Windows & Android).
//!
//! Phases 1–8 complete:
//! - `.snote` ZIP inspection, workspace folders, OS file-association queue
//! - OS-level capture engine (Windows WGC + WASAPI loopback, Android MediaProjection)
//! - Local page-change detector (base color diff, ROI 5x7 digits, dHash swap-back, WebP)
//! - Local CPU diarization + `[Overlap]`, standalone SRT/VTT exporter & player
//! - Source-locked Smart & Personal `.snote` packager, Study Dictionary, fallback PDF
//! - 3-Layer Hybrid Search & Auto-Learning RAG (offline-immutable vs. cloud-mutable)
//! - Built-in Obsidian Markdown Vault + Local/Global Knowledge Graphs.

mod base64_util;
mod builder;
mod capture;
mod detector;
mod graph;
mod search;
mod snote;
mod subtitles;
mod vault;

use builder::dictionary::{StudyDictEntry, StudyDictionary};
use builder::packager::{BuiltSnoteResult, SnoteBuildRequest};
use builder::SessionPipelineInput;
use capture::{
    CaptureManager, CaptureStatus, CaptureTarget, PauseUpdateRequest, SessionManifest,
    StartCaptureRequest,
};
use detector::{PageDetectorConfig, PageTimeline};
use graph::KnowledgeGraph;
use search::scorer::HybridSearchHit;
use search::{HybridSearchRequest, SearchFeedbackRequest, SearchFeedbackResult, SearchVaultStats};
use serde::Serialize;
use snote::SnotePackagePreview;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use subtitles::diarizer::DiarizedSegment;
use subtitles::{ExportedSubtitleResult, StandaloneSubtitleFile, SubtitleCue};
use tauri::{AppHandle, Manager, State};
use vault::{VaultNoteDocument, VaultNoteSummary};

#[derive(Default)]
struct PendingOpenQueue(Mutex<Vec<String>>);

#[derive(Serialize)]
struct AppInfo {
    name: String,
    version: String,
    os: String,
    arch: String,
    snote_schema_version: String,
    runtime_mode: String,
}

#[derive(Serialize)]
struct WorkspaceDirs {
    root: String,
    library: String,
    subtitles: String,
    dictionary: String,
    graph: String,
    recordings_tmp: String,
    exports: String,
    search: String,
    vault: String,
}

fn push_if_snote_file(queue: &PendingOpenQueue, candidate: &str) {
    let trimmed = candidate.trim();
    if trimmed.is_empty() {
        return;
    }
    let path = Path::new(trimmed);
    let is_snote_ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|ext| ext.eq_ignore_ascii_case("snote"))
        .unwrap_or(false);

    if is_snote_ext && path.is_file() {
        if let Ok(mut list) = queue.0.lock() {
            if !list.iter().any(|existing| existing == trimmed) {
                list.push(trimmed.to_string());
            }
        }
    }
}

fn drain_android_incoming_marker(app: &AppHandle, queue: &PendingOpenQueue) {
    if let Ok(cache_dir) = app.path().app_cache_dir() {
        let marker = cache_dir.join("incoming_open.txt");
        if marker.is_file() {
            if let Ok(content) = std::fs::read_to_string(&marker) {
                for line in content.lines() {
                    push_if_snote_file(queue, line);
                }
            }
            let _ = std::fs::remove_file(&marker);
        }
    }
}

fn ensure_workspace_dirs(app: &AppHandle) -> Result<WorkspaceDirs, String> {
    let root: PathBuf = app
        .path()
        .app_data_dir()
        .map_err(|err| format!("Failed resolving app data directory: {err}"))?;

    let names = [
        "library",
        "subtitles",
        "dictionary",
        "graph",
        "recordings_tmp",
        "exports",
        "search",
        "vault",
    ];
    std::fs::create_dir_all(&root).map_err(|err| {
        format!(
            "Failed creating root workspace dir '{}': {err}",
            root.display()
        )
    })?;

    let mut paths = Vec::with_capacity(names.len());
    for name in names {
        let sub = root.join(name);
        std::fs::create_dir_all(&sub).map_err(|err| {
            format!("Failed creating workspace dir '{}': {err}", sub.display())
        })?;
        paths.push(sub.to_string_lossy().to_string());
    }

    Ok(WorkspaceDirs {
        root: root.to_string_lossy().to_string(),
        library: paths[0].clone(),
        subtitles: paths[1].clone(),
        dictionary: paths[2].clone(),
        graph: paths[3].clone(),
        recordings_tmp: paths[4].clone(),
        exports: paths[5].clone(),
        search: paths[6].clone(),
        vault: paths[7].clone(),
    })
}

// --- Phase 1 Commands ---

#[tauri::command]
fn get_app_info(app: AppHandle) -> AppInfo {
    let pkg = app.package_info();
    AppInfo {
        name: pkg.name.clone(),
        version: pkg.version.to_string(),
        os: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
        snote_schema_version: snote::SUPPORTED_SCHEMA_VERSION.to_string(),
        runtime_mode: "tauri-v2".to_string(),
    }
}

#[tauri::command]
fn list_workspace_dirs(app: AppHandle) -> Result<WorkspaceDirs, String> {
    ensure_workspace_dirs(&app)
}

#[tauri::command]
fn get_pending_open_paths(app: AppHandle, queue: State<'_, PendingOpenQueue>) -> Vec<String> {
    drain_android_incoming_marker(&app, &queue);
    match queue.0.lock() {
        Ok(mut list) => std::mem::take(&mut *list),
        Err(_) => Vec::new(),
    }
}

#[tauri::command]
fn open_snote_package(path: String) -> Result<SnotePackagePreview, String> {
    snote::inspect_snote_file(Path::new(&path))
}

#[tauri::command]
fn read_snote_text_entry(path: String, entry_name: String) -> Result<String, String> {
    snote::read_text_entry_from_file(Path::new(&path), &entry_name)
}

#[tauri::command]
fn read_snote_image_data_url(path: String, entry_name: String) -> Result<String, String> {
    let (mime, bytes) = snote::read_image_entry_from_file(Path::new(&path), &entry_name)?;
    let encoded = base64_util::encode_base64(&bytes);
    Ok(format!("data:{mime};base64,{encoded}"))
}

// --- Phase 2 Capture Commands ---

#[tauri::command]
fn list_capture_targets(manager: State<'_, CaptureManager>) -> Vec<CaptureTarget> {
    manager.list_targets()
}

#[tauri::command]
fn start_capture_session(
    app: AppHandle,
    manager: State<'_, CaptureManager>,
    request: StartCaptureRequest,
) -> Result<CaptureStatus, String> {
    let dirs = ensure_workspace_dirs(&app)?;
    let cache_dir = app
        .path()
        .app_cache_dir()
        .map_err(|e| format!("Failed resolving app cache dir: {e}"))?;
    std::fs::create_dir_all(&cache_dir)
        .map_err(|e| format!("Failed creating cache dir: {e}"))?;

    manager.start_session(Path::new(&dirs.recordings_tmp), &cache_dir, request)
}

#[tauri::command]
fn set_capture_pause(
    manager: State<'_, CaptureManager>,
    request: PauseUpdateRequest,
) -> Result<CaptureStatus, String> {
    manager.update_pause(request)
}

#[tauri::command]
fn mark_manual_page(
    manager: State<'_, CaptureManager>,
    note: Option<String>,
) -> Result<CaptureStatus, String> {
    manager.mark_manual_page(note)
}

#[tauri::command]
fn get_capture_status(manager: State<'_, CaptureManager>) -> CaptureStatus {
    manager.get_status()
}

#[tauri::command]
fn stop_capture_session(manager: State<'_, CaptureManager>) -> Result<SessionManifest, String> {
    manager.stop_session()
}

// --- Phase 3 Page Detector Commands ---

#[tauri::command]
fn get_default_detector_config() -> PageDetectorConfig {
    PageDetectorConfig::default()
}

#[tauri::command]
fn analyze_capture_session(
    session_dir: String,
    config: Option<PageDetectorConfig>,
) -> Result<PageTimeline, String> {
    let cfg = config.unwrap_or_default();
    detector::analyze_session_dir(Path::new(&session_dir), cfg)
}

#[tauri::command]
fn preview_session_frame(session_dir: String, frame_index: usize) -> Result<String, String> {
    let frames_dir = Path::new(&session_dir).join("frames");
    let mut files: Vec<PathBuf> = std::fs::read_dir(&frames_dir)
        .map_err(|e| format!("Cannot read frames/ in '{session_dir}': {e}"))?
        .filter_map(|e| e.ok().map(|x| x.path()))
        .filter(|p| p.is_file())
        .collect();
    files.sort();
    let chosen = files
        .get(frame_index)
        .or_else(|| files.first())
        .ok_or_else(|| "No frames available to preview.".to_string())?;
    let bytes = std::fs::read(chosen)
        .map_err(|e| format!("Failed reading '{}': {e}", chosen.display()))?;
    let ext = chosen
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("png")
        .to_ascii_lowercase();
    let mime = match ext.as_str() {
        "webp" => "image/webp",
        "jpg" | "jpeg" => "image/jpeg",
        _ => "image/png",
    };
    Ok(format!("data:{mime};base64,{}", base64_util::encode_base64(&bytes)))
}

// --- Phase 4 Subtitle & Diarization Commands ---

#[tauri::command]
fn diarize_session_audio(
    session_dir: String,
    chunk_seconds: Option<u64>,
) -> Result<Vec<DiarizedSegment>, String> {
    subtitles::diarize_session_audio_dir(Path::new(&session_dir), chunk_seconds.unwrap_or(15))
}

#[tauri::command]
fn list_session_audio_chunks(session_dir: String) -> Result<Vec<String>, String> {
    let audio_dir = Path::new(&session_dir).join("audio");
    if !audio_dir.is_dir() {
        return Ok(Vec::new());
    }
    let mut files: Vec<String> = std::fs::read_dir(&audio_dir)
        .map_err(|e| e.to_string())?
        .filter_map(|e| e.ok().map(|x| x.path()))
        .filter(|p| {
            p.extension()
                .and_then(|e| e.to_str())
                .map(|ext| ext.eq_ignore_ascii_case("wav"))
                .unwrap_or(false)
        })
        .map(|p| p.to_string_lossy().to_string())
        .collect();
    files.sort();
    Ok(files)
}

#[tauri::command]
fn read_audio_chunk_base64(wav_path: String) -> Result<String, String> {
    let bytes = std::fs::read(Path::new(&wav_path))
        .map_err(|e| format!("Failed reading WAV '{wav_path}': {e}"))?;
    Ok(base64_util::encode_base64(&bytes))
}

#[tauri::command]
fn export_session_subtitles(
    app: AppHandle,
    session_dir: Option<String>,
    base_name: String,
    cues: Vec<SubtitleCue>,
) -> Result<ExportedSubtitleResult, String> {
    let dirs = ensure_workspace_dirs(&app)?;
    let sdir = session_dir.as_deref().filter(|s| !s.trim().is_empty()).map(Path::new);
    subtitles::export_subtitles(Path::new(&dirs.subtitles), sdir, &base_name, cues)
}

#[tauri::command]
fn list_standalone_subtitles(app: AppHandle) -> Result<Vec<StandaloneSubtitleFile>, String> {
    let dirs = ensure_workspace_dirs(&app)?;
    subtitles::list_standalone_subtitles(Path::new(&dirs.subtitles))
}

#[tauri::command]
fn read_standalone_subtitle_cues(file_path: String) -> Result<Vec<SubtitleCue>, String> {
    let raw = std::fs::read_to_string(Path::new(&file_path))
        .map_err(|e| format!("Failed reading subtitle file '{file_path}': {e}"))?;
    Ok(subtitles::parse_subtitles(&raw))
}

// --- Phase 5 `.snote` Builder & Study Dictionary Commands ---

#[tauri::command]
fn load_study_dictionary(app: AppHandle) -> Result<StudyDictionary, String> {
    let dirs = ensure_workspace_dirs(&app)?;
    builder::dictionary::load_dictionary(Path::new(&dirs.dictionary))
}

#[tauri::command]
fn upsert_study_dictionary_entries(
    app: AppHandle,
    entries: Vec<StudyDictEntry>,
) -> Result<StudyDictionary, String> {
    let dirs = ensure_workspace_dirs(&app)?;
    builder::dictionary::upsert_entries(Path::new(&dirs.dictionary), entries)
}

#[tauri::command]
fn read_session_for_pipeline(session_dir: String) -> Result<SessionPipelineInput, String> {
    builder::load_session_for_pipeline(Path::new(&session_dir))
}

#[tauri::command]
fn build_snote_package(
    app: AppHandle,
    request: SnoteBuildRequest,
) -> Result<BuiltSnoteResult, String> {
    let dirs = ensure_workspace_dirs(&app)?;
    let built = builder::packager::build_snote_archive(
        Path::new(&dirs.library),
        Path::new(&dirs.dictionary),
        request,
    )?;
    let _ = search::index_single_snote_file(Path::new(&built.snote_path), Path::new(&dirs.search));
    Ok(built)
}

// --- Phase 7 Hybrid Search & RAG Commands ---

#[tauri::command]
fn rebuild_vault_search_index(app: AppHandle) -> Result<SearchVaultStats, String> {
    let dirs = ensure_workspace_dirs(&app)?;
    search::rebuild_vault_index(Path::new(&dirs.library), Path::new(&dirs.search))
}

#[tauri::command]
fn index_single_snote(app: AppHandle, snote_path: String) -> Result<SearchVaultStats, String> {
    let dirs = ensure_workspace_dirs(&app)?;
    search::index_single_snote_file(Path::new(&snote_path), Path::new(&dirs.search))
}

#[tauri::command]
fn hybrid_search_vault(
    app: AppHandle,
    request: HybridSearchRequest,
) -> Result<Vec<HybridSearchHit>, String> {
    let dirs = ensure_workspace_dirs(&app)?;
    Ok(search::query_vault(Path::new(&dirs.search), request))
}

#[tauri::command]
fn record_search_feedback(
    app: AppHandle,
    request: SearchFeedbackRequest,
) -> Result<SearchFeedbackResult, String> {
    let dirs = ensure_workspace_dirs(&app)?;
    search::record_feedback(Path::new(&dirs.search), request)
}

#[tauri::command]
fn get_search_vault_stats(app: AppHandle) -> Result<SearchVaultStats, String> {
    let dirs = ensure_workspace_dirs(&app)?;
    Ok(search::get_stats(Path::new(&dirs.search)))
}

// --- Phase 8 Obsidian Vault & Global Knowledge Graph Commands ---

#[tauri::command]
fn list_obsidian_vault_notes(app: AppHandle) -> Result<Vec<VaultNoteSummary>, String> {
    let dirs = ensure_workspace_dirs(&app)?;
    vault::list_vault_notes(Path::new(&dirs.vault))
}

#[tauri::command]
fn read_obsidian_vault_note(app: AppHandle, slug: String) -> Result<VaultNoteDocument, String> {
    let dirs = ensure_workspace_dirs(&app)?;
    vault::read_vault_note(Path::new(&dirs.vault), &slug)
}

#[tauri::command]
fn save_obsidian_vault_note(
    app: AppHandle,
    slug: String,
    content: String,
) -> Result<VaultNoteDocument, String> {
    let dirs = ensure_workspace_dirs(&app)?;
    vault::save_vault_note(Path::new(&dirs.vault), &slug, &content)
}

#[tauri::command]
fn build_global_knowledge_graph(app: AppHandle) -> Result<KnowledgeGraph, String> {
    let dirs = ensure_workspace_dirs(&app)?;
    graph::build_global_graph(
        Path::new(&dirs.library),
        Path::new(&dirs.vault),
        Path::new(&dirs.graph),
    )
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let initial_queue = PendingOpenQueue::default();

    for arg in std::env::args().skip(1) {
        push_if_snote_file(&initial_queue, &arg);
    }

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .manage(initial_queue)
        .manage(CaptureManager::default())
        .setup(|app| {
            let _ = ensure_workspace_dirs(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_app_info,
            list_workspace_dirs,
            get_pending_open_paths,
            open_snote_package,
            read_snote_text_entry,
            read_snote_image_data_url,
            list_capture_targets,
            start_capture_session,
            set_capture_pause,
            mark_manual_page,
            get_capture_status,
            stop_capture_session,
            get_default_detector_config,
            analyze_capture_session,
            preview_session_frame,
            diarize_session_audio,
            list_session_audio_chunks,
            read_audio_chunk_base64,
            export_session_subtitles,
            list_standalone_subtitles,
            read_standalone_subtitle_cues,
            load_study_dictionary,
            upsert_study_dictionary_entries,
            read_session_for_pipeline,
            build_snote_package,
            rebuild_vault_search_index,
            index_single_snote,
            hybrid_search_vault,
            record_search_feedback,
            get_search_vault_stats,
            list_obsidian_vault_notes,
            read_obsidian_vault_note,
            save_obsidian_vault_note,
            build_global_knowledge_graph
        ])
        .build(tauri::generate_context!())
        .expect("error while building AutoNotes Tauri application");

    app.run(|_app_handle, _event| {
        #[cfg(any(target_os = "macos", target_os = "ios"))]
        if let tauri::RunEvent::Opened { urls } = _event {
            let queue = _app_handle.state::<PendingOpenQueue>();
            for url in urls {
                if let Ok(path) = url.to_file_path() {
                    if let Some(path_str) = path.to_str() {
                        push_if_snote_file(&queue, path_str);
                    }
                }
            }
        }
    });
}
