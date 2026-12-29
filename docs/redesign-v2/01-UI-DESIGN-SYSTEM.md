# 01 — UI Design System & Layout Architecture

## 1. Audit of Current UI Flaws

| Issue | Where It Lives Today | Impact |
|---|---|---|
| **Double Sidebar Squeeze** | `App.tsx` (224 px nav sidebar) + `ConversationSidebar` + `SettingsRail` | On 1280–1440 px laptops, the chat transcript gets squeezed between three vertical panels. |
| **Admin-First Landing** | `HomePage.tsx` (4 large cards + "Light/Mid/Beefy PC" selector) | Opens like a router config panel instead of an AI workspace. |
| **Gimmicky Composer** | `client/src/components/playground/liquid-composer.tsx` (`liquid-gooey`) | SVG blur/contrast filter forces a flat opaque `--muted` blob with no border/depth; hides mic whenever `hasContent` is true (`showMic = !hasContent`). |
| **Microscopic Traces** | `PlaygroundPage.tsx` (`FusionTrace`, `ReplyTrace` use `text-[10px]`) | Thinking tokens, web citations, and routing hops are barely legible. |
| **Monolith Page** | `client/src/pages/PlaygroundPage.tsx` (1,632 lines) | Chat, Agent, Artifacts, Attachments, Voice, and Sampling are tangled in one file. |
| **No Multimodal Feedback** | `PlaygroundPage.tsx` + `attachments.ts` | No drag-drop canvas overlay, no video frame strip, no token budget meter, no screen/camera capture. |

---

## 2. Visual Direction: "Obsidian Studio" (Dark) & "Warm Paper" (Light)

- **Default Theme:** Dark mode ("Obsidian Studio") — calm, high-contrast studio slate with a single emerald-teal signal accent (`--primary`) and sky-blue web-search indicator.
- **Light Theme:** "Warm Paper" — crisp neutral paper, 1 px hairline borders, zero heavy drop shadows except the floating composer and slide-over drawer.
- **Typography:**
  - UI Sans: `'Geist Variable'`
  - Code / Model IDs / VRAM / Latency: `'Geist Mono Variable'` with `tabular-nums`
  - Chat body: `14.5px` (`0.90625rem`), line-height `1.65`, reading column `max-w-[740px]`
  - Minimum UI metadata size: `12px` (`text-xs`). **Ban `text-[10px]`** everywhere except keyboard shortcut `<kbd>` badges.

### Exact OKLCH CSS Tokens (`client/src/index.css`)

```css
:root {
  --background: oklch(0.985 0.002 180);
  --foreground: oklch(0.18 0.01 180);
  --card: oklch(1 0 0);
  --card-foreground: oklch(0.18 0.01 180);
  --popover: oklch(1 0 0);
  --popover-foreground: oklch(0.18 0.01 180);
  --primary: oklch(0.52 0.125 163);
  --primary-foreground: oklch(0.99 0.004 160);
  --secondary: oklch(0.95 0.005 180);
  --secondary-foreground: oklch(0.22 0.01 180);
  --muted: oklch(0.955 0.005 180);
  --muted-foreground: oklch(0.46 0.012 180);
  --accent: oklch(0.94 0.012 165);
  --accent-foreground: oklch(0.18 0.01 180);
  --destructive: oklch(0.56 0.22 25);
  --border: oklch(0.90 0.006 180);
  --input: oklch(0.88 0.008 180);
  --ring: oklch(0.52 0.125 163);
  --sidebar: oklch(0.965 0.004 180);
  --sidebar-border: oklch(0.90 0.006 180);
  --sidebar-accent: oklch(0.92 0.016 165);
  --composer-bg: oklch(1 0 0);
  --composer-border: oklch(0.87 0.008 180);
}

.dark {
  --background: oklch(0.145 0.007 220);
  --foreground: oklch(0.94 0.006 180);
  --card: oklch(0.18 0.008 220);
  --card-foreground: oklch(0.94 0.006 180);
  --popover: oklch(0.20 0.009 220);
  --popover-foreground: oklch(0.94 0.006 180);
  --primary: oklch(0.75 0.14 163);
  --primary-foreground: oklch(0.14 0.02 170);
  --secondary: oklch(0.22 0.01 220);
  --secondary-foreground: oklch(0.94 0.006 180);
  --muted: oklch(0.21 0.009 220);
  --muted-foreground: oklch(0.68 0.012 200);
  --accent: oklch(0.24 0.018 175);
  --accent-foreground: oklch(0.96 0.006 180);
  --destructive: oklch(0.68 0.19 22);
  --border: oklch(1 0 0 / 10%);
  --input: oklch(1 0 0 / 15%);
  --ring: oklch(0.75 0.14 163);
  --sidebar: oklch(0.125 0.007 220);
  --sidebar-border: oklch(1 0 0 / 8%);
  --sidebar-accent: oklch(0.22 0.028 170);
  --composer-bg: oklch(0.185 0.009 220);
  --composer-border: oklch(1 0 0 / 13%);
}
```

---

## 3. Spatial Layout Architecture

### 3.1 Single Collapsible Sidebar (`260px` expanded / `56px` collapsed)
Replaces both the old 224 px nav sidebar and `ConversationSidebar`:
1. **Top:** Brand mark (`Tandemind`) + Collapse toggle + `+ New Chat` primary button (`Ctrl+N`) + Search chats (`Ctrl+K`).
2. **Primary Nav (compact 32 px rows):**
   - `Chat` (`/`)
   - `Agent` (`/agent`) with `WaitingBadge`
   - `Models` (`/models/local`)
   - `Connect` (`/connect`)
   - `Activity` (`/activity/requests`)
3. **Scrollable Conversation History** (grouped by *Today*, *Yesterday*, *Last 7 Days*, *Older*), with inline rename/delete on hover and attachment-type micro-icons (photo/video/doc).
4. **Bottom Footer:**
   - **Live GPU & Vision Engine Chip:** Shows `Qwen4 35B · 5.1 GB · 👁 Vision` (green dot when ready, amber pulse when loading, gray when idle). Clicking opens `/models/local`.
   - Settings gear + Theme toggle (Dark / Light).

### 3.2 Top Workspace Bar (`52px` height)
- **Left:** Mobile menu trigger (on `< md`) + **Model & Route Pill** (`Auto · Qwen4 35B` / `Local Only` / `Fusion` / `Cloud`) with instant capability badges (`👁 Vision`, `🔧 Tools`).
- **Right:**
  - `Voice Mode` button (launches hands-free live voice orb overlay)
  - `Inspector` toggle button (opens/closes the Slide-Over Right Drawer)

### 3.3 Chat-First Landing Canvas (`/`)
When a new chat is empty:
- Centered greeting + active engine status pill (`Qwen4 35B Ready · Vision On · Local CPU Whisper Ready`).
- **4 Quick-Action Chips:**
  1. `Analyze a video or photo` (opens file picker / drop hint)
  2. `Voice Search the web` (triggers Voice Search)
  3. `Summarize a PDF / Doc` (opens file picker)
  4. `Start an Agent task` (navigates to `/agent`)
- Below: the **Floating Multimodal Composer**.

### 3.4 Floating Multimodal Composer (Replaces `LiquidComposer`)
- Rounded `16px` (`rounded-2xl`) elevated container (`bg-[var(--composer-bg)] border border-[var(--composer-border)] shadow-lg`).
- **Row 1 (Conditional): Attachment Tray** — horizontal scrollable strip of staged items:
  - Photos: `48×48` thumbnail + resolution/size + remove `×`
  - Videos: `48×48` keyframe thumbnail + `🎬 8 frames · 0:42` badge + remove `×`
  - Docs/Code: file-type icon + filename + extracted token estimate (`~4.2k tok`)
  - Audio: waveform icon + duration + remove `×`
  - Right-aligned **Context Budget Meter** (`12.4k / 64k ctx`)
- **Row 2: Auto-growing Textarea** (`min-h-[44px]`, `max-h-[200px]`), replaced smoothly by a live canvas audio waveform when recording.
- **Row 3: Action Toolbar (Always Visible — never hidden when typing):**
  - Left group:
    - `+ Attach` (Photos, Videos, PDF/Docs, Code, Audio)
    - `Capture` (Screen snip or Webcam photo)
    - `Web Search` toggle pill (key-free built-in `/v1/search`, sky-blue active state)
  - Right group:
    - `Dictate` (Mic button — transcribes into composer text)
    - `Voice Search` (Mic+Globe button — speak -> search web -> stream answer)
    - `Send` / `Stop` primary pill button

### 3.5 Slide-Over Right Inspector (`360px`, Closed by Default)
Replaces the permanently-open `SettingsRail`. Opens as an overlay on `< xl` or a smooth dock on `>= xl` with 3 tabs:
1. **Settings:** Model override, Routing mode (`Local First` / `Local Only` / `Cloud First` / `Fusion`), System Prompt, Sampling (`temp`, `topP`, `maxTokens`), Reasoning effort, Voice/STT & TTS voice selector.
2. **Media:** Gallery of all photos, video frame strips, transcripts, and documents attached in the current conversation.
3. **Artifacts:** Live sandboxed preview of generated HTML/SVG/code blocks (replaces the old `ArtifactPanel`).

---

## 4. Keyboard Shortcuts & Accessibility

| Shortcut | Action |
|---|---|
| `Ctrl+N` / `Cmd+N` | New Chat |
| `Ctrl+K` / `Cmd+K` | Command Palette / Search Chats |
| `Ctrl+Shift+V` | Start / Stop Voice Search |
| `Ctrl+Shift+M` | Start / Stop Mic Dictation |
| `Ctrl+/` | Toggle Right Inspector |
| `Space` (in Live Voice Mode) | Push-to-talk / Barge-in |
| `Escape` | Stop recording / Close Lightbox or Drawer |

- All animated transitions must respect `@media (prefers-reduced-motion: reduce)`.
- Minimum contrast ratio: WCAG AA (`4.5:1` for body text, `3:1` for UI borders/icons).
