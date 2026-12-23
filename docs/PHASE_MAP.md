# AutoNotes 8-Phase Build Map

| Phase | Scope | Status |
|---|---|---|
| **Phase 1** | Repo skeleton, Tauri 2 config, `.snote` v1.0 schemas, safe pure-Rust `.snote` reader + unit tests, desktop/Android file-association plumbing, offline UI shell, synthetic test generator, GitHub Actions CI/CD | **Done** |
| **Phase 2** | OS-level capture engine (Windows Graphics Capture + WASAPI loopback; Android `MediaProjection` + `AudioPlaybackCapture`) with independent **Pause Video**, **Pause Audio**, and **Pause Both** controls | Planned |
| **Phase 3** | Intelligent local page-change detector (base board color diff, page-number ROI OCR crop box, perceptual-hash swap-back merging, debounce wait, manual hotkey override, rolling 10s screenshot buffer + WebP compression) | Planned |
| **Phase 4** | Hinglish STT integration + lightweight CPU speaker diarization (`[Teacher]`, `[Student A]`, `[Overlap]`) + standalone `.srt`/`.vtt` file writer & live/recorded auto-sync subtitle overlay player | Planned |
| **Phase 5** | Post-class & 10-15 minute checkpoint AI pipeline (OpenRouter BYO-key, source-locked zero-hallucination Smart + Personal `.snote` builders, persistent Study Dictionary with context adaptation, short `fallback.pdf` exporter) | Planned |
| **Phase 6** | Full interactive note viewer (KaTeX math, Manim-style procedural SVG/Canvas diagrams, click-to-define popovers, dynamic bounding-box overlays, interleaved single/paired board page renderer, teacher tricks, quizzes, next-class checklist) | Planned |
| **Phase 7** | 3-layer hybrid offline search/RAG (SQLite FTS5 keyword BM25 + factual line-level multi-tags + tiny local vector/scorer + fuzzy/RRF ranking + offline app-only vs cloud-mutable auto-learning split) | Planned |
| **Phase 8** | Local (per-`.snote`) & global (vault-wide) Obsidian-style knowledge graphs, Android signing/F-Droid submission polish, end-to-end QA, and final release packaging | Planned |
