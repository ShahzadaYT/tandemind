<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="repo-assets/tandemind/banner-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="repo-assets/tandemind/banner-light.png" />
  <img alt="Tandemind — Your PC and the cloud, thinking together." src="repo-assets/tandemind/banner-dark.png" width="100%" />
</picture>

<br />
<br />

A free, open-source Windows desktop app for running local AI models on your PC — with free cloud models as backup, a sandboxed coding agent that asks before it acts, and one local endpoint for all your tools.

*(Formerly Local Hub.)*

<p>
  <a href="https://github.com/ShahzadaYT/tandemind/releases/latest"><img src="https://img.shields.io/github/v/release/ShahzadaYT/tandemind?style=for-the-badge&color=10b981&label=Release" alt="Latest Release" /></a>
  <a href="#hardware-requirements"><img src="https://img.shields.io/badge/Windows-10%20%7C%2011-0078D6?style=for-the-badge&logo=windows&logoColor=white" alt="Windows 10 or 11" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/ShahzadaYT/tandemind?style=for-the-badge&color=38bdf8" alt="License" /></a>
  <a href="https://www.youtube.com/watch?v=-vkR1ArdUWg"><img src="https://img.shields.io/badge/YouTube-Walkthrough-FF0000?style=for-the-badge&logo=youtube&logoColor=white" alt="YouTube Walkthrough" /></a>
</p>

<p>
  <a href="https://github.com/ShahzadaYT/tandemind/releases/latest"><strong>Download</strong></a> ·
  <a href="#why-tandemind">Features</a> ·
  <a href="#quick-start">Quick Start</a> ·
  <a href="#connect-your-tools">Connect Your Tools</a> ·
  <a href="#how-it-works">How It Works</a> ·
  <a href="#hardware-requirements">Requirements</a> ·
  <a href="#privacy--safety">Privacy</a>
</p>

</div>

---

## Why Tandemind?

Instead of juggling terminal flags, separate API keys, and local servers, Tandemind puts everything in one Windows desktop app:

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>Local + Free Cloud in Tandem</h3>
      Auto-detects existing <code>.gguf</code> models on your PC or downloads one sized to your GPU (<code>llama.cpp</code> with smart MoE layer placement). Backed by free cloud models with daily health checks and automatic failover.
    </td>
    <td width="50%" valign="top">
      <h3>Smart GPU Sharing (NVIDIA)</h3>
      When a game, render, or another app needs your graphics card, Tandemind finishes its current reply, frees VRAM automatically, and reloads when the card is quiet.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Ask-First Coding Agent</h3>
      Point it at any project folder. It asks before every file change (with per-project <em>Always allow</em> for routine edits), runs commands sandboxed, keeps project notes, and asks before sending files to a cloud model.
    </td>
    <td width="50%" valign="top">
      <h3>Multimodal Chat, Voice &amp; Memory</h3>
      Attach images, PDFs, Office files, audio, and video in Chat. Includes local CPU speech-to-text (Parakeet) and persistent memory shared across Chat, Agent, and MCP.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>One Endpoint for All Your Tools</h3>
      Exposes OpenAI-compatible (<code>/v1</code>), Anthropic-compatible, and MCP endpoints at <code>http://127.0.0.1:31416</code> — one address and one local key for every editor and CLI.
    </td>
    <td width="50%" valign="top">
      <h3>Open on Your Phone at Home</h3>
      Scan a QR code from the sidebar to open Tandemind in the browser on your phone, tablet, or laptop on your home Wi-Fi. Off by default, paired-device allowlist, blocks internet traffic.
    </td>
  </tr>
</table>

---

## Quick Start

1. **Download** the latest **`Tandemind-Setup-*.exe`** from [**Releases**](https://github.com/ShahzadaYT/tandemind/releases/latest).
2. **Run the installer.** Windows may show *"Windows protected your PC"* because the installer is not code-signed yet — click **More info**, then **Run anyway**.
3. **Start chatting:**
   - Open **Chat** and click **Use free cloud models** to start immediately (no account required), **or**
   - Open **Models** to detect `.gguf` files on your PC or download a model fitted to your GPU.

> [!TIP]
> Already on v1.6.0+? Update from inside the app under **Settings → General → Update**.

---

## Watch the Walkthrough

<div align="center">
  <a href="https://www.youtube.com/watch?v=-vkR1ArdUWg">
    <img src="https://img.youtube.com/vi/-vkR1ArdUWg/maxresdefault.jpg" alt="Tandemind Walkthrough Video on YouTube" width="720" />
  </a>
  <br />
  <sub>Click to watch the full walkthrough on YouTube</sub>
</div>

---

## Connect Your Tools

Once Tandemind is running, point any tool that supports a custom OpenAI or Anthropic endpoint to your local server:

<p align="center">
  <img src="repo-assets/agents/cursor.png" width="32" height="32" alt="Cursor" title="Cursor" />&nbsp;&nbsp;
  <img src="repo-assets/agents/claude-code.png" width="32" height="32" alt="Claude Code" title="Claude Code" />&nbsp;&nbsp;
  <img src="repo-assets/agents/cline.png" width="32" height="32" alt="Cline" title="Cline" />&nbsp;&nbsp;
  <img src="repo-assets/agents/opencode.png" width="32" height="32" alt="OpenCode" title="OpenCode" />&nbsp;&nbsp;
  <img src="repo-assets/agents/codex.png" width="32" height="32" alt="Codex" title="Codex" />&nbsp;&nbsp;
  <img src="repo-assets/agents/aider.png" width="32" height="32" alt="Aider" title="Aider" />&nbsp;&nbsp;
  <img src="repo-assets/agents/continue.png" width="32" height="32" alt="Continue" title="Continue" />&nbsp;&nbsp;
  <img src="repo-assets/agents/roo-code.png" width="32" height="32" alt="Roo Code" title="Roo Code" />&nbsp;&nbsp;
  <img src="repo-assets/agents/goose.png" width="32" height="32" alt="Goose" title="Goose" />&nbsp;&nbsp;
  <img src="repo-assets/agents/zed.png" width="32" height="32" alt="Zed" title="Zed" />
</p>

```env
# Tandemind Local Server
TANDEMIND_URL=http://127.0.0.1:31416

# OpenAI-compatible tools (Cursor, Cline, OpenCode, Continue, Aider, etc.)
OPENAI_BASE_URL=http://127.0.0.1:31416/v1
OPENAI_API_KEY=tandemind-local

# Anthropic-compatible tools (Claude Code, etc.)
ANTHROPIC_BASE_URL=http://127.0.0.1:31416
ANTHROPIC_API_KEY=tandemind-local
```

<details>
<summary><strong>Quick examples: Claude Code &amp; curl</strong></summary>

```powershell
# PowerShell — launch Claude Code against Tandemind
$env:ANTHROPIC_BASE_URL = "http://127.0.0.1:31416"
$env:ANTHROPIC_API_KEY  = "tandemind-local"
claude
```

```bash
# Test the OpenAI-compatible endpoint
curl http://127.0.0.1:31416/v1/chat/completions \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer tandemind-local" \
  -d '{"model":"auto","messages":[{"role":"user","content":"Hello from Tandemind!"}]}'
```

</details>

---

## How It Works

```mermaid
flowchart LR
  A["Your Apps &amp; IDEs<br/>Cursor · Claude Code · Cline"] -->|"OpenAI / Anthropic / MCP"| T["Tandemind<br/>127.0.0.1:31416"]
  P["Phone or Tablet at Home<br/>QR Code Access"] -->|"Home Wi-Fi Only"| T
  T -->|"Private / Local"| L["Local GPU Engine<br/>llama.cpp + GGUF"]
  T -->|"Backup / Answer Order"| C["Free Cloud Providers<br/>Auto Failover"]
  T -->|"Sandboxed Folder"| AG["Ask-First Agent<br/>Files · Shell · Memory"]
```

<p align="center">
  <img src="repo-assets/providers/groq.png" width="28" height="28" alt="Groq" title="Groq" />&nbsp;&nbsp;
  <img src="repo-assets/providers/cerebras.png" width="28" height="28" alt="Cerebras" title="Cerebras" />&nbsp;&nbsp;
  <img src="repo-assets/providers/google.png" width="28" height="28" alt="Google" title="Google" />&nbsp;&nbsp;
  <img src="repo-assets/providers/openrouter.png" width="28" height="28" alt="OpenRouter" title="OpenRouter" />&nbsp;&nbsp;
  <img src="repo-assets/providers/nvidia.png" width="28" height="28" alt="NVIDIA" title="NVIDIA" />&nbsp;&nbsp;
  <img src="repo-assets/providers/mistral.png" width="28" height="28" alt="Mistral" title="Mistral" />&nbsp;&nbsp;
  <img src="repo-assets/providers/cloudflare.png" width="28" height="28" alt="Cloudflare" title="Cloudflare" />&nbsp;&nbsp;
  <img src="repo-assets/providers/huggingface.png" width="28" height="28" alt="Hugging Face" title="Hugging Face" />&nbsp;&nbsp;
  <img src="repo-assets/providers/cohere.png" width="28" height="28" alt="Cohere" title="Cohere" />
</p>

---

## Hardware Requirements

| Mode | Recommended PC Specs |
|---|---|
| **Free cloud models only** | Any Windows 10 or 11 PC with an internet connection |
| **Small local models (2B – 9B)** | 8 GB RAM; a dedicated graphics card helps |
| **Large local models (27B – 35B)** | 16 GB VRAM and 32 GB RAM recommended |

Developed and tested on an **NVIDIA RTX 4080 Super (16 GB)** on Windows 11. Other GPUs and CPU-only setups have had less testing — feedback and reports are welcome.

---

## Privacy & Safety

- **Local models stay on your PC.** Switch to **Private** mode and nothing leaves your machine.
- **Free cloud models can log prompts.** Do not paste sensitive or private data into free cloud providers.
- **Agent cloud guard:** The coding agent asks before sending any file it read from your project folder to a cloud model.
- **Optional web search:** Agent web search uses `parallel.ai` and can be turned off anytime in Options.
- **Home access is off by default:** Only paired QR-scanned devices (or your home network if you opt in) can connect; internet traffic is refused.
- **Zero telemetry.**

---

## Build From Source & Troubleshooting

<details>
<summary><strong>Building from source</strong></summary>

```sh
npm install
npm run dev                        # dashboard + server
cd desktop && npm run dist:localhub # Windows installer
```

</details>

**Something not working?** Open the **`...`** menu → **Settings** → **Copy problem report**, and paste it into a [GitHub Issue](https://github.com/ShahzadaYT/tandemind/issues) with a short note on what you were doing.

---

## Credits & License

Tandemind is built on [FreeLLMAPI](https://github.com/tashfeenahmed/freellmapi) by Tash Ahmed (MIT), and runs local models with [llama.cpp](https://github.com/ggml-org/llama.cpp) (MIT).

Licensed under the [MIT License](LICENSE).
