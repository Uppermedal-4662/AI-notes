# AutoNotes

Free, open-source, browser-independent lecture note maker, built-in Obsidian-compatible Markdown studio, hybrid RAG search engine, and interactive `.snote` viewer for **Windows** and **Android** (built with **Tauri 2**).

> **Educational Purpose & Disclaimer:** AutoNotes is developed strictly as an independent, personal **educational tool**. It is **not affiliated with, endorsed by, or connected to any coaching institute or streaming platform**. It contains **no copyrighted lecture content** and **zero DRM-bypass code**. This software is provided **"AS IS" without warranty or liability of any kind**—users are solely responsible for complying with the Terms of Service of any platform they use, applicable local laws, and keeping their own API keys private.

---

## Key Features (v1.0.0)

* **Universal OS-Level Capture (Windows & Android):** Browser-independent screen & playback audio capture (Windows Graphics Capture + WASAPI speaker loopback; Android `MediaProjection` + `AudioPlaybackCapture` for Android 10+) with independent **Pause Video**, **Pause Audio**, and **Pause Both** controls plus a `Ctrl+Shift+M` manual page-flip marker.
* **Intelligent Local Page-Change Detector:** Learns base board background color (ignores progressive handwriting), reads slide numbers from a custom draggable **ROI crop box** (`5×7` local digit matcher), debounces accidental flips, merges `5 → 6 → 5` and perceptual-hash (`dHash`) swap-backs, and saves compressed lossless WebP snapshots (`pages/pXX.webp`).
* **Hinglish STT, Diarization & Standalone Subtitle Player:** Pure-Rust CPU speaker diarization (`[Teacher]`, `[Student A]`, `[Overlap: Teacher + Student A]`), BYO-key Hinglish STT (`Sarvam AI saaras:v4`, `Groq Whisper`), standalone `.srt`/`.vtt` export, live overlay, and **"Tap Yes" recorded video auto-sync**.
* **Multi-Provider, Per-Task & Per-Subject AI Router:** Plug in **OpenRouter**, **Google AI Studio (Gemini)**, **Groq**, **DeepSeek**, **Alibaba Qwen / DashScope**, **Moonshot Kimi**, **Zhipu GLM**, **SiliconFlow**, or any **Custom OpenAI-compatible** endpoint. Assign different models per task (`subtitle_summary`, `smart_notes`, `personal_notes`, `manim_diagram`, `dict_definition`, `stt_cleanup`) and per subject/track (`Physics`, `Chemistry`, `Mathematics`, `Formal JEE`, `Olympiad Maths`, `Olympiad Physics`, etc.).
* **Dual-Mode `.snote` Packages (with `fallback.pdf` & `index.html`):**
  * **Smart Notes:** Long-form theory, page summaries, exam points, doubts/Q&A, brainstorming, quizzes, teacher tricks, assignments, and a persistent **Notes for Next Class** checklist.
  * **Personal Notes:** Interleaved teacher board slides (single or paired) followed by concise revision summaries.
  * Includes offline LaTeX math (auto-uses local KaTeX if bundled), Manim-style procedural SVG diagrams, click-to-define **Study Dictionary** popovers, and dynamic numbered **bounding-box overlays**.
* **3-Layer Hybrid Search & Auto-Learning RAG (`Ctrl+K`):** Combines Okapi BM25 keywords, factual line-level multi-tags, local 128-dim vector similarity, and Damerau-Levenshtein typo recovery via RRF across 1 to 100s of `.snote` files. Enforces **Offline-Immutable** (app learns globally; `.snote` stays untouched) vs. **Cloud-Mutable** policies.
* **Built-in Obsidian Studio & Knowledge Graphs:** Local `vault/*.md` split-pane Markdown editor/preview with `[[wikilinks]]`, automatic backlinks, callouts, LaTeX math, 1-click `.snote` → `.md` conversion, and interactive HTML5 Canvas **Local + Global Knowledge Graphs**.
* **Post-Install Theme & Layout Studio:** Customize presets, colors, fonts, font size, corner radius, width, and density anytime after installing the `.exe` or `.apk` (with Theme JSON import/export).

---

## Build `.exe` & `.apk` for Free (GitHub Actions)

1. Push this repository to a public GitHub repo (`main` branch).
2. **CI Checks** runs automatically (validates JSON, schemas, Python scripts, JS syntax, `cargo fmt`, `cargo test`, and `cargo clippy`).
3. Open the **Actions** tab and run:
   * **Build Windows Installer (.exe / .msi)**
   * **Build Android APK** (automatically injects `.snote` file associations and Android 10–15+ `MediaProjection` capture service).

---

## License

Licensed under the **GNU General Public License v3.0 or later (`GPL-3.0-or-later`)** — see [`LICENSE`](LICENSE) for details. If you modify and redistribute AutoNotes, you must release your modifications under the same GPL-3.0 license.
