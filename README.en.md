# Tabby-OneAI-Workbench (`tabby-oneai`)

**Bring 8 mainstream AI Coding CLIs into official Tabby -- keep 100% native terminal fidelity while managing multi-project, multi-agent sessions at a glance.**

`v1.0.10` · `Tabby v1.0.238+` · `Windows (PowerShell 7) & WSL 2` · `MIT License`

**[English](README.en.md) | [简体中文](README.md)**

[Why Use It?](#why-use-it) · [Visual Tour](#visual-tour) · [Supported AI CLIs](#supported-ai-clis) · [Quick Install](#quick-install) · [Installation Guide](guides/INSTALL.en.md) · [User Guide & FAQ](guides/USAGE.en.md)

![Tabby-OneAI-Workbench Main Overview](assets/workbench-overview.png)

---

## Why Use It?

**Design Philosophy: Project-First, Not Tool-First.**
In real AI-assisted engineering, **a single project often involves multiple AI CLIs working together** (e.g., Codex for backend architecture, Claude Code for UI, Antigravity for multi-step debugging, Copilot for quick edits), and **each CLI holds multiple parallel or historical sessions**. Instead of scattering them across unnamed tabs, this workbench unifies everything around a **`Project → AI CLI → Session`** hierarchy:

- **Tab chaos & lost sessions** → **Add a project once to auto-import all supported AI CLI sessions**<br>
  Simply add your Windows or WSL 2 project directory -- the workbench **automatically scans and populates existing historical sessions from all supported AI CLIs** under that project. Stop hunting for `--resume <uuid>`; double-click any session to focus or resume it in its exact directory and runtime.
- **Polling background agents by hand** → **Real-time 5-state sync & clean running dot-matrix tabs**<br>
  Native tab index numbers are hidden by default, with a 2×4 matrix spinner placed ahead of running CLI icons. Thinking (`Running`), waiting for approval (`Waiting`), stopped on error (`Error`), and idle (`Ready`) stay synchronized across the breathing tab bar, status bar, and sidebar, with `New` unread badges clearing once viewed.
- **GUI chat wrappers break native CLI workflows** → **100% official native Tabby terminal**<br>
  Zero compromises on slash commands, interactive `y/n` prompts, full-screen diffs, Vim keybindings, or native split panes. Right-click any project to launch a PowerShell 7 / WSL shell directly in that directory, or right-click any session to rename it cleanly in the workbench.
- **Invisible context saturation & rate limits** → **Clickable quota popover & full-project usage dashboard**<br>
  Monitor active model, context window fill (3-color warning bar), cumulative tokens, and `5h / 7d` quota timers (click the quota pill for a full multi-pool popover), and click the chart button for a full-project 52-week heatmap that automatically includes nested Antigravity subagent usage.

---

## Visual Tour

### 1. Live Telemetry Bar, Quota Popover & 3-Tier Usage Analytics
Click the status-bar chart icon or project context menu to inspect **all sessions in the current project** (or click the `Tokens` pill for single-session focus), with a live **Project / Session** scope badge in the modal header, 52-week heatmap, monthly/weekly bars, Input / Cache Read / Output splits, and automatic Antigravity subagent aggregation.

![Usage Analytics Dashboard](assets/usage-dashboard.png)

### 2. Global Session Search & Prompt History Backfill Drawer
Right-click any project for `0 ms` cached cross-CLI session search or to open a PowerShell 7 / WSL shell in the project folder, and right-click any session to rename it. Slide out the Prompt History Drawer to filter, copy, or safely **backfill** prompts into the active AI CLI input (bracketed paste without auto-sending).

![Global Session Search and Prompt History Drawer](assets/history-search.png)

### 3. 6 Curated Dark Themes, Zero-Tuning Typography & Bilingual UI
Choose from 6 curated dark palettes (`Catppuccin Mocha`, `Tokyo Night`, `Dracula`, `Nord`, `Rosé Pine`, `Kanagawa Wave`) plus Follow Tabby, enjoy crisp dual-track typography (`Noto Sans SC` + `Cascadia Code`), independent Chinese/English switching, visual hotkey recording, and low-power hidden-window sleep optimization.

![Appearance Themes and Dual-Track Typography Settings](assets/appearance-themes.png)

---

## Supported AI CLIs

All 8 CLIs include **local history discovery & exact resume**, **5-state live monitoring & in-place restart after CLI self-update**, **prompt history drawer**, and **3-tier token analytics**, with strict Windows / WSL environment isolation:

| AI CLI | Command | Live Status Bar Telemetry | Multi-Directory Env |
| :--- | :---: | :--- | :---: |
| **OpenAI Codex** | `codex` | `Model/Effort` · `Ctx %` · `Tokens` · `5h/7d` quota | `CODEX_HOME` |
| **Antigravity** | `agy` | `Model/Effort` · `Ctx %` · `Tokens` · `5h/7d` model quota | Default Home |
| **Claude Code** | `claude` | `Model/Effort` · `Ctx %` · `Tokens` · `5h/7d` quota | `CLAUDE_CONFIG_DIR` |
| **Pi Coding Agent** | `pi` | `Model/Effort` · `Ctx %` · `Tokens` | `PI_CODING_AGENT_DIR` |
| **OpenCode** | `opencode` | `Model/Effort` · `Ctx %` · `Tokens` | Default Home |
| **Grok Build** | `grok` | `Model/Effort` · `Ctx %` · `Tokens` | Default Home |
| **Kimi Code** | `kimi` | `Model/Effort` · `Ctx %` · `Tokens` | `KIMI_CODE_HOME` |
| **GitHub Copilot CLI** | `copilot` | `Model` · `Ctx %` · `Tokens` | `COPILOT_HOME` |

---

## Quick Install

> Requires Windows 10 / 11 + official [Tabby](https://tabby.sh/) `v1.0.238+`. **Pre-built release -- no Node.js build required.**

**Option 1: One-Line PowerShell Install (Recommended)**

```powershell
$plugins = "$env:APPDATA\tabby\plugins\node_modules"
$zip = "$env:TEMP\tabby-oneai-v1.0.10.zip"
New-Item -ItemType Directory -Path $plugins -Force | Out-Null
Invoke-WebRequest -Uri "https://github.com/Happyeveryweek/Tabby-OneAI-Workbench/releases/download/v1.0.10/tabby-oneai-v1.0.10.zip" -OutFile $zip
Expand-Archive -LiteralPath $zip -DestinationPath $plugins -Force
Remove-Item -LiteralPath $zip -Force
```

**Option 2: Manual Download & Extract**

1. Download `tabby-oneai-v1.0.10.zip` from [**GitHub Releases**](https://github.com/Happyeveryweek/Tabby-OneAI-Workbench/releases/latest);
2. Place the `tabby-oneai` folder inside the zip directly into `%APPDATA%\tabby\plugins\node_modules\` (create `plugins` / `node_modules` manually if they do not exist yet);
3. Restart Tabby to see the **AI Workbench** sidebar on the left.

> **Important**: To automatically restore open AI sessions when restarting Tabby, enable **Recover tabs on startup** in Tabby settings. See the [**Installation & Setup Guide**](guides/INSTALL.en.md) for the exact folder tree, recommended Tabby settings, and developer build steps.

---

## Documentation

- [**Installation & Setup Guide (`guides/INSTALL.en.md`)**](guides/INSTALL.en.md): Exact extraction tree, PowerShell install/upgrade, required Tabby settings, uninstall, and isolated sandbox preview.
- [**User Guide & FAQ (`guides/USAGE.en.md`)**](guides/USAGE.en.md): Full workflow walkthrough, 5-state indicators, shortcuts, multi-account isolation, troubleshooting FAQ, and local privacy guarantees.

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
