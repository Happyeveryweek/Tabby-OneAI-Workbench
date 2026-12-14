# Tabby-OneAI-Workbench (`tabby-oneai`)

**Bring 8 mainstream AI Coding CLIs into official Tabby -- keep 100% native terminal fidelity while managing multi-project, multi-agent sessions at a glance.**

`v1.0.11` · `Tabby v1.0.238+` · `Windows (PowerShell 7) & WSL 2` · `MIT License`

**[English](README.en.md) | [简体中文](README.md)**

[Why Use It?](#why-use-it) · [Visual Tour](#visual-tour) · [Supported AI CLIs](#supported-ai-clis) · [Quick Install](#quick-install) · [Installation Guide](guides/INSTALL.en.md) · [User Guide & FAQ](guides/USAGE.en.md)

![Tabby-OneAI-Workbench Main Overview](assets/workbench-overview.png)

---

## Why Use It?

**Design Philosophy: Project-First, Not Tool-First.**
In real AI-assisted engineering, **a single project often involves multiple AI CLIs working together** (e.g., Codex for backend architecture, Claude Code for UI, Antigravity for multi-step debugging, Copilot for quick edits), and **each CLI holds multiple parallel or historical sessions**. Instead of scattering them across unnamed tabs, this workbench unifies everything around a **`Project → AI CLI → Session`** hierarchy:

- **Tab chaos & lost sessions** → **Smart 3-step project onboarding & instant double-click resume**<br>
  An environment-aware Add Project dialog auto-discovers folders with existing AI CLI history, isolates Windows / WSL draft paths, and runs live preflight checks. Project cards feature **Git activity bars (`+add -del`, changed files, ahead/behind)**, a **full-card tinted active project surface**, and a **compact collapsed rail with live status dots** -- double-click any session to focus or resume it in its exact directory and runtime.
- **Polling background agents by hand** → **36 px fused top bar & real-time 6-state sync with light-flow pulses**<br>
  The sidebar header aligns flush at 36 px with Tabby's native tab bar (with 3-tier native terminal context for non-AI tabs). Native tab indexes stay hidden, `Running` (soft blue) displays a 2×4 matrix spinner plus animated sidebar tree pulses, `Confirm` (warm amber) displays a pulsing exclamation badge and breathing card border for interactive approvals, synchronized with `Ready` (sage green), `Waiting`, `Error`, and `Exited`.
- **GUI chat wrappers break native CLI workflows** → **100% official native Tabby terminal + WSL enhancements**<br>
  Zero compromises on slash commands, interactive `y/n` prompts, full-screen diffs, Vim keybindings, or native split panes. Includes a **native C# Windows-to-WSL clipboard screenshot bridge** for Antigravity (`agy`), **direct WSL file-link opening**, **empty-session auto-cleanup**, and **crash-preserving startup guard**, plus one-click project shells.
- **Invisible context saturation, rate limits & API cost** → **Live TPS, quota popover & 5-KPI usage dashboard**<br>
  A 36 px borderless telemetry bar displays real-time/per-step TPS (`t/s`) for 4 major CLIs, active model/effort, `Ctx` used bar, cumulative tokens, and `5h / 7d` remaining quota bars (solid = left) with a clickable summary popover; the Usage Dashboard features **5 KPI cards (including Est. API Value in USD)** and **By Model / By Session (newest-first)** breakdown views with automatic Antigravity subagent aggregation.

---

## Visual Tour

### 1. Live TPS Telemetry Bar, Quota Popover & 5-KPI Usage Dashboard
Click the status-bar chart icon or project context menu to inspect **all sessions in the current project** (or click `Tok` for single-session focus), with a live **Project / Session** scope badge, **5 KPI cards (Total Tokens, Est. API Value in USD, Cache Hit Rate, Sessions, Active Days)**, 52-week heatmap, monthly/weekly bars, and **By Model / By Session (sorted newest-first)** tabs.

![Usage Analytics Dashboard](assets/usage-dashboard.png)

### 2. Global Session Search & Prompt History Backfill Drawer
Right-click any project for `0 ms` cached cross-CLI session search or to open a PowerShell 7 / WSL shell in the project folder, and right-click any session to rename it. Slide out the Prompt History Drawer to filter, copy, or safely **backfill** prompts into the active AI CLI input (bracketed paste without auto-sending).

![Global Session Search and Prompt History Drawer](assets/history-search.png)

### 3. 9 Curated Themes (Dark & Light), One-Click Tabby Sync & Dual-Track Typography
Choose from **6 dark themes** (`Catppuccin Mocha`, `Tokyo Night`, `Dracula`, `Nord`, `Rosé Pine`, `Kanagawa Wave`), **3 light themes** (`Catppuccin Latte`, `Solarized Light`, `Silver`), or **Follow Tabby**, with a one-click **Apply to Tabby** toggle that harmonizes Tabby's tab bar, window chrome, and terminal background/ANSI colors (without editing `config.yaml`). Includes zero-tuning dual-track typography (`Noto Sans SC` + `Cascadia Code`, `11--20 px`), per-runtime CLI visibility toggles, independent bilingual UI, visual hotkey recording, and hidden-window low-power sleep.

![Appearance Themes and Dual-Track Typography Settings](assets/appearance-themes.png)

---

## Supported AI CLIs

All 8 CLIs include **local history discovery & exact resume**, **6-state live monitoring & in-place restart after CLI self-update**, **per-runtime show/hide controls**, **prompt history drawer**, and **3-tier token analytics**, with strict Windows / WSL environment isolation:

| AI CLI | Command | Live Status Bar Telemetry | Multi-Directory Env |
| :--- | :---: | :--- | :---: |
| **OpenAI Codex** | `codex` | `TPS` · `Model/Effort` · `Ctx %` · `Tokens` · `5h/7d` quota | `CODEX_HOME` |
| **Antigravity** | `agy` | `TPS` · `Confirm` · `Model/Effort` · `Ctx %` · `Tokens` · `5h/7d` model quota | Default Home |
| **Claude Code** | `claude` | `TPS` · `Model/Effort` · `Ctx %` · `Tokens` · `5h/7d` quota | `CLAUDE_CONFIG_DIR` |
| **OpenCode** | `opencode` | `TPS` · `Model/Effort` · `Ctx %` · `Tokens` | Default Home |
| **Pi Coding Agent** | `pi` | `Model/Effort` · `Ctx %` · `Tokens` | `PI_CODING_AGENT_DIR` |
| **Grok Build** | `grok` | `Model/Effort` · `Ctx %` · `Tokens` | Default Home |
| **Kimi Code** | `kimi` | `Model/Effort` · `Ctx %` · `Tokens` | `KIMI_CODE_HOME` |
| **GitHub Copilot CLI** | `copilot` | `Model` · `Ctx %` · `Tokens` | `COPILOT_HOME` |

---

## Quick Install

> Requires Windows 10 / 11 + official [Tabby](https://tabby.sh/) `v1.0.238+`. **Pre-built release -- no Node.js build required.**

**Option 1: One-Line PowerShell Install (Recommended)**

```powershell
$plugins = "$env:APPDATA\tabby\plugins\node_modules"
$zip = "$env:TEMP\tabby-oneai-v1.0.11.zip"
New-Item -ItemType Directory -Path $plugins -Force | Out-Null
Invoke-WebRequest -Uri "https://github.com/Happyeveryweek/Tabby-OneAI-Workbench/releases/download/v1.0.11/tabby-oneai-v1.0.11.zip" -OutFile $zip
Expand-Archive -LiteralPath $zip -DestinationPath $plugins -Force
Remove-Item -LiteralPath $zip -Force
```

**Option 2: Manual Download & Extract**

1. Download `tabby-oneai-v1.0.11.zip` from [**GitHub Releases**](https://github.com/Happyeveryweek/Tabby-OneAI-Workbench/releases/latest);
2. Place the `tabby-oneai` folder inside the zip directly into `%APPDATA%\tabby\plugins\node_modules\` (create `plugins` / `node_modules` manually if they do not exist yet);
3. Restart Tabby to see the **AI Workbench** sidebar on the left.

> **Important**: To automatically restore open AI sessions when restarting Tabby, enable **Recover tabs on startup** in Tabby settings. See the [**Installation & Setup Guide**](guides/INSTALL.en.md) for the exact folder tree, recommended Tabby settings, and developer build steps.

---

## Documentation

- [**Installation & Setup Guide (`guides/INSTALL.en.md`)**](guides/INSTALL.en.md): Exact extraction tree, PowerShell install/upgrade, required Tabby settings, uninstall, and isolated sandbox preview.
- [**User Guide & FAQ (`guides/USAGE.en.md`)**](guides/USAGE.en.md): Full workflow walkthrough, 6-state & TPS/quota reference, Tabby theme sync & per-runtime CLI visibility, shortcuts, troubleshooting FAQ, and local privacy guarantees.

---

## Feedback & Contact

- **Bug Reports & Feature Requests**: [GitHub Issues](https://github.com/Happyeveryweek/Tabby-OneAI-Workbench/issues)
- **Author Email**: [w6626176@gmail.com](mailto:w6626176@gmail.com)

---

## Credits & License

- **[Qingxuan365/oneAI](https://github.com/Qingxuan365/oneAI)**: Inspired our multi-AI CLI workspace concept; portions of the Codex rollout parser, CLI brand artwork, and appearance color palettes are adapted from OneAI (MIT License).
- **[stormzhang/token-tracker](https://github.com/stormzhang/token-tracker)**: Inspired the multi-model Token usage analytics dashboard, activity heatmap, and cache-read breakdown presentation.
- **[Eugeny/tabby](https://github.com/Eugeny/tabby)**: Built on top of the official Tabby plugin architecture. The GitHub Copilot icon is from [GitHub Octicons](https://github.com/primer/octicons) (MIT License). See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for full notices.
- Released under the **MIT License**.
