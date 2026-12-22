<div align="center">

# Tandemind

**Your PC and the cloud, thinking together.** *(Formerly Local Hub.)*

A free, open-source Windows desktop app for running AI on your own PC — with free cloud models as backup, a sandboxed coding agent that asks before it acts, and one local endpoint for all your other tools.

[![Release](https://img.shields.io/github/v/release/ShahzadaYT/tandemind?style=flat-square)](https://github.com/ShahzadaYT/tandemind/releases)
[![Platform](https://img.shields.io/badge/platform-Windows%2010%20%7C%2011-0078D6?style=flat-square)](#what-you-need)
[![License](https://img.shields.io/github/license/ShahzadaYT/tandemind?style=flat-square)](LICENSE)
[![YouTube](https://img.shields.io/badge/YouTube-Watch%20Walkthrough-FF0000?style=flat-square&logo=youtube)][(https://youtube.com/@YOUR_CHANNEL_OR_VIDEO_URL)](https://www.youtube.com/watch?v=-vkR1ArdUWg&feature=youtu.be)

[Download Latest Release](https://github.com/ShahzadaYT/tandemind/releases) · [Quick Start](#install-windows-10-or-11) · [Connect Your Apps](#use-it-from-your-other-apps) · [Hardware Requirements](#what-you-need) · [Privacy](#privacy)

<!-- Add a screenshot or short GIF here so visitors see the app immediately -->
<!-- ![Tandemind Main Window](assets/screenshot-main.png) -->

</div>

---

## What It Does

Instead of juggling terminal flags, separate API keys, and local servers, Tandemind puts everything in one desktop app:

* **Chat in one click (no account required):** Talk to a model running on your PC or switch to free cloud models immediately.
* **Automatic local model setup:** Finds the `.gguf` models you already have, or downloads one that fits your graphics card and picks sensible settings for you.
* **A coding agent that asks first:** Point it at a project folder. It asks before every file change, runs commands sandboxed, and asks before sending any of your files to a cloud model.
* **One endpoint for your other apps:** Exposes both OpenAI- and Anthropic-compatible APIs at `http://127.0.0.1:31416`, so **Cursor, Cline, OpenCode, Claude Code**, and similar tools can all point to one address and one key.

---

## Install (Windows 10 or 11)

1. Download **`Tandemind-Setup-*.exe`** from [Releases](https://github.com/ShahzadaYT/tandemind/releases).
2. Run the installer. Windows may show **"Windows protected your PC"** because the installer is not code-signed yet — click **More info**, then **Run anyway**.
3. Launch Tandemind, then:
   * Open **Chat** and click **Use free cloud models** to start right away, **or**
   * Open **Models** to detect or download a local model for your PC.

---

## Use It From Your Other Apps

Once Tandemind is running, point any tool that supports custom OpenAI or Anthropic endpoints to your local server:

```env
# Server Address
[http://127.0.0.1:31416](http://127.0.0.1:31416)

# For OpenAI-compatible tools (Cursor, Cline, OpenCode, etc.)
OPENAI_BASE_URL=[http://127.0.0.1:31416/v1](http://127.0.0.1:31416/v1)
OPENAI_API_KEY=tandemind-local

# For Anthropic-compatible tools (Claude Code, etc.)
ANTHROPIC_BASE_URL=[http://127.0.0.1:31416](http://127.0.0.1:31416)
ANTHROPIC_API_KEY=tandemind-local
