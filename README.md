# Tabby-OneAI-Workbench (`tabby-oneai`)

**把 8 大主流 AI Coding CLI 收拢进官方 Tabby -- 不换终端、零功能阉割，让多项目、多 Agent 并行开发一眼可控**

`v1.0.11` · `Tabby v1.0.238+` · `Windows (PowerShell 7) & WSL 2` · `MIT License`

**[简体中文](README.md) | [English](README.en.md)**

[为什么用它](#为什么用它) · [核心界面预览](#核心界面预览) · [支持的 AI CLI](#支持的-8-大-ai-cli) · [快速安装](#快速安装) · [安装手册](guides/INSTALL.md) · [使用手册与常见问题](guides/USAGE.md)

![Tabby-OneAI-Workbench 主工作台全景](assets/workbench-overview.png)

---

## 为什么用它

**设计理念：以「项目」为基准，而不是以单个 CLI 为中心。**
在真实的 AI 辅助研发中，**一个项目下往往会同时用多个 AI CLI 协作写代码**（例如用 Codex 重构核心逻辑、Claude Code 写界面、Antigravity 做多步联调、Copilot 做局部修改），而**每个 AI CLI 下又会并行或留存多个独立会话**。传统终端把这些会话打散在一堆无序标签里，本插件用 **`项目 → AI CLI → 会话`** 三层工作台把它们彻底收拢：

- **终端标签越开越乱，历史会话找不到** → **添加项目即自动归集所有支持的 AI CLI 会话，双击秒续聊**<br>
  支持三步式环境感知「添加项目」弹窗（自动发现已有 AI 会话的本地项目、隔离 Windows / WSL 路径草稿与实时预检）；添加项目后自动扫描导入所有支持的 AI CLI 历史会话，侧栏卡片集成 **Git 改动统计条（`+增 -删` / 文件数 / 领先落后）**、**选中项目整卡冷调染色** 与 **收缩态状态圆点栏**，双击即按原目录、原环境精准恢复。
- **后台同时跑 3--5 个 Agent，全靠切标签轮询** → **36 px 原生融合顶栏 + 六态实时联动与光流指示**<br>
  顶栏与 Tabby 原生标签栏严格 36 px 齐平，支持普通终端三层上下文识别；顶部原生标签隐藏序号，运行中（`Running`，柔蓝）呈现 2×4 点阵旋转与侧栏树形光流，待确认（`Confirm`，暖砂金）呈现等宽叹号脉动与项目卡暖金呼吸，与就绪（`Ready`，鼠尾草绿）、等待（`Waiting`）、报错（`Error`）、历史（`Exited`）全界面同步联动，后台完成自动亮起「新输出」。
- **不想被第三方套壳客户端阉割 CLI 能力** → **100% 官方原生 Tabby 终端 + WSL 专项增强**<br>
  每个会话都在原生 Tabby 终端中运行，完整保留斜杠命令、交互审批（`y/n`）、全屏 Diff、Vim 键位与原生分屏（Split Tab）；内置 **WSL Antigravity (`agy`) 原生剪贴板截图粘贴桥接**、**WSL 文件链接直开**、**空会话退出自动清理** 与 **启动异常保屏防吞错**，右键项目可直开当前目录的 PowerShell 7 / WSL 控制台。
- **长对话不知不觉打满上下文、触发限额或烧钱无感** → **实时 TPS + 摘要浮层 + 5 卡 API 估算用量大盘**<br>
  36 px 无框状态栏实时展示 4 大 CLI 精准生成速度（`t/s`）、模型与推理档位、`Ctx` 已用进度条、累计 Tokens 与 `5h / 7d` 剩余额度（统一实心 = 剩余），点击额度区展开完整摘要浮层；用量大盘升级 **5 张核心 KPI（含 API 等值估算 USD）** 与 **「按模型 / 按会话（时间倒序）」** 双维度切换，自动归并 Antigravity 子 Agent 消耗。

---

## 核心界面预览

### 1. 实时 TPS 状态栏、额度摘要浮层与 5 卡用量大盘
点击状态栏图表按钮或项目右键默认查看**当前项目全部会话**用量（点击 `Tok` 则直达单会话），弹窗标题实时标明「当前项目 / 当前会话」作用域；提供 **总 Tokens、API 等值估算（USD）、缓存读取占比、统计会话、活跃天数** 5 张 KPI 卡片、52 周热力图、月/周柱状图，以及 **按模型 / 按会话（按最近活跃时间倒序）** 双维度明细切换。

![用量统计大盘](assets/usage-dashboard.png)

### 2. 全局历史会话检索与提示词安全回填抽屉
右键任意项目即可 `0 ms` 秒开跨 CLI 历史会话搜索、直开 PowerShell 7 / WSL 控制台，或右键会话一键重命名；随时拉出右侧「历史提示词」抽屉，倒序回看、搜索、复制或**安全回填**至当前聚焦的 AI 会话输入框（括号粘贴、不自动发送）。

![全局查找历史会话与历史提示词抽屉](assets/history-search.png)

### 3. 9 套深浅主题、一键同步 Tabby 与免调参双轨字体
内置 **6 套深色主题**（`Catppuccin Mocha`、`Tokyo Night`、`Dracula`、`Nord`、`Rosé Pine`、`Kanagawa Wave`）、**3 套浅色主题**（`Catppuccin Latte`、`Solarized Light`、`Silver`）与跟随 Tabby，支持**一键「同时应用到 Tabby」**将配色同步至 Tabby 标签栏、外框与终端默认底色（不改动 `config.yaml`）；默认双轨免调参字体（`Noto Sans SC` + `Cascadia Code`，字号 `11--20 px`），支持独立中英文切换、按运行环境隐藏/显示指定 CLI、可视化快捷键录制与窗口隐藏自动休眠低功耗优化。

![外观主题与双轨字体排版设置](assets/appearance-themes.png)

---

## 支持的 8 大 AI CLI

所有 CLI 均支持 **本地历史扫描与双击精准恢复**、**六态实时运行监控与自更新原地重启**、**按运行环境独立显示/隐藏**、**历史提示词抽屉** 及 **三级用量统计大盘**，且严格隔离 Windows 与各 WSL 发行版环境：

| AI CLI | 命令 | 状态栏实时指标 | 多目录 / 多账号变量 |
| :--- | :---: | :--- | :---: |
| **OpenAI Codex** | `codex` | `TPS` · `Model/Effort` · `Ctx %` · `Tokens` · `5h/7d` 额度 | `CODEX_HOME` |
| **Antigravity** | `agy` | `TPS` · `Confirm` · `Model/Effort` · `Ctx %` · `Tokens` · `5h/7d` 多模型额度 | 环境默认目录 |
| **Claude Code** | `claude` | `TPS` · `Model/Effort` · `Ctx %` · `Tokens` · `5h/7d` 额度 | `CLAUDE_CONFIG_DIR` |
| **OpenCode** | `opencode` | `TPS` · `Model/Effort` · `Ctx %` · `Tokens` | 环境默认目录 |
| **Pi Coding Agent** | `pi` | `Model/Effort` · `Ctx %` · `Tokens` | `PI_CODING_AGENT_DIR` |
| **Grok Build** | `grok` | `Model/Effort` · `Ctx %` · `Tokens` | 环境默认目录 |
| **Kimi Code** | `kimi` | `Model/Effort` · `Ctx %` · `Tokens` | `KIMI_CODE_HOME` |
| **GitHub Copilot CLI** | `copilot` | `Model` · `Ctx %` · `Tokens` | `COPILOT_HOME` |

---

## 快速安装

> 适用于 Windows 10 / 11 + 官方 [Tabby](https://tabby.sh/) `v1.0.238+`，**免编译、无需安装 Node.js**。

**方式一：PowerShell 一键下载安装（推荐）**

```powershell
$plugins = "$env:APPDATA\tabby\plugins\node_modules"
$zip = "$env:TEMP\tabby-oneai-v1.0.11.zip"
New-Item -ItemType Directory -Path $plugins -Force | Out-Null
Invoke-WebRequest -Uri "https://github.com/Happyeveryweek/Tabby-OneAI-Workbench/releases/download/v1.0.11/tabby-oneai-v1.0.11.zip" -OutFile $zip
Expand-Archive -LiteralPath $zip -DestinationPath $plugins -Force
Remove-Item -LiteralPath $zip -Force
```

**方式二：手动下载压缩包解压**

1. 从 [**GitHub Releases**](https://github.com/Happyeveryweek/Tabby-OneAI-Workbench/releases/latest) 下载 `tabby-oneai-v1.0.11.zip`；
2. 将压缩包内自带的 `tabby-oneai` 文件夹放入 `%APPDATA%\tabby\plugins\node_modules\`（若没有 `plugins` 或 `node_modules` 目录请先手动新建）；
3. 重启 Tabby 即可在左侧看到 **AI 工作台**。

> **重要提示**：如需在重启 Tabby 后自动恢复上次打开的 AI 会话，请开启 Tabby 的 **「启动时恢复上次打开的标签页」**。详细目录结构图示、必做配置与源码编译方式见 [**安装与环境配置手册**](guides/INSTALL.md) 。

---

## 文档导航

- [**安装与环境配置手册 (`guides/INSTALL.md`)**](guides/INSTALL.md)：手动解压目录层级图、PowerShell 一键安装/升级、必做 Tabby 配置路径、卸载与开发者沙箱调试。
- [**使用手册与常见问题 (`guides/USAGE.md`)**](guides/USAGE.md)：完整上手指南、六态标识与 TPS/额度说明、主题联动与按环境隐藏 CLI、快捷键、常见问题排查与 100% 本地隐私说明。

---

## 反馈与联系

- **问题反馈 / 功能建议**：欢迎提交 [GitHub Issues](https://github.com/Happyeveryweek/Tabby-OneAI-Workbench/issues)
- **作者联系邮箱**：[w6626176@gmail.com](mailto:w6626176@gmail.com)

---

## 致谢与开源许可

- **[Qingxuan365/oneAI](https://github.com/Qingxuan365/oneAI)**：参考了其多 AI CLI 工作台设计理念，并迁移改编了部分 Codex 会话解析、CLI 品牌图标与主题色板（MIT License）。
- **[stormzhang/token-tracker](https://github.com/stormzhang/token-tracker)**：参考了其多模型 Token 用量统计看板、活跃热力图与缓存命中拆分的数据呈现设计。
- **[Eugeny/tabby](https://github.com/Eugeny/tabby)**：宿主终端扩展能力构建于官方 Tabby 插件架构之上；GitHub Copilot 图标来自 [GitHub Octicons](https://github.com/primer/octicons)（MIT License）。完整第三方声明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) 。
- 本项目基于 **MIT License** 开源。
