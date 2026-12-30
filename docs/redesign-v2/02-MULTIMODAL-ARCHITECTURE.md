# 02 — Multimodal Architecture (Vision, Video, Photos, Docs, Code & Audio)

## 1. Fix: Local Qwen4 Vision Registration

### Root Cause
1. `server/src/services/engine.ts` already discovers `mmproj*.gguf` next to a model and launches `llama-server` with `--mmproj <path>`.
2. **However**, `server/src/services/local-lane.ts` (`connectLocalBackend`, ~line 57) registers discovered models with:
   ```ts
   registerCustomModels(db, baseUrl, apiKey, 'Local', undefined,
     ids.map(modelId => ({ modelId, displayName: null })));
   ```
   It omits `supportsVision`.
3. `server/src/services/custom-model-register.ts` defaults `supports_vision` to `0` when omitted.
4. `EngineState.model` in `engine.ts` does not expose `hasVision: boolean`.

### Required Changes
1. **`server/src/services/engine.ts`:**
   - Add `hasVision?: boolean` to `EngineState['model']` and populate `hasVision: Boolean(model.mmproj)` when setting `state.model`.
   - When `connectLocalBackend` is called from `engine.ts` (around `startEngine`), pass `supportsVision: Boolean(model.mmproj)` (or pass a `visionModels: Set<string>` / per-model flag).
2. **`server/src/services/local-lane.ts`:**
   - Extend `connectLocalBackend` input to accept `visionModels?: string[]` (or `models: Array<string | { id: string; supportsVision?: boolean }>`).
   - Forward `supportsVision` into `registerCustomModels()`.
3. **`client/src/`:**
   - `EngineChip` and Top Workspace Bar read `state.model.hasVision` and display the `👁 Vision` badge.
   - `PlaygroundPage` / `ChatPage` `visionValues` set will automatically include Qwen4 because `supports_vision = 1` in SQLite.

---

## 2. Unified Multimodal Ingest API (`POST /api/attachments/ingest`)

Instead of forcing the browser to parse PDFs, Office files, or decode videos, add one server-side multipart endpoint using the already-installed `multer` and `sharp` packages plus system `ffmpeg`/`ffprobe`.

### Endpoint Contract
- **Route:** `POST /api/attachments/ingest` (multipart/form-data, field `files`, max 10 files per request, max 250 MB per file).
- **Optional query/body param:** `targetMode=local|cloud` (controls image downscale budget).
- **Response (`200 OK`):**
  ```ts
  export interface IngestedAttachment {
    id: string;                 // sha256
    ref: string;                // "attachment:<sha256>"
    kind: 'image' | 'video' | 'document' | 'code' | 'audio';
    filename: string;
    mime: string;
    sizeBytes: number;
    estimatedTokens: number;
    // Image
    previewUrl?: string;        // "/api/conversations/attachments/<sha256>"
    width?: number;
    height?: number;
    // Video
    durationSec?: number;
    frames?: Array<{
      sha256: string;
      ref: string;
      url: string;
      timestampSec: number;
    }>;
    transcript?: string;        // Extracted audio -> STT transcript
    // Document / Code / Audio
    extractedText?: string;
    pageCount?: number;
    truncated?: boolean;
    warnings?: string[];
  }
  ```

### Processing Pipelines by Media Type

| Kind | Accepted Extensions / MIME | Server Pipeline | What Goes to the Model |
|---|---|---|---|
| **Photo** | `png`, `jpg`, `jpeg`, `webp`, `gif`, `bmp`, `heic` | `sharp` auto-orient + resize:<br>• **Local (`targetMode=local`):** max edge `1536px`, cap `2.5 MB`<br>• **Cloud (`targetMode=cloud`):** max edge `1024px`, cap `1.2 MB` | `{ type: 'image_url', image_url: { url: dataUri } }` |
| **Video** | `mp4`, `mov`, `webm`, `mkv`, `avi` | 1. `ffprobe` for duration, resolution, audio stream presence.<br>2. `ffmpeg` extracts **6–12 keyframes** (12 max for >2 min, 16 hard cap; `scale=768:-2`, JPEG q=80) using uniform + scene-change sampling.<br>3. `ffmpeg` extracts audio (`16kHz mono wav`, capped at 10 min) -> runs through **Tier 1 Local Whisper** (or Tier 2 Cloud STT).<br>4. Stores each frame in `playground_attachments` and cleans temp dir. | Text block with video metadata + timestamped transcript + `{ type: 'image_url' }` for each extracted keyframe. |
| **PDF** | `.pdf` | `pdf-parse` text extraction. If extracted text < 50 chars/page (scanned PDF), render first 6 pages via `pdftoppm`/`ffmpeg` or warn user. | Fenced markdown block `[filename.pdf · N pages]` (or page images if scanned). |
| **Word** | `.docx` | `mammoth.extractRawText()` / markdown conversion. | Fenced markdown block. |
| **Spreadsheets** | `.xlsx`, `.xls`, `.csv`, `.tsv` | `xlsx` (`SheetJS`) converts sheets to Markdown tables / CSV (row-capped with truncation notice). | Fenced markdown/CSV block per sheet. |
| **Slides** | `.pptx` | Unzip XML (`ppt/slides/slide*.xml`) via Node `zlib` / minimal XML text extractor (no heavy dependency). | Slide-by-slide numbered text block. |
| **Code & Text** | `.ts`, `.tsx`, `.js`, `.jsx`, `.py`, `.rs`, `.go`, `.java`, `.cpp`, `.c`, `.h`, `.cs`, `.json`, `.yaml`, `.yml`, `.toml`, `.md`, `.txt`, `.sql`, `.sh`, `.ps1`, `.html`, `.css`, `.log` | UTF-8 decode + binary-byte guard. | Fenced code block with language tag. |
| **Audio** | `.mp3`, `.wav`, `.m4a`, `.ogg`, `.flac`, `.webm` | `ffprobe` duration + `ffmpeg` 16 kHz mono WAV -> STT transcript. | `[Audio: filename (MM:SS)]\nTranscript:\n...` |

---

## 3. SQLite Schema Upgrade (`playground_attachments` v2)

Keep `attachment:<sha256>` backwards compatibility so existing conversations never break. Add a migration in `server/src/db/migrate/`:

```sql
ALTER TABLE playground_attachments ADD COLUMN kind TEXT NOT NULL DEFAULT 'image';
ALTER TABLE playground_attachments ADD COLUMN filename TEXT;
ALTER TABLE playground_attachments ADD COLUMN meta_json TEXT;
ALTER TABLE playground_attachments ADD COLUMN extracted_text TEXT;
```

- `GET /api/conversations/attachments/:sha` continues serving raw bytes + `Content-Type` for images and video keyframe thumbnails.
- `deleteOrphanAttachments(db)` continues to work automatically because video frame `attachment:<sha256>` references and document refs live in `messages_json`.

---

## 4. Client Capture & Drag-Drop

1. **Full-Pane Drag-and-Drop:** Dropping any supported file onto the Chat or Agent workspace shows a translucent dropzone overlay (`Drop photos, videos, PDFs, or code to attach`) and posts to `POST /api/attachments/ingest`.
2. **Screen / Camera Capture:**
   - **Screen Snip:** `navigator.mediaDevices.getDisplayMedia({ video: true })` -> grab 1 video frame to `<canvas>` -> `toBlob('image/png')` -> ingest as photo.
   - **Webcam Snapshot:** `navigator.mediaDevices.getUserMedia({ video: true })` -> capture frame -> ingest as photo.
3. **Token Budget Guard:** Sum `estimatedTokens` across staged attachments + text and display `~Xk / 64k ctx` in the composer tray, warning before exceeding the active model's context window.
