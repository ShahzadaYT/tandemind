# Tandemind v2 Redesign — Claude Code Execution Handoff

> **Copy-paste this prompt into Claude Code to start building:**
>
> ```text
> Read D:\AI\tandemind-tune\docs\redesign-v2\00-CLAUDE-HANDOFF.md and the four companion specs (01-UI-DESIGN-SYSTEM.md, 02-MULTIMODAL-ARCHITECTURE.md, 03-VOICE-AND-SEARCH-ARCHITECTURE.md, 04-FILE-AND-INTEGRATION-MAP.md) plus mockup.html. Work in D:\AI\tandemind-tune (branch tune-moe-cache). Do NOT clobber the uncommitted v1.3.4 changes in engine.ts, agent.ts, routes/mcp.ts, private-text.ts, or engine-manager.test.ts. Execute Phase 1 -> Phase 5 in order, verifying each phase's exit criteria before moving to the next.
> ```

---

## 0. Context & Ground Truth

- **Active repository worktree:** `D:\AI\tandemind-tune` (branch `tune-moe-cache`, v1.3.4).
  - Do **not** work in `D:\AI\local-hub` (`main` is 23 commits behind).
  - Preserve uncommitted v1.3.4 work already in `D:\AI\tandemind-tune`:
    - `server/src/services/engine.ts`
    - `server/src/services/agent.ts`
    - `server/src/routes/mcp.ts`
    - `server/src/services/private-text.ts`
    - `server/src/__tests__/services/engine-manager.test.ts`
- **Hardware & Runtime Constraints:**
  - Single GPU: **RTX 4080 Super (16 GB VRAM)** on Windows 11.
  - Qwen4 35B runs via `llama-server` with `--n-cpu-moe 41 --moe-cache-mib 2000` (~5–7.8 GB VRAM + `mmproj` vision projector).
  - **FFmpeg & FFprobe** are already installed on Windows PATH (`Gyan.FFmpeg`).
  - `sharp` and `multer` are already installed in `server/package.json`.

## 1. Root Causes Diagnosed (Why Tandemind Feels Broken Today)

1. **Local Vision Broken for Qwen4:** `server/src/services/engine.ts` detects `mmproj` and passes `--mmproj` to `llama-server`, **but** `server/src/services/local-lane.ts` (`connectLocalBackend`) calls `registerCustomModels()` without `supportsVision: Boolean(model.mmproj)`, and `custom-model-register.ts` defaults `supports_vision` to `0`. Result: Qwen4 is never flagged vision-capable in SQLite, router, or UI.
2. **No Built-In Voice / Voice Search / TTS:** `client/src/lib/transcription.ts` only enables the mic when a cloud key has `modality === 'transcription' && enabled && keyCount > 0`. `LiquidComposer` hides the mic (`showMic = !hasContent`) whenever text or an attachment is present. There is no local CPU Whisper fallback, no 1-click Voice Search, no TTS read-aloud, and no hands-free Voice Mode.
3. **No Video, Rich Docs, Code, or Audio Attachments:** `client/src/lib/attachments.ts` only accepts 4 image MIME types (downscaled to 1024 px / 1.2 MB for cloud free tiers) and 7 plain text extensions (`txt`, `md`, `csv`, `tsv`, `json`, `log`). No video, PDF, DOCX, XLSX, PPTX, code files, or audio files.
4. **Cramped, Dated UI:** Inherited FreeLLMAPI admin-dashboard chrome, double sidebar (224 px app nav + `ConversationSidebar`) + `SettingsRail` squeezing chat into a narrow center column, sterile 4-card `HomePage.tsx`, `liquid-gooey` SVG blur gimmick forcing a flat opaque `--muted` composer blob, unreadable `text-[10px]` traces, and a 1,632-line `PlaygroundPage.tsx` monolith.

## 2. Ordered Build Phases & Exit Criteria

### Phase 1 — Local Vision Fix + Unified Multimodal Ingest API
- **Scope:**
  - Fix `local-lane.ts`, `engine.ts` (`EngineState.model.hasVision`), and `custom-model-register.ts` so `mmproj` models register `supports_vision = 1`.
  - Add SQLite migration for `playground_attachments` v2 (`kind`, `filename`, `meta_json`, `extracted_text`).
  - Build `server/src/services/attachment-ingest.ts` + `server/src/routes/attachments.ts` (`POST /api/attachments/ingest` with `multer`).
  - Support Photos (`sharp` adaptive resize: 1536 px / 2.5 MB for local, 1024 px / 1.2 MB for cloud), Videos (`ffprobe` + `ffmpeg` 6–12 keyframes @ 768 px JPEG + 16 kHz mono WAV -> STT), PDF (`pdf-parse` + scanned fallback), DOCX (`mammoth`), XLSX (`xlsx`), PPTX (XML slide extraction), 30+ code/text extensions, and Audio files.
- **Exit Criteria:**
  - Unit tests pass for `local-lane` vision registration, `attachment-ingest` (image, video, pdf, docx, xlsx, code), and migration roundtrip (`npm run test:migrations -w server`).
  - Sending an image or `.mp4` to local Qwen4 routes to Qwen4 with `supports_vision = 1` and multimodal `content` parts.

### Phase 2 — 3-Tier Voice Stack, Voice Search, TTS & Live Voice Mode
- **Scope:**
  - Build `server/src/services/local-whisper.ts` (on-demand `whisper.cpp` binary + `ggml-base.en` / `ggml-small` download, **CPU-only** so GPU VRAM stays untouched).
  - Wire local Whisper as Tier 1 into `POST /v1/audio/transcriptions` (with cloud STT Tier 2 and browser Web Speech API Tier 3 fallback).
  - Add `POST /api/voice/tts` (or `media-freetts.ts` / Edge TTS + browser `speechSynthesis` fallback).
  - Build Voice Search flow (`Ctrl+Shift+V` / button: record -> transcribe -> auto-run built-in key-free `POST /v1/search` -> stream cited answer -> optional read-aloud).
  - Build Live Hands-Free Voice Mode overlay (`idle -> listening -> transcribing -> searching -> thinking -> speaking`, energy VAD 1.5s auto-stop, barge-in).
- **Exit Criteria:**
  - Mic works with zero cloud API keys configured.
  - Voice Search executes `/v1/search` and streams a cited reply.
  - `nvidia-smi` / VRAM check confirms local Whisper consumes 0 MB VRAM.

### Phase 3 — New App Shell, Design System & `PlaygroundPage` Decomposition
- **Scope:**
  - Apply "Obsidian Studio" (dark default) and "Warm Paper" (light) OKLCH tokens in `client/src/index.css`.
  - Replace double sidebar with single collapsible sidebar (`260px` / `56px` icon rail) holding New Chat, Search, Nav, integrated Conversation History, and bottom GPU/Vision `EngineChip`.
  - Make Chat (`/`) the primary landing experience (moving the old 4-card overview to `/models` or command palette) with 4 quick-action chips.
  - Replace `LiquidComposer` with a crisp floating `MultimodalComposer` and remove `liquid-gooey` from `client/package.json`.
  - Split 1,632-line `PlaygroundPage.tsx` into `ChatPage.tsx`, `AgentPage.tsx`, and modular components under `components/shell/`, `components/chat/`, `components/attachments/`, `components/voice/`.
  - Raise all `text-[10px]` trace/meta text to `text-xs` (`12px` minimum).
- **Exit Criteria:**
  - `tsc -b` and `eslint` pass cleanly.
  - `npm run check:i18n` passes.
  - Zero `liquid-gooey` imports remain.

### Phase 4 — Multimodal UX & Slide-Over Right Inspector
- **Scope:**
  - Full-pane drag-and-drop overlay on chat/agent canvas.
  - Composer attachment tray with image thumbnails, video frame-count badges, document/code chips, audio playable chips, and live context/token budget meter.
  - Image Lightbox modal & Video Frame Strip viewer (scrub extracted keyframes + read transcript).
  - Contextual Slide-Over Right Inspector (`360px`, closed by default) with 3 tabs: **Settings** (system prompt, sampling, reasoning, routing), **Media** (all files/frames in thread), and **Artifacts** (HTML/SVG/code preview).
  - Screen/Webcam Capture button in composer.
- **Exit Criteria:**
  - Dragging a video, PDF, or photo onto the chat renders the tray chip, ingests it, and opens the inspector/lightbox cleanly.

### Phase 5 — Verification & Desktop Packaging
- **Scope:**
  - Run full test suite: `npm test` (server, cli, client, migrations, i18n).
  - Build client & server: `npm run build`.
  - Visual QA: capture desktop (1440×900) and mobile (390×844) screenshots in both Dark and Light themes across Chat, Voice Mode, Models, and Agent pages; fix any overflow or contrast issues.
  - Package Electron desktop app: `npm run stage:client` then `npm run dist:localhub` in `desktop/`.
- **Exit Criteria:**
  - All tests pass, clean Vite/TS build, visual QA verified, Windows installer generated.

## 3. Do Not Break (Hard Invariants)

- **16 GB VRAM Guard:** Local `whisper.cpp` **must** run on CPU (`-ng` / CPU build). Never load Whisper onto the RTX 4080 Super while Qwen4 or MythicFrame is using VRAM.
- **MythicFrame 2-Way Link:** Preserve `EngineState.busy > 0` reporting in `engine.ts` so MythicFrame's `VramCoordinator` can safely pause/restore Qwen4 around renders.
- **MCP Gateway (`:31416/mcp`):** Preserve `ask_local`, `ask_cloud`, `second_opinion` and `server/src/routes/mcp.ts` behavior.
- **No Calls Home:** Keep telemetry, catalog sync, license checks, and Wrapped off by default.
- **Minimal Dependencies (`ponytail` rule):** Only add `pdf-parse`, `mammoth`, and `xlsx` on the server. Add **zero** new heavy UI libraries on the client (stick to Base UI / shadcn / Lucide / Tailwind).
