# 03 — Voice, Voice Search, TTS & Live Voice Mode Architecture

## 1. 3-Tier Speech-to-Text (STT) Cascade

Today (`client/src/lib/transcription.ts`), the microphone is disabled unless a cloud transcription API key is configured. Tandemind v2 introduces a **zero-key, local-first** 3-tier STT cascade:

| Tier | Engine | Where It Runs | VRAM Cost | When Used |
|---|---|---|---|---|
| **Tier 1 (Default)** | **Local `whisper.cpp`** (`whisper-cli.exe` + `ggml-base.en.bin` / `ggml-small.bin`) | **CPU-only** child process (managed like `llama-server` in `engine-install.ts`) | **0 MB VRAM** (protects RTX 4080 Super for Qwen4) | Always preferred when installed or auto-installed on first click. |
| **Tier 2 (Cloud)** | Existing cloud transcription (`Groq whisper-large-v3`, `OpenAI whisper-1`, etc.) | Remote API via `POST /v1/audio/transcriptions` | 0 MB | When user picks a cloud STT model in Settings or Local Whisper is not installed. |
| **Tier 3 (Instant Fallback)** | Browser **Web Speech API** (`SpeechRecognition` / `webkitSpeechRecognition`) | Chromium / Electron renderer | 0 MB | Zero-install fallback while Local Whisper is downloading or if no key/binary exists. |

### Local Whisper Service (`server/src/services/local-whisper.ts`)
- **Install Paths (mirrors `engine-install.ts`):**
  - Binary: `%APPDATA%\LocalHub\whisper\whisper-cli.exe`
  - Models: `%APPDATA%\LocalHub\whisper\models\ggml-base.en.bin` (~142 MB) or `ggml-small.bin` (~466 MB, multilingual).
- **Audio Normalization:** Convert incoming browser `audio/webm;codecs=opus` or `audio/mp4` blob to `16kHz mono 16-bit PCM WAV` using `ffmpeg` (already on PATH), then invoke `whisper-cli.exe -m <model> -f <wav> --no-timestamps -nt -t <cpuThreads>`.
- **Gateway Integration:** Register local Whisper as a built-in provider inside `POST /v1/audio/transcriptions` so **both** the Chat UI and external API clients (or video audio extraction in `attachment-ingest.ts`) use the exact same endpoint.
- **Status Endpoint:** `GET /api/voice/status` returns `{ localWhisper: { installed, model, downloading }, cloudSttAvailable, ttsAvailable }`.

---

## 2. Voice Search (1-Click Speak -> Web Search -> Cited Answer)

Tandemind **already has** a built-in, key-free web search service (`POST /v1/search` in `server/src/routes/search.ts` + `server/src/services/search.ts`). Today it is hidden inside the `+` menu and requires typing.

### End-to-End Voice Search Flow
1. **Trigger:** User clicks the **Voice Search** button (`Mic + Globe` icon in `MultimodalComposer`) or presses `Ctrl+Shift+V`.
2. **Capture & Live Waveform:**
   - Opens `MediaRecorder` + Web Audio `AnalyserNode` -> renders real-time canvas waveform inside the composer.
   - Auto-stops after **1.5 s of silence** (energy-based VAD) or on second click / `Enter`.
3. **Transcribe:** Sends clip to `POST /v1/audio/transcriptions` (or Web Speech API if Tier 3).
4. **Auto-Search & Stream:**
   - Populates the user message with the transcribed query + `webSearch: true` badge.
   - Immediately dispatches `POST /v1/search` (using the existing key-free search chain) and streams the model's cited answer with clickable source cards (`SearchSources` at `12px` legible size).
5. **Optional Auto-Read:** If "Speak Voice Search replies" is enabled in Settings, automatically reads the summary aloud via TTS.

---

## 3. Text-to-Speech (TTS) Read Aloud & Live Voice Mode

### 3.1 Message-Level "Read Aloud"
- Every assistant message bubble gets a **Speaker (`Volume2`)** action button next to Copy/Regenerate.
- **TTS Cascade:**
  1. `POST /api/voice/tts` (uses existing `media-freetts.ts` / Edge TTS or configured cloud TTS).
  2. Browser `window.speechSynthesis` fallback (zero-latency, works offline on Windows with natural Edge/OneCore voices).
- Strips markdown code blocks / URLs before speaking so it reads natural prose.

### 3.2 Live Hands-Free Voice Mode Overlay
Accessible via the **Voice Mode** button in the Top Workspace Bar:
- **Full-screen / modal studio orb** reacting to mic input amplitude and TTS output amplitude.
- **State Machine:**
  `idle` → `listening` (VAD 1.5 s silence auto-submit) → `transcribing` → `searching` (if query needs web) → `thinking` (streaming LLM) → `speaking` (TTS sentence-by-sentence streaming) → `listening`.
- **Barge-In:** Pressing `Space` or clicking the orb while `speaking` immediately cancels TTS playback and returns to `listening`.
- **Live Transcript Strip:** Shows the last spoken user turn and assistant reply cleanly below the orb, and saves every turn to the active conversation in SQLite.
