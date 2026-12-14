# User Guide & FAQ

**[English](USAGE.en.md) | [简体中文](USAGE.md)** · [Back to README](../README.en.md) · [Installation Guide](INSTALL.en.md)

---

## 1. Core Workflow

### 1. Add Projects, Sidebar Cards & Collapsed Rail (Windows & Multi-Distro WSL 2)
- **Project-First Hierarchy (`Project → AI CLI → Session`)**: The workbench is organized around your projects -- a single project can run multiple AI CLIs together, and each CLI can hold multiple active or historical sessions.
- **3-Step Environment-Aware Add Project**: Click **+ Add Project** at the bottom of the left sidebar, pick a runtime (`PowerShell 7` or any installed `WSL` distribution, showing detected CLI counts), and browse, enter, or one-click pick from **auto-discovered local folders with existing AI sessions**. Draft paths stay isolated per runtime with `/mnt/` cross-drive warnings, `\\wsl.localhost` UNC detection, live preflight validation, and optional display aliases.
- **Project Cards, Git Activity Bar & Collapsed Rail**:
  - Each project renders as a compact rounded card with a Windows icon or `WSL` badge plus its Git branch. When uncommitted changes or ahead/behind commits exist, a clickable **Git activity bar** displays `+add -del`, changed file count, and `↑ahead / ↓behind` (click to refresh; resilient to WSL `safe.directory=*`).
  - **Whole-Card Active Tint**: The project containing your active session adopts a cool theme-tinted surface with an elevated header band so active vs. inactive projects separate at a glance, while `Running` and `Confirm` projects display soft breathing borders.
  - **Collapsed Rail (`52 px`)**: Toggle the top-left collapse button (or `Ctrl-Alt-Shift-B`) to switch to compact 36×36 px rounded folder buttons with active highlight and bottom-right live status dots.
- Click the **pin icon** on a project header to pin it to the top. Right-click any project to **Start New Session**, **Search Session History…**, **Refresh Session History**, **View Project Usage**, **Open PowerShell 7 / WSL Shell**, or **Open Project Folder** (auto-translating WSL paths to `\\wsl.localhost\...`).

![Add Project, Multi-Account Launch, Close Guard, and Context Menus](../assets/guide-project-and-dialogs.png)

### 2. Launch, Resume & Crash-Safe Lifecycle
- **New Session**: Right-click a project → **Start New Session** (lists only CLIs detected and enabled for that runtime). Once your first message is written to disk, the sidebar title, prompt history drawer, and token counters bind automatically.
- **Resume History**: Double-click any historical session in the sidebar to resume it in a native Tabby tab using its exact directory, environment variables, and session ID. If already open, double-clicking focuses the existing pane.
- **Empty-Session Cleanup & Startup Crash Guard**: Newly opened AI tabs exited without sending a prompt are automatically cleaned up; if a CLI crashes immediately on startup, the tab stays open so error output is never swallowed.
- **Progressive List & Session Rename**: Each CLI group shows recent sessions cleanly by default; click **More** to expand or **Less** to fold back. Right-click any active or historical session to **Rename Session** (or reset to default) -- applies only to the workbench and Tabby tab title without mutating native CLI files.

### 3. Understanding the 6 Runtime States, Light-Flow Pulses & `New` Badges
All states stay synchronized across **native tabs**, the **36 px borderless status bar**, **sidebar project cards / CLI groups**, and **session dots** using a unified low-saturation palette:

| State | Color | Meaning |
| :--- | :---: | :--- |
| **`Running`** | Soft Blue | Agent is thinking, running tools, or executing background subagents -- 2×4 matrix spinner in sidebar, status bar & ahead of native tab icon, animated light-flow pulse along sidebar tree lines, plus soft breathing tab bar |
| **`Confirm`** | Warm Amber | Agent is waiting for interactive user input or approval (e.g., Antigravity questions, `Allow once`, `[y/n]`) -- 8×11 px pulsing exclamation badge on the native tab plus a warm breathing card border |
| **`Ready`** | Sage Green | Session is live and idle at the prompt, ready for your next instruction |
| **`Waiting`** | Warm Amber | Session is starting up or waiting quietly |
| **`Error`** | Muted Rose | The turn stopped on an API, quota, or auth error (auto-retries remain `Running`) |
| **`Exited`** | Hollow Grey | Historical/closed session (double-click to resume) |

- **`New` (`新输出`) Badge**: Lights up on background sessions when real background work finishes or enters `Confirm` / `Waiting`; clears automatically when you view the tab.
- **Close Guard**: Attempting to close a tab or Tabby window while tasks are `Running`, `Confirm`, or `Waiting` opens a confirmation dialog to prevent accidentally killing active agents.
- **3-Tier Native Tab Context**: Switching to non-AI terminal tabs keeps the 36 px top bar flush with zero jump -- showing the matched project and Git branch when inside a project, `WSL` / `PowerShell 7` / `CMD` / `Git Bash` / `SSH` for standalone shells, and clean blank chrome on welcome tabs.

### 4. Live TPS Bar, Quota Popover, 5-KPI Usage Dashboard & Prompt History Drawer
- **36 px Borderless Telemetry Bar**: Displays a single semantic status pill (`CLI · State · Live/Step TPS`) + project/runtime crumb on the left, and clean borderless monospace metrics (`Tok`, `5h / 7d` remaining quota, `Model / Effort`, `Ctx` used bar) on the right.
  - **Accurate TPS for 4 Major CLIs**: `OpenAI Codex`, `Antigravity`, `Claude Code`, and `OpenCode` display live/per-step generation speed (`t/s`) directly inside the status pill and preserve full speed metrics in the summary popover.
  - **Unified Progress Bar Semantics**: All `5h / 7d` quota bars use **solid = remaining (left)** and hollow = used; the `Ctx` bar uses **solid = used**, with tooltips and popover showing both used and remaining percentages.
  - **Clickable Quota & Context Popover**: Click `5h / 7d` to open a summary card showing account/plan, multi-pool remaining quota bars & reset countdowns, model & context fill, generation speed (`tok/s`), and session token breakdown with estimated API cost.
- **5-KPI Usage Dashboard**: Clicking the chart icon or project menu defaults to **all sessions in the current project** (while clicking `Tok` or a session menu locks onto that single session), supporting **Project → Session → Model** cascading filters across up to 500 sessions with automatic Antigravity subagent aggregation:
  - **5 Core KPI Cards**: `Total Tokens`, **`Est. API Value (USD)`** (calculated using public API list prices across GPT-6.3 Astra, GPT-6.2 Sol, Gemini 4, Claude 4.x, Grok, Kimi, etc. -- reference estimate, not subscription billing), `Cache Hit Rate`, `Sessions`, and `Active Days`.
  - **By Model / By Session Breakdown**: Under All Sessions, switch between **By Model** (6-column table with `Est. API`, stacked composition bar) and **By Session** (**sorted newest-first by latest active time**, showing per-session USD estimate, cache hit rate, and click-to-drill-down); the session dropdown also displays per-session USD estimates.

![Usage Analytics Dashboard](../assets/usage-dashboard.png)

- **Prompt History Drawer & Global Session Search**: Click the clock icon (or press `Ctrl-Alt-Shift-H`) to slide out all user prompts for the active session in reverse chronological order with keyword search, expand/collapse, one-click copy, and safe **Backfill** into the active focused AI CLI input (bracketed paste without sending); right-click any project for `0 ms` cached cross-CLI session search.

![Global Session Search and Prompt History Drawer](../assets/history-search.png)

### 5. Settings: 9 Themes + Tabby Sync, Multi-Account Directories, CLI Visibility & Shortcuts
Click the **gear icon** at the bottom left of the sidebar (or press `Ctrl-Alt-Shift-O`) to open **Workbench Settings** (showing the current plugin version in the header):

- **Appearance**: Switch **简体中文 / English** independently of Tabby, tune font size (`11--20 px`), search system fonts with auto letter-spacing, choose from **6 dark themes** (`Catppuccin Mocha`, `Tokyo Night`, `Dracula`, `Nord`, `Rosé Pine`, `Kanagawa Wave`), **3 light themes** (`Catppuccin Latte`, `Solarized Light`, `Silver`), or **Follow Tabby**, and toggle **Apply to Tabby** to harmonize Tabby's tab bar, window chrome, and terminal default background/ANSI palette (without modifying `config.yaml`).

![Appearance and Typography Settings](../assets/appearance-themes.png)

- **CLI Directories**: Pick the runtime first (defaults to your active project's runtime), then choose an AI CLI to configure multiple data directories / accounts for `Codex`, `Claude Code`, `Pi`, `Kimi Code`, and `GitHub Copilot` with live path existence checks.

![CLI Environment and Multi-Account Directories](../assets/guide-cli-directories.png)

- **AI CLI Display & Detection**: Re-scan `PATH` per runtime (`PowerShell 7` or each `WSL` distro) and **independently toggle show/hide per CLI per runtime** to keep your sidebar and launch menus clutter-free.

![Per-Runtime AI CLI Detection and Visibility Controls](../assets/guide-cli-detect.png)

- **Session Management (Workbench Records Only -- Never Deletes Local Logs)**: Removing a session from the sidebar only hides it from the workbench list and never deletes native CLI transcripts. Filter by project or CLI anytime to **Restore / Restore All**, or **Delete Record / Delete All** from the workbench history only.

![Recover Removed Sessions Grouped by Project](../assets/guide-session-recovery.png)

- **Shortcuts**: Click any shortcut to record a new keybinding with conflict detection and one-click reset:

| Action | Default Shortcut |
| :--- | :--- |
| Collapse / Expand Project Sidebar | `Ctrl-Alt-Shift-B` |
| Open Session / Project Usage Analytics | `Ctrl-Alt-Shift-U` |
| Toggle Prompt History Drawer | `Ctrl-Alt-Shift-H` |
| Open Workbench Settings | `Ctrl-Alt-Shift-O` |

---

## 2. Frequently Asked Questions (FAQ)

### Q1: Why didn't my open AI sessions automatically reopen when I restarted Tabby?
Automatic session recovery relies on Tabby's built-in tab recovery setting:
- **Path**: **Tabby Settings (top-right gear icon)** → **Application** → enable **Recover tabs on startup**.
- Once enabled, restarting Tabby automatically reopens your Windows and WSL AI CLI tabs and re-attaches them to the workbench status bar and sidebar.

### Q2: If I set Tabby's Default Terminal Profile to WSL (or PowerShell), does it break session recovery for the other environment?
**Not at all.** Every project in AI Workbench binds its own runtime (`pwsh.exe` for Windows projects, `wsl.exe --distribution <distro>` for WSL projects). Tabby's default profile only applies when clicking the `+` button for a regular shell tab.

### Q3: I installed an AI CLI, why doesn't it appear in a project's launch menu?
1. **Check runtime isolation**: Windows and WSL environments are strictly isolated (WSL projects ignore mounted `/mnt/*` host binaries and VS Code `copilot-shim` stubs). A CLI installed only on Windows won't appear in WSL projects, and vice versa.
2. **Check visibility toggle & detection cache**: Open **Workbench Settings → CLI Detection**, select the runtime, make sure the CLI's visibility switch is enabled, and click **Re-detect** if you installed it after launching Tabby.

### Q4: Exiting a CLI with `Ctrl+C`, `Esc`, or `/exit` closes the tab immediately -- is my conversation lost?
**No.** Closing the tab on clean exit keeps your tab bar tidy instead of leaving dead shell prompts behind. Your full transcript remains safely stored in the CLI's local history and appears as `Exited` in the sidebar -- double-click it anytime to resume with the exact same session ID (if a CLI fails during startup, the tab stays open so you can inspect the error).

### Q5: Does removing a session or project from the workbench delete my files or CLI logs?
**Never.** Removal only hides the item from the sidebar; no source code or CLI transcripts are deleted. You can restore removed sessions anytime under **Workbench Settings → Session Management**.

### Q6: What happens if an AI CLI prompts `Update now` (or I run `/update`) inside a session?
The workbench detects in-CLI self-updates across all 8 CLIs: it switches the task to `Running`, locks the tab from closing when the old process exits, and **automatically relaunches the newly updated CLI in-place inside the same tab** (or keeps the terminal output open if the update fails).

### Q7: Why are live metrics missing for Antigravity (`agy`) or Claude Code? Can I paste Windows screenshots into WSL Antigravity?
- Their statusLine bridge scripts require `node` to be available inside the corresponding Windows or WSL environment (`node -v`).
- For **Antigravity (`agy`)** in WSL, the plugin ships a native Windows clipboard bridge (`clipboard-image.exe`) so you can paste Windows screenshots directly into WSL sessions, and WSL file paths in terminal output can be clicked directly to open on Windows.

### Q8: Do Token totals and Est. API Value (USD) match my provider's official billing?
Usage analytics are parsed read-only from local CLI transcripts on disk. **Est. API Value (USD) is computed from public API reference list prices for reference only (not subscription billing)**; always refer to your provider's official dashboard for exact billing.

---

## 3. Privacy & Security

- **100% Local Read-Only Parsing**: All histories, prompts, and token statistics are parsed locally from disk. No backend server exists and zero code, prompts, or telemetry are ever uploaded.
- **Zero Credential Access**: API keys, OAuth tokens, and auth sessions stay exclusively inside each AI CLI; the plugin never writes secrets or terminal scrollback to external files or logs.
- **Scoped Local Storage**: Project lists, appearance preferences, CLI visibility settings, and custom directory mappings are stored only in the active Tabby profile's `localStorage`.
