//! Phase 3 Intelligent Local Page-Change Detector & Rolling 10-Second Buffer.
//!
//! Runs privately on low-RAM CPUs (Windows & Android) with zero heavy AI models:
//! - Learns the board's base background color so progressive teacher handwriting
//!   does NOT trigger false page flips.
//! - Uses 64-bit perceptual difference hashing (dHash) + background-shift analysis
//!   + custom bottom page-number ROI reading.
//! - Implements the 3-part accidental flip / swap-back rule:
//!   1. Debounce wait (`debounce_seconds`, default 4s) ignores accidental flips.
//!   2. Page-number memory (`5 -> 6 -> 5`) merges back into Page 5.
//!   3. Perceptual hash swap-back merges back into earlier slides even without numbers.
//! - Honors `manual_page_mark` events from Phase 2 (`Ctrl+Shift+M` / UI button).
//! - Maintains a rolling 10-second frame ring buffer and compresses the latest clean
//!   frame of each finished page to lossless WebP (`pages/p01.webp`, etc.).

pub mod roi_digits;

use image::imageops::FilterType;
use image::{DynamicImage, GenericImageView};
use roi_digits::{read_page_number, PageRoi};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};

/// Tunable configuration for the local page-change detector.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PageDetectorConfig {
    /// Custom normalized ROI (`0..1`) where the slide/page number appears.
    pub page_number_roi: PageRoi,
    /// Seconds to wait before locking in a detected page change (filters accidental flips).
    pub debounce_seconds: u64,
    /// Rolling buffer capacity in frames (1 fps -> 10 frames = 10 seconds).
    pub rolling_buffer_frames: usize,
    /// Minimum 64-bit dHash Hamming distance to treat a frame as a candidate new slide.
    pub flip_hash_threshold: u32,
    /// Maximum 64-bit dHash Hamming distance to treat a slide as a revisit to an earlier page.
    pub revisit_hash_threshold: u32,
    /// Minimum fraction of sampled pixels changing color to consider a slide flip.
    pub background_diff_threshold: f32,
    /// Minimum fraction of 6x4 spatial board tiles that must change for a visual flip
    /// (rejects localized teacher walking, physical handwriting, and webinar webcam PiP).
    #[serde(default = "default_tile_change_fraction")]
    pub min_changed_tile_fraction: f32,
    /// Maximum width in pixels for compressed final `pages/pXX.webp` snapshots.
    pub max_output_width: u32,
    /// When true, keeps only +/- `safety_frames_radius` frames around each locked page snapshot
    /// and deletes all other redundant raw frames to prevent multi-GB disk bloat.
    #[serde(default = "default_prune_frames")]
    pub prune_redundant_frames: bool,
    /// Number of neighbor frames to keep before and after each locked page snapshot (default +/- 5).
    #[serde(default = "default_safety_radius")]
    pub safety_frames_radius: usize,
}

fn default_prune_frames() -> bool {
    true
}

fn default_safety_radius() -> usize {
    5
}

fn default_tile_change_fraction() -> f32 {
    0.38
}

impl Default for PageDetectorConfig {
    fn default() -> Self {
        Self {
            page_number_roi: PageRoi::default(),
            debounce_seconds: 4,
            rolling_buffer_frames: 10,
            flip_hash_threshold: 14,
            revisit_hash_threshold: 8,
            background_diff_threshold: 0.22,
            min_changed_tile_fraction: 0.38,
            max_output_width: 1280,
            prune_redundant_frames: true,
            safety_frames_radius: 5,
        }
    }
}

/// One time span belonging to a logical page (a page can have multiple spans on revisit).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PageTimeSpan {
    pub page_id: u32,
    pub start_ms: u64,
    pub end_ms: u64,
    pub is_revisit: bool,
    pub trigger: String,
}

/// Metadata for each unique board page persisted in `page_timeline.json`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DetectedPage {
    pub page_id: u32,
    pub detected_page_number: Option<u32>,
    pub dhash_hex: String,
    pub base_bg_rgb: [u8; 3],
    pub image_file: String,
    pub image_bytes: u64,
    pub first_seen_ms: u64,
    pub last_seen_ms: u64,
    pub revisit_count: u32,
}

/// Complete output written to `<session_dir>/page_timeline.json`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PageTimeline {
    pub schema_version: String,
    pub session_dir: String,
    pub total_frames_analyzed: usize,
    pub debounced_accidental_flips: u32,
    pub revisit_merges: u32,
    pub manual_splits_applied: u32,
    #[serde(default)]
    pub frames_pruned: usize,
    pub pages: Vec<DetectedPage>,
    pub spans: Vec<PageTimeSpan>,
}

/// Lightweight summary of one captured frame held in the rolling 10-second ring buffer.
#[derive(Debug, Clone)]
pub struct FrameSample {
    pub elapsed_ms: u64,
    pub source_path: PathBuf,
    pub dhash: u64,
    pub edge_dhash: u64,
    pub tile_grid: [u8; 24],
    pub base_bg_rgb: [u8; 3],
    pub ink_ratio: f32,
    pub roi_page_number: Option<u32>,
}

#[derive(Debug, Clone)]
struct PendingCandidate {
    first_seen_ms: u64,
    sample: FrameSample,
    trigger: String,
}

/// Computes a 64-bit horizontal difference hash (dHash) from an image.
/// Extremely fast on CPU and robust to minor brightness/compression changes.
pub fn compute_dhash(img: &DynamicImage) -> u64 {
    let small = img.resize_exact(9, 8, FilterType::Triangle).to_luma8();
    let mut hash: u64 = 0;
    let mut bit = 0u32;
    for y in 0..8u32 {
        for x in 0..8u32 {
            let left = small.get_pixel(x, y)[0];
            let right = small.get_pixel(x + 1, y)[0];
            if left > right {
                hash |= 1u64 << bit;
            }
            bit += 1;
        }
    }
    hash
}

/// Computes a polarity-invariant 64-bit gradient/edge dHash so whiteboards,
/// blackboards, greenboards, and mixed webinar slides compare symmetrically.
pub fn compute_polarity_invariant_dhash(img: &DynamicImage) -> u64 {
    let small = img.resize_exact(10, 9, FilterType::Triangle).to_luma8();
    let mut grad = [[0u8; 9]; 8];
    for y in 0..8u32 {
        for x in 0..9u32 {
            let c = small.get_pixel(x, y)[0] as i32;
            let r = small.get_pixel(x + 1, y)[0] as i32;
            let d = small.get_pixel(x, y + 1)[0] as i32;
            grad[y as usize][x as usize] = ((c - r).abs() + (c - d).abs()).min(255) as u8;
        }
    }
    let mut hash: u64 = 0;
    let mut bit = 0u32;
    for y in 0..8usize {
        for x in 0..8usize {
            if grad[y][x] > grad[y][x + 1] {
                hash |= 1u64 << bit;
            }
            bit += 1;
        }
    }
    hash
}

/// Computes a 6x4 (24-tile) background-normalized contrast grid.
/// Comparing tiles isolates localized teacher movement, hand writing, or a webinar
/// webcam box (only 1-6 tiles change) from an actual full-board slide flip (>= 9 tiles).
pub fn compute_spatial_tile_grid(img: &DynamicImage, base_bg_rgb: [u8; 3]) -> [u8; 24] {
    let thumb = img.resize_exact(48, 32, FilterType::Triangle).to_rgb8();
    let mut grid = [0u8; 24];
    let bg_luma = ((base_bg_rgb[0] as i32) * 30
        + (base_bg_rgb[1] as i32) * 59
        + (base_bg_rgb[2] as i32) * 11)
        / 100;

    for ty in 0..4u32 {
        for tx in 0..6u32 {
            let mut contrast_sum: u32 = 0;
            let mut count: u32 = 0;
            for py in (ty * 8)..((ty + 1) * 8) {
                for px in (tx * 8)..((tx + 1) * 8) {
                    let p = thumb.get_pixel(px, py);
                    let luma = ((p[0] as i32) * 30 + (p[1] as i32) * 59 + (p[2] as i32) * 11) / 100;
                    contrast_sum += (luma - bg_luma).unsigned_abs();
                    count += 1;
                }
            }
            grid[(ty * 6 + tx) as usize] = (contrast_sum / count.max(1)).min(255) as u8;
        }
    }
    grid
}

/// Returns the fraction (`0.0..=1.0`) of 6x4 spatial tiles whose contrast changed significantly.
pub fn changed_tile_fraction(a: &[u8; 24], b: &[u8; 24]) -> f32 {
    let mut changed = 0u32;
    for i in 0..24 {
        if (a[i] as i32 - b[i] as i32).abs() >= 18 {
            changed += 1;
        }
    }
    (changed as f32) / 24.0
}

/// Hamming distance between two 64-bit perceptual hashes (0 = identical, 64 = opposite).
pub fn hamming_distance(a: u64, b: u64) -> u32 {
    (a ^ b).count_ones()
}

/// Estimates the dominant board background RGB color (quantized to 16-level buckets)
/// and the fraction of non-background "ink/writing" pixels.
pub fn estimate_board_bg_and_ink(img: &DynamicImage) -> ([u8; 3], f32) {
    let thumb = img.resize_exact(64, 36, FilterType::Nearest).to_rgb8();
    let mut buckets: HashMap<(u8, u8, u8), (u32, u64, u64, u64)> = HashMap::new();
    let total = (64 * 36) as f32;

    for p in thumb.pixels() {
        let key = (p[0] >> 4, p[1] >> 4, p[2] >> 4);
        let entry = buckets.entry(key).or_insert((0, 0, 0, 0));
        entry.0 += 1;
        entry.1 += p[0] as u64;
        entry.2 += p[1] as u64;
        entry.3 += p[2] as u64;
    }

    let best = buckets
        .values()
        .max_by_key(|v| v.0)
        .copied()
        .unwrap_or((1, 0, 0, 0));
    let bg = [
        (best.1 / best.0.max(1) as u64) as u8,
        (best.2 / best.0.max(1) as u64) as u8,
        (best.3 / best.0.max(1) as u64) as u8,
    ];

    let mut ink_pixels = 0u32;
    for p in thumb.pixels() {
        let dr = (p[0] as i32 - bg[0] as i32).abs();
        let dg = (p[1] as i32 - bg[1] as i32).abs();
        let db = (p[2] as i32 - bg[2] as i32).abs();
        if dr + dg + db > 75 {
            ink_pixels += 1;
        }
    }

    (bg, (ink_pixels as f32) / total)
}

fn color_distance_rgb(a: [u8; 3], b: [u8; 3]) -> f32 {
    let dr = (a[0] as f32 - b[0] as f32).abs();
    let dg = (a[1] as f32 - b[1] as f32).abs();
    let db = (a[2] as f32 - b[2] as f32).abs();
    (dr + dg + db) / (3.0 * 255.0)
}

/// Parses elapsed milliseconds from Phase 2 frame filename `f_000012_t000012000.png`.
pub fn parse_elapsed_ms_from_filename(path: &Path, fallback_index: usize) -> u64 {
    if let Some(stem) = path.file_stem().and_then(|s| s.to_str()) {
        if let Some((_, t_part)) = stem.split_once("_t") {
            if let Ok(ms) = t_part.parse::<u64>() {
                return ms;
            }
        }
    }
    (fallback_index as u64) * 1000
}

/// Reads `manual_page_mark` timestamps from `<session_dir>/events.jsonl`.
pub fn load_manual_marks(session_dir: &Path) -> Vec<u64> {
    let events_path = session_dir.join("events.jsonl");
    let Ok(raw) = std::fs::read_to_string(events_path) else {
        return Vec::new();
    };
    let mut marks = Vec::new();
    for line in raw.lines() {
        if let Ok(val) = serde_json::from_str::<serde_json::Value>(line) {
            if val.get("event").and_then(|v| v.as_str()) == Some("manual_page_mark") {
                if let Some(ms) = val
                    .get("data")
                    .and_then(|d| d.get("elapsed_ms"))
                    .and_then(|v| v.as_u64())
                {
                    marks.push(ms);
                }
            }
        }
    }
    marks.sort_unstable();
    marks
}

/// Saves a final clean board snapshot compressed as lossless WebP (max width capped).
fn save_compressed_page_webp(
    src_path: &Path,
    dest_path: &Path,
    max_width: u32,
) -> Result<u64, String> {
    let img = image::open(src_path)
        .map_err(|e| format!("Failed opening frame '{}': {e}", src_path.display()))?;
    let (w, h) = img.dimensions();
    let out_img = if w > max_width && max_width > 0 {
        let new_h = ((h as f64) * (max_width as f64 / w as f64)).round().max(1.0) as u32;
        img.resize(max_width, new_h, FilterType::Lanczos3)
    } else {
        img
    };

    out_img
        .save_with_format(dest_path, image::ImageFormat::WebP)
        .map_err(|e| format!("Failed encoding WebP '{}': {e}", dest_path.display()))?;

    let meta = std::fs::metadata(dest_path)
        .map_err(|e| format!("Failed stat on '{}': {e}", dest_path.display()))?;
    Ok(meta.len())
}

/// Stateful page detector engine suitable for both live streaming and batch session analysis.
pub struct PageDetectorEngine {
    config: PageDetectorConfig,
    rolling_buffer: VecDeque<FrameSample>,
    pages: Vec<DetectedPage>,
    page_hashes: HashMap<u32, u64>,
    page_numbers: HashMap<u32, u32>,
    page_best_frame: HashMap<u32, PathBuf>,
    spans: Vec<PageTimeSpan>,
    current_page_id: Option<u32>,
    current_span_start_ms: u64,
    current_span_revisit: bool,
    current_span_trigger: String,
    current_last_sample: Option<FrameSample>,
    pending: Option<PendingCandidate>,
    pub debounced_accidental_flips: u32,
    pub revisit_merges: u32,
    pub manual_splits_applied: u32,
}

impl PageDetectorEngine {
    pub fn new(config: PageDetectorConfig) -> Self {
        Self {
            config,
            rolling_buffer: VecDeque::with_capacity(12),
            pages: Vec::new(),
            page_hashes: HashMap::new(),
            page_numbers: HashMap::new(),
            page_best_frame: HashMap::new(),
            spans: Vec::new(),
            current_page_id: None,
            current_span_start_ms: 0,
            current_span_revisit: false,
            current_span_trigger: "initial".to_string(),
            current_last_sample: None,
            pending: None,
            debounced_accidental_flips: 0,
            revisit_merges: 0,
            manual_splits_applied: 0,
        }
    }

    /// Processes one 1-fps frame sample (plus optional manual page-break flag).
    pub fn push_frame(&mut self, sample: FrameSample, force_manual_split: bool) {
        // Maintain rolling 10-second ring buffer.
        let cap = self.config.rolling_buffer_frames.max(2);
        while self.rolling_buffer.len() >= cap {
            self.rolling_buffer.pop_front();
        }
        self.rolling_buffer.push_back(sample.clone());

        // First frame initializes Page 1.
        if self.current_page_id.is_none() {
            let pid = self.create_new_page(&sample);
            self.current_page_id = Some(pid);
            self.current_span_start_ms = sample.elapsed_ms;
            self.current_span_revisit = false;
            self.current_span_trigger = "initial".to_string();
            self.current_last_sample = Some(sample);
            return;
        }

        // Manual override immediately commits a new page boundary.
        if force_manual_split {
            self.pending = None;
            self.manual_splits_applied += 1;
            self.commit_transition(&sample, "manual_mark");
            return;
        }

        let current_ref = self.current_last_sample.clone().unwrap();
        let (is_different, trigger) = self.is_candidate_flip(&current_ref, &sample);

        if !is_different {
            // If we had a pending candidate and returned to the original slide before debounce,
            // count it as an accidental flip and ignore it!
            if self.pending.is_some() {
                self.pending = None;
                self.debounced_accidental_flips += 1;
            }
            // Update the current page's latest clean snapshot & dHash as teacher writes.
            if let Some(pid) = self.current_page_id {
                self.update_active_page_snapshot(pid, &sample);
            }
            self.current_last_sample = Some(sample);
            return;
        }

        // Frame looks different -> debounce for `debounce_seconds`.
        let debounce_ms = self.config.debounce_seconds.saturating_mul(1000);
        match &mut self.pending {
            None => {
                if debounce_ms == 0 {
                    self.commit_transition(&sample, &trigger);
                } else {
                    self.pending = Some(PendingCandidate {
                        first_seen_ms: sample.elapsed_ms,
                        sample,
                        trigger,
                    });
                }
            }
            Some(cand) => {
                let held_ms = sample.elapsed_ms.saturating_sub(cand.first_seen_ms);
                // Keep tracking the latest frame of the candidate slide.
                cand.sample = sample.clone();
                if held_ms >= debounce_ms {
                    let chosen_trigger = cand.trigger.clone();
                    self.pending = None;
                    self.commit_transition(&sample, &chosen_trigger);
                }
            }
        }
    }

    fn is_candidate_flip(&self, current: &FrameSample, incoming: &FrameSample) -> (bool, String) {
        // Signal 1: Clear ROI page-number change (highest confidence across any board style).
        if let (Some(p_old), Some(p_new)) = (current.roi_page_number, incoming.roi_page_number) {
            if p_old != p_new {
                return (true, format!("roi_page_number:{p_old}->{p_new}"));
            }
        }

        // Signal 2: Major board/webinar background polarity or color shift.
        let bg_diff = color_distance_rgb(current.base_bg_rgb, incoming.base_bg_rgb);
        if bg_diff >= self.config.background_diff_threshold {
            return (true, format!("background_shift:{bg_diff:.2}"));
        }

        // Signal 3: Spatial 6x4 tile check + polarity-invariant dHash.
        // Rejects localized teacher walking across the board, hand writing, or a webcam PiP corner.
        let tile_frac = changed_tile_fraction(&current.tile_grid, &incoming.tile_grid);
        let luma_dist = hamming_distance(current.dhash, incoming.dhash);
        let edge_dist = hamming_distance(current.edge_dhash, incoming.edge_dhash);
        let combined_dist = luma_dist.max(edge_dist);

        if combined_dist >= self.config.flip_hash_threshold {
            if tile_frac > 0.0
                && tile_frac < self.config.min_changed_tile_fraction
                && combined_dist < self.config.flip_hash_threshold + 12
            {
                return (false, String::new());
            }

            let ink_delta = (incoming.ink_ratio - current.ink_ratio).abs();
            if bg_diff < 0.04
                && ink_delta < 0.06
                && tile_frac < self.config.min_changed_tile_fraction
                && combined_dist < self.config.flip_hash_threshold + 8
            {
                return (false, String::new());
            }

            return (
                true,
                format!("layout_flip:dhash={combined_dist},tiles={:.0}%", tile_frac * 100.0),
            );
        }

        (false, String::new())
    }

    fn commit_transition(&mut self, incoming: &FrameSample, trigger: &str) {
        let prev_pid = self.current_page_id.unwrap();
        let prev_end_ms = self
            .current_last_sample
            .as_ref()
            .map(|s| s.elapsed_ms)
            .unwrap_or(incoming.elapsed_ms);

        // Close previous page span.
        self.spans.push(PageTimeSpan {
            page_id: prev_pid,
            start_ms: self.current_span_start_ms,
            end_ms: prev_end_ms.max(self.current_span_start_ms),
            is_revisit: self.current_span_revisit,
            trigger: self.current_span_trigger.clone(),
        });

        // Check Rule 2 (Page-Number Memory) and Rule 3 (dHash Swap-Back).
        let revisit_pid = self.find_existing_page_match(incoming, prev_pid);

        if let Some((existing_pid, match_reason)) = revisit_pid {
            self.revisit_merges += 1;
            if let Some(p) = self.pages.iter_mut().find(|p| p.page_id == existing_pid) {
                p.revisit_count += 1;
                p.last_seen_ms = incoming.elapsed_ms;
            }
            self.update_active_page_snapshot(existing_pid, incoming);
            self.current_page_id = Some(existing_pid);
            self.current_span_start_ms = incoming.elapsed_ms;
            self.current_span_revisit = true;
            self.current_span_trigger = format!("{trigger} ({match_reason})");
            self.current_last_sample = Some(incoming.clone());
        } else {
            let new_pid = self.create_new_page(incoming);
            self.current_page_id = Some(new_pid);
            self.current_span_start_ms = incoming.elapsed_ms;
            self.current_span_revisit = false;
            self.current_span_trigger = trigger.to_string();
            self.current_last_sample = Some(incoming.clone());
        }
    }

    fn find_existing_page_match(
        &self,
        incoming: &FrameSample,
        exclude_pid: u32,
    ) -> Option<(u32, &'static str)> {
        // Rule 2: Exact page-number memory match (e.g., 5 -> 6 -> 5).
        if let Some(num) = incoming.roi_page_number {
            if let Some(&pid) = self.page_numbers.get(&num) {
                if pid != exclude_pid {
                    return Some((pid, "page_number_revisit"));
                }
            }
        }

        // Rule 3: Visual dHash swap-back match (even without readable page number).
        let mut best: Option<(u32, u32)> = None;
        for (&pid, &stored_hash) in &self.page_hashes {
            if pid == exclude_pid {
                continue;
            }
            let dist = hamming_distance(stored_hash, incoming.dhash);
            if dist <= self.config.revisit_hash_threshold {
                if best.map(|b| dist < b.1).unwrap_or(true) {
                    best = Some((pid, dist));
                }
            }
        }
        best.map(|(pid, _)| (pid, "dhash_swap_back"))
    }

    fn create_new_page(&mut self, sample: &FrameSample) -> u32 {
        let pid = (self.pages.len() as u32) + 1;
        self.page_hashes.insert(pid, sample.dhash);
        if let Some(num) = sample.roi_page_number {
            self.page_numbers.entry(num).or_insert(pid);
        }
        self.page_best_frame.insert(pid, sample.source_path.clone());
        self.pages.push(DetectedPage {
            page_id: pid,
            detected_page_number: sample.roi_page_number,
            dhash_hex: format!("{:016x}", sample.dhash),
            base_bg_rgb: sample.base_bg_rgb,
            image_file: format!("pages/p{pid:02}.webp"),
            image_bytes: 0,
            first_seen_ms: sample.elapsed_ms,
            last_seen_ms: sample.elapsed_ms,
            revisit_count: 0,
        });
        pid
    }

    fn update_active_page_snapshot(&mut self, pid: u32, sample: &FrameSample) {
        self.page_hashes.insert(pid, sample.dhash);
        self.page_best_frame.insert(pid, sample.source_path.clone());
        if let Some(num) = sample.roi_page_number {
            self.page_numbers.entry(num).or_insert(pid);
        }
        if let Some(page) = self.pages.iter_mut().find(|p| p.page_id == pid) {
            page.last_seen_ms = sample.elapsed_ms;
            page.dhash_hex = format!("{:016x}", sample.dhash);
            if page.detected_page_number.is_none() {
                page.detected_page_number = sample.roi_page_number;
            }
        }
    }

    /// Closes the final active span and returns `(pages, spans, best_frame_map)`.
    pub fn finish(mut self) -> (Vec<DetectedPage>, Vec<PageTimeSpan>, HashMap<u32, PathBuf>) {
        if let Some(pid) = self.current_page_id {
            let end_ms = self
                .current_last_sample
                .as_ref()
                .map(|s| s.elapsed_ms)
                .unwrap_or(self.current_span_start_ms);
            self.spans.push(PageTimeSpan {
                page_id: pid,
                start_ms: self.current_span_start_ms,
                end_ms: end_ms.max(self.current_span_start_ms),
                is_revisit: self.current_span_revisit,
                trigger: self.current_span_trigger,
            });
        }
        (self.pages, self.spans, self.page_best_frame)
    }
}

/// Runs the Phase 3 detector over a Phase 2 capture session directory, writes
/// compressed final `pages/pXX.webp` snapshots and `page_timeline.json`.
pub fn analyze_session_dir(
    session_dir: &Path,
    config: PageDetectorConfig,
) -> Result<PageTimeline, String> {
    let frames_dir = session_dir.join("frames");
    if !frames_dir.is_dir() {
        return Err(format!(
            "No frames/ directory found inside session '{}'.",
            session_dir.display()
        ));
    }

    let mut frame_paths: Vec<PathBuf> = std::fs::read_dir(&frames_dir)
        .map_err(|e| format!("Failed listing frames/: {e}"))?
        .filter_map(|entry| entry.ok().map(|e| e.path()))
        .filter(|p| {
            p.extension()
                .and_then(|e| e.to_str())
                .map(|ext| matches!(ext.to_ascii_lowercase().as_str(), "png" | "jpg" | "jpeg" | "webp"))
                .unwrap_or(false)
        })
        .collect();
    frame_paths.sort();

    if frame_paths.is_empty() {
        return Err("No captured frame images found in frames/.".to_string());
    }

    let manual_marks = load_manual_marks(session_dir);
    let mut mark_cursor = 0usize;
    let max_width = config.max_output_width;
    let roi = config.page_number_roi;
    let prune_enabled = config.prune_redundant_frames;
    let safety_radius = config.safety_frames_radius;

    let mut engine = PageDetectorEngine::new(config);
    let total_frames = frame_paths.len();

    for (idx, fpath) in frame_paths.iter().enumerate() {
        let img = image::open(fpath)
            .map_err(|e| format!("Failed decoding frame '{}': {e}", fpath.display()))?;
        let elapsed_ms = parse_elapsed_ms_from_filename(fpath, idx);
        let dhash = compute_dhash(&img);
        let edge_dhash = compute_polarity_invariant_dhash(&img);
        let (base_bg_rgb, ink_ratio) = estimate_board_bg_and_ink(&img);
        let tile_grid = compute_spatial_tile_grid(&img, base_bg_rgb);
        let roi_page_number = read_page_number(&img, roi).map(|(num, _)| num);

        let mut force_manual = false;
        while mark_cursor < manual_marks.len() && manual_marks[mark_cursor] <= elapsed_ms {
            force_manual = true;
            mark_cursor += 1;
        }

        engine.push_frame(
            FrameSample {
                elapsed_ms,
                source_path: fpath.clone(),
                dhash,
                edge_dhash,
                tile_grid,
                base_bg_rgb,
                ink_ratio,
                roi_page_number,
            },
            force_manual,
        );
    }

    let debounced = engine.debounced_accidental_flips;
    let merges = engine.revisit_merges;
    let manual_splits = engine.manual_splits_applied;
    let (mut pages, spans, best_frames) = engine.finish();

    let pages_out_dir = session_dir.join("pages");
    std::fs::create_dir_all(&pages_out_dir)
        .map_err(|e| format!("Failed creating pages/ output dir: {e}"))?;

    for page in &mut pages {
        if let Some(src) = best_frames.get(&page.page_id) {
            let dest = session_dir.join(&page.image_file);
            page.image_bytes = save_compressed_page_webp(src, &dest, max_width)?;
        }
    }

    // Rolling ±5 safety frame pruning: keep only best frame +/- safety_radius per page
    let mut frames_pruned = 0usize;
    if prune_enabled && frame_paths.len() > (safety_radius * 2 + 1) {
        let mut keep_indices = std::collections::HashSet::new();
        for best_path in best_frames.values() {
            if let Some(pos) = frame_paths.iter().position(|p| p == best_path) {
                let start = pos.saturating_sub(safety_radius);
                let end = (pos + safety_radius).min(frame_paths.len() - 1);
                for k in start..=end {
                    keep_indices.insert(k);
                }
            }
        }
        // Always keep frame #0 for ROI calibration preview
        keep_indices.insert(0);
        for (idx, fpath) in frame_paths.iter().enumerate() {
            if !keep_indices.contains(&idx) && std::fs::remove_file(fpath).is_ok() {
                frames_pruned += 1;
            }
        }
    }

    let timeline = PageTimeline {
        schema_version: "1.0".to_string(),
        session_dir: session_dir.to_string_lossy().to_string(),
        total_frames_analyzed: total_frames,
        debounced_accidental_flips: debounced,
        revisit_merges: merges,
        manual_splits_applied: manual_splits,
        frames_pruned,
        pages,
        spans,
    };

    let out_json = serde_json::to_string_pretty(&timeline)
        .map_err(|e| format!("Failed serializing page_timeline.json: {e}"))?;
    std::fs::write(session_dir.join("page_timeline.json"), out_json)
        .map_err(|e| format!("Failed writing page_timeline.json: {e}"))?;

    Ok(timeline)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mk_sample(t_sec: u64, dhash: u64, bg: [u8; 3], ink: f32, roi_num: Option<u32>) -> FrameSample {
        FrameSample {
            elapsed_ms: t_sec * 1000,
            source_path: PathBuf::from(format!("frames/f_{t_sec:06}.png")),
            dhash,
            edge_dhash: dhash,
            tile_grid: [0u8; 24],
            base_bg_rgb: bg,
            ink_ratio: ink,
            roi_page_number: roi_num,
        }
    }

    #[test]
    fn ignores_localized_teacher_movement_on_whiteboard_and_blackboard() {
        let cfg = PageDetectorConfig {
            debounce_seconds: 1,
            ..Default::default()
        };
        let mut eng = PageDetectorEngine::new(cfg);

        let base_tiles = [10u8; 24];
        let mut teacher_walking_tiles = base_tiles;
        teacher_walking_tiles[2] = 95;
        teacher_walking_tiles[8] = 110;
        teacher_walking_tiles[14] = 100;
        teacher_walking_tiles[20] = 88;

        for t in 0..=2 {
            let mut s = mk_sample(t, 0x00FF_00FF_00FF_00FF, [248, 248, 245], 0.12, None);
            s.tile_grid = base_tiles;
            eng.push_frame(s, false);
        }
        for t in 3..=6 {
            let mut s = mk_sample(t, 0x00FF_00FF_FFFF_00FF, [248, 248, 245], 0.16, None);
            s.tile_grid = teacher_walking_tiles;
            eng.push_frame(s, false);
        }

        let (pages, _, _) = eng.finish();
        assert_eq!(pages.len(), 1, "Localized teacher motion/handwriting must NOT trigger a page flip");
    }

    #[test]
    fn debounces_accidental_flip_and_merges_revisits() {
        let cfg = PageDetectorConfig {
            debounce_seconds: 3,
            ..Default::default()
        };
        let mut eng = PageDetectorEngine::new(cfg);

        // Slide 1 (Page 5): t=0..3s
        for t in 0..=3 {
            eng.push_frame(mk_sample(t, 0x00FF_00FF_00FF_00FF, [20, 28, 40], 0.05 + t as f32 * 0.01, Some(5)), false);
        }
        // Accidental 2-second flip to Page 6 at t=4..5s, then right back to Page 5 at t=6s
        eng.push_frame(mk_sample(4, 0xFFFF_0000_FFFF_0000, [20, 28, 40], 0.10, Some(6)), false);
        eng.push_frame(mk_sample(5, 0xFFFF_0000_FFFF_0000, [20, 28, 40], 0.10, Some(6)), false);
        eng.push_frame(mk_sample(6, 0x00FF_00FF_00FF_00FF, [20, 28, 40], 0.09, Some(5)), false);
        assert_eq!(eng.debounced_accidental_flips, 1);

        // Real flip to Page 6 held for 4 seconds (t=7..10s)
        for t in 7..=10 {
            eng.push_frame(mk_sample(t, 0xFFFF_0000_FFFF_0000, [20, 28, 40], 0.12, Some(6)), false);
        }
        // Swap back to Page 5 held for 4 seconds (t=11..14s) -> must merge into page_id 1!
        for t in 11..=14 {
            eng.push_frame(mk_sample(t, 0x00FF_00FF_00FF_00FF, [20, 28, 40], 0.11, Some(5)), false);
        }

        let merges = eng.revisit_merges;
        let (pages, spans, _) = eng.finish();
        assert_eq!(pages.len(), 2, "Should only have 2 unique pages, not 3");
        assert_eq!(merges, 1);
        assert_eq!(spans.len(), 3);
        assert_eq!(spans[0].page_id, 1);
        assert_eq!(spans[1].page_id, 2);
        assert_eq!(spans[2].page_id, 1);
        assert!(spans[2].is_revisit);
    }

    #[test]
    fn merges_visual_swap_back_without_page_numbers() {
        let cfg = PageDetectorConfig {
            debounce_seconds: 2,
            ..Default::default()
        };
        let mut eng = PageDetectorEngine::new(cfg);

        for t in 0..=2 {
            eng.push_frame(mk_sample(t, 0xAAAA_5555_AAAA_5555, [15, 20, 30], 0.08, None), false);
        }
        for t in 3..=6 {
            eng.push_frame(mk_sample(t, 0x0F0F_F0F0_0F0F_F0F0, [240, 240, 240], 0.12, None), false);
        }
        // Return to Slide 1 with 2 bits flipped (within revisit_hash_threshold=8)
        for t in 7..=10 {
            eng.push_frame(mk_sample(t, 0xAAAA_5555_AAAA_5556, [15, 20, 30], 0.09, None), false);
        }

        let merges = eng.revisit_merges;
        let (pages, spans, _) = eng.finish();
        assert_eq!(pages.len(), 2);
        assert_eq!(merges, 1);
        assert_eq!(spans.last().unwrap().page_id, 1);
    }
}
