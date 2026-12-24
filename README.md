# AutoNotes

Free, open-source, browser-independent lecture note maker, built-in Obsidian-compatible Markdown studio, hybrid RAG search engine, and interactive `.snote` viewer for **Windows** and **Android** (built with **Tauri 2**).

> **Educational Purpose & Disclaimer:** AutoNotes is developed strictly as an independent, personal **educational tool**. It is **not affiliated with, endorsed by, or connected to any coaching institute or streaming platform**. It contains **no copyrighted lecture content** and **zero DRM-bypass code**. This software is provided **"AS IS" without warranty or liability of any kind**—users are solely responsible for complying with the Terms of Service of any platform they use, applicable local laws, and keeping their own API keys private.

---

## Key Features (v1.2.0)

* **Universal OS-Level Capture + Floating Controls (Windows & Android):**
  * Browser-independent screen & playback audio capture (Windows Graphics Capture + WASAPI loopback; Android 10–15+ `MediaProjection` + `AudioPlaybackCapture`) with independent **Pause Video**, **Pause Audio**, **Pause Both**, and `Ctrl+Shift+M` manual page-flip controls.
  * **Floating Lecture Controls:** Draggable Android overlay bubble (`SYSTEM_ALERT_WINDOW`) and always-on-top Windows Mini-HUD so you can pause video/audio, mark page flips, or stop recording without leaving your lecture.
* **Smart Auto Page-Flip Detector (Whiteboards, Blackboards & Webinars):** Polarity-invariant edge/layout hashing + `6x4` spatial tile motion masking ignores localized teacher walking, physical handwriting, and webcam PiP corners; supports draggable ROI slide-number matching, accidental-flip debounce, `5 -> 6 -> 5` / dHash swap-back merging, and lossless WebP compression.
* **Hinglish STT, Diarization & Standalone Subtitle Player:** Pure-Rust CPU speaker diarization (`[Teacher]`, `[Student A]`, `[Overlap: Teacher + Student A]`), BYO-key Hinglish STT (`Sarvam AI saaras:v4`, `Groq Whisper`), standalone `.srt`/`.vtt` export, and **"Tap Yes" recorded video auto-sync**.
* **Multi-Provider AI Model & Key Router (Per-Task, Per-Subject & Per-Batch):** Save one or multiple named API Key / Endpoint profiles (**OpenRouter**, **Google AI Studio Gemini**, **Groq**, **DeepSeek**, **Alibaba Qwen / DashScope**, **Moonshot Kimi**, **Zhipu GLM**, **SiliconFlow**, or **Custom OpenAI-compatible**). Reuse the same key or pick different keys, endpoints, and models per task, subject/track, and batch.
* **Dual-Mode `.snote` Packages (with `fallback.pdf` & `index.html`):** Full Smart Notes and Personal Notes, offline LaTeX math, animated Manim-style SVG diagrams, click-to-define Study Dictionary popovers, and dynamic bounding-box overlays.
* **3-Layer Hybrid Search & Auto-Learning RAG (`Ctrl+K`):** Combines Okapi BM25 keywords, factual line multi-tags, local 128-dim vectors, and Damerau-Levenshtein typo recovery via RRF across 1 to 100s of `.snote` files.
* **Built-in Obsidian Studio & Knowledge Graphs:** Local `vault/*.md` split-pane Markdown editor/preview with `[[wikilinks]]`, backlinks, callouts, math, 1-click `.snote` -> `.md` export, and interactive HTML5 Canvas Local + Global Knowledge Graphs.
* **In-App Demo, Guided Tutorial, Theme Studio & Developer Mode:** Built-in interactive walkthrough (with Skip & Replay), 1-click Demo Note, 6 customizable Theme Studio presets, and an optional Developer Mode toggle (off by default).

---

## Build `.exe` & `.apk` for Free (GitHub Actions)

1. Push this repository to a public GitHub repo (`main` branch).
2. **CI Checks** runs automatically.
3. Open the **Actions** tab and run:
   * **Build Windows Installer (.exe / .msi)**
   * **Build Android APK** (choose `aarch64` for modern 64-bit Android phones).

---

## License

Licensed under the **GNU General Public License v3.0 or later (`GPL-3.0-or-later`)** — see [`LICENSE`](LICENSE) for details.

---

## What's New in v1.2.0

* **Huge Storage Savings (Windows + Android):** Live 1-fps frames now save as compressed JPEG (Q82, max 1280px) instead of heavy PNGs, page detection keeps only **±5 safety candidate frames** per locked page and prunes the rest, and Auto-Subtitles automatically deletes raw `.wav` chunks in rolling batches of **5 completed chunks**.
* **Zero-Path Session Workflow:** Every capture session receives an automatic serial ID (`A1`–`A10000`, `B1`–…). Pick sessions from a searchable dropdown (by serial ID, teacher, class, subject, or topic) or click **Browse `session.json`**—raw folder paths stay tucked inside Developer Mode.
* **Auto-Start Subtitles:** Toggle automatic subtitle & diarization generation right inside the Capture view.
* **Visible Android Storage (`Documents/AutoNotes/`):** User-facing `library/`, `vault/`, `subtitles/`, `dictionary/`, `graph/`, `exports/`, and `backups/` folders are stored in `Documents/AutoNotes/` on Android when permitted by the OS (with automatic fallback to internal storage).
* **Full Backup/Restore (`.zip`) & Direct Exports:** One-tap full backup/restore ZIP in Settings plus direct export buttons for `.snote`, Obsidian `.md`, `.srt`, and Knowledge Graph JSON/PNG.
* **Windows Uninstaller Shortcut & Cloud Sync (Beta):** NSIS installer includes a Start Menu **Uninstall AutoNotes** shortcut (`src-tauri/nsis/hooks.nsh`), plus an opt-in **Cloud Sync Notes (Beta)** client via Supabase REST.
