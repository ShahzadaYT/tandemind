# 04 — File & Integration Map

## 1. Dependency Changes (Minimal `ponytail` Footprint)

| Package | Workspace | Action | Purpose |
|---|---|---|---|
| `pdf-parse` | `server` | **Add** | Extract text & page count from PDFs |
| `mammoth` | `server` | **Add** | Extract clean text/markdown from `.docx` |
| `xlsx` | `server` | **Add** | Convert `.xlsx`/`.xls` sheets to Markdown/CSV |
| `liquid-gooey` | `client` | **Remove** | Replaced by crisp floating `MultimodalComposer` |

*Zero new UI component libraries on `client/` — reuse existing `@base-ui/react`, `lucide-react`, Tailwind v4, and `recharts`.*

---

## 2. Server Files (New & Modified)

```text
server/src/
├── db/migrate/
│   └── <next>_attachments_v2.ts        [NEW]  Add kind, filename, meta_json, extracted_text to playground_attachments
├── routes/
│   ├── attachments.ts                  [NEW]  POST /api/attachments/ingest (multer multipart -> sharp/ffmpeg/parsers)
│   ├── voice.ts                        [NEW]  GET /api/voice/status, POST /api/voice/install-whisper, POST /api/voice/tts
│   ├── audio.ts / proxy.ts             [MOD]  Wire Tier-1 Local CPU Whisper into POST /v1/audio/transcriptions
│   └── conversations.ts                [MOD]  Persist rich attachment metadata refs cleanly alongside messages_json
└── services/
    ├── engine.ts                       [MOD]  Expose EngineState.model.hasVision = Boolean(model.mmproj)
    ├── local-lane.ts                   [MOD]  Pass supportsVision: Boolean(model.mmproj) to registerCustomModels()
    ├── attachment-ingest.ts            [NEW]  Photo (sharp), Video (ffprobe+ffmpeg keyframes+audio), PDF/DOCX/XLSX/PPTX/Code
    ├── local-whisper.ts                [NEW]  Download & run CPU-only whisper.cpp + ggml-base.en/small
    └── playground-attachments.ts       [MOD]  Store/retrieve v2 attachment rows & metadata
```

---

## 3. Client Files (New, Modified & Decomposed)

`PlaygroundPage.tsx` (currently 1,632 lines) is decomposed into clean, single-purpose modules:

```text
client/src/
├── index.css                           [MOD]  "Obsidian Studio" (dark default) & "Warm Paper" (light) OKLCH tokens
├── App.tsx                             [MOD]  Single collapsible sidebar + Chat-first "/" route + TopWorkspaceBar
├── lib/
│   ├── attachments.ts                  [MOD]  Support video/pdf/docx/xlsx/pptx/code/audio; upload via /api/attachments/ingest
│   ├── transcription.ts                [MOD]  3-tier STT (Local Whisper -> Cloud -> Web Speech API) + VAD helper
│   ├── voice-search.ts                 [NEW]  Speak -> transcribe -> POST /v1/search -> stream answer
│   └── tts.ts                          [NEW]  Read-aloud via /api/voice/tts + window.speechSynthesis fallback
├── components/
│   ├── shell/
│   │   ├── app-sidebar.tsx             [NEW]  Unified 260px/56px sidebar: Nav + Conversation History + EngineChip
│   │   ├── top-workspace-bar.tsx       [NEW]  52px bar: Model/Route pill + Vision/Tools badges + Voice Mode + Inspector
│   │   └── engine-chip.tsx             [NEW]  Live GPU VRAM & Vision status pill in sidebar footer
│   ├── chat/
│   │   ├── chat-welcome.tsx            [NEW]  Chat-first landing canvas with 4 quick-action chips
│   │   ├── message-list.tsx            [NEW]  Transcript renderer (14.5px body, 12px+ traces, Read Aloud button)
│   │   ├── multimodal-composer.tsx     [NEW]  Replaces liquid-composer.tsx; always-visible Attach/Capture/Search/Mic/VoiceSearch
│   │   └── inspector-drawer.tsx        [NEW]  Slide-over 360px drawer (Settings / Media / Artifacts tabs)
│   ├── attachments/
│   │   ├── drop-overlay.tsx            [NEW]  Full-pane drag-and-drop overlay
│   │   ├── attachment-tray.tsx         [NEW]  Thumbnails, video frame badges, doc chips, context budget meter
│   │   ├── image-lightbox.tsx          [NEW]  Full-res photo viewer
│   │   ├── video-frame-strip.tsx       [NEW]  Interactive extracted keyframe strip + timestamped transcript
│   │   └── capture-modal.tsx           [NEW]  Screen snip & webcam snapshot modal
│   └── voice/
│       ├── voice-mode-overlay.tsx      [NEW]  Hands-free Live Voice Mode studio orb & state machine
│       └── vad-waveform.tsx            [NEW]  Real-time AnalyserNode waveform canvas
└── pages/
    ├── ChatPage.tsx                    [NEW]  Clean Chat orchestrator (~300 lines, replaces chat half of PlaygroundPage)
    ├── AgentPage.tsx                   [NEW]  Clean Agent orchestrator (replaces agent half of PlaygroundPage)
    └── HomePage.tsx                    [MOD]  Redirect "/" -> ChatPage (keep hardware overview accessible via /models)
```

---

## 4. Shared TypeScript Contracts

```ts
export type AttachmentKind = 'image' | 'video' | 'document' | 'code' | 'audio';

export interface VideoFrameMeta {
  sha256: string;
  ref: string;
  url: string;
  timestampSec: number;
}

export interface AttachmentItem {
  id: string;
  ref: string;
  kind: AttachmentKind;
  filename: string;
  mime: string;
  sizeBytes: number;
  estimatedTokens: number;
  previewUrl?: string;
  durationSec?: number;
  frames?: VideoFrameMeta[];
  transcript?: string;
  extractedText?: string;
  pageCount?: number;
  truncated?: boolean;
}

export type VoiceModeState =
  | 'idle'
  | 'listening'
  | 'transcribing'
  | 'searching'
  | 'thinking'
  | 'speaking';
```

---

## 5. Desktop Packaging Integration (`desktop/`)
After `client/` and `server/` pass tests and builds:
1. Run `npm run stage:client` from `D:\AI\tandemind-tune\desktop` (mandatory — otherwise Electron bundles stale client assets).
2. Run `npm run dist:localhub` in `D:\AI\tandemind-tune\desktop` to produce the Windows NSIS installer.
