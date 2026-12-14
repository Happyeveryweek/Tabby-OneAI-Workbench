import { AfterViewInit, ChangeDetectorRef, Component, ElementRef, HostListener, Inject, Injectable, Injector, Input, NgZone, OnDestroy, OnInit, ViewChild } from '@angular/core';
import { posix, win32 } from 'node:path';
import { Subject } from 'rxjs';
import type { Subscription } from 'rxjs';
import { BaseTabComponent } from './host';
import type { Tab } from './host';
import { distributions, environment, resolveNativeTabContext, terminalCommand } from './commands';
import type { GitStatus, NativeTabContext, Project } from './commands';
import { cliBrand, supportedCli, terminalIconSource } from './cli-icons';
import { WorkbenchI18n } from './i18n';
import { statusDisplay, taskStatusLabel, WorkspaceService } from './workspace';
import type { DiscoveredProject, ProjectCandidateReport, Task } from './workspace';
import { defaultAccount } from './codex';
import type { HistoryEntry } from './codex';
import { formatThroughputTps } from './codex-data';
import type { Quota, QuotaPool, QuotaWindow, ThroughputMetric } from './codex-data';

@Injectable()
export class WorkbenchNavigation {
    readonly overlay$ = new Subject<{ page: 'history' | 'usage' | 'settings' | 'search'; session?: Task | HistoryEntry; project?: Project; cli?: string }>();
    private tab?: Tab;

    constructor(@Inject(WorkspaceService) private readonly workspace: WorkspaceService) {}

    open(page: 'tasks' | 'history' | 'usage' | 'settings' | 'search', session?: Task | HistoryEntry, project?: Project, cli?: string): void {
        if (page !== 'tasks') {
            this.overlay$.next({ page, session, project, cli });
            return;
        }
        const app = this.workspace.app;
        if (this.tab && app.tabs.includes(this.tab)) app.selectTab(this.tab);
        else this.tab = app.openNewTabRaw({ type: WorkbenchTab });
    }
}

const theme = `
    :host { color:var(--palette-fg,var(--theme-fg,#e5edf5)); --oneai-surface:var(--palette-surface,var(--theme-bg-more,#18212b));
        --oneai-line:var(--palette-line,color-mix(in srgb,currentColor 16%,transparent));
        --oneai-tree-line:color-mix(in srgb,var(--palette-fg-subtle,currentColor) 36%,transparent);
        --oneai-active:var(--palette-selected,color-mix(in srgb,#29b5e5 17%,transparent));
        --oneai-accent:var(--palette-accent,light-dark(#2e6d99,#6ea5ce)); --oneai-green:var(--palette-success,light-dark(#34764c,#74b484));
        --oneai-amber:var(--palette-warning,light-dark(#936925,#c9a265)); --oneai-red:var(--palette-danger,light-dark(#a4404f,#cc7480));
        --oneai-purple:var(--palette-violet,light-dark(#6c5296,#9d8ec4)); }
    button { font:inherit; color:inherit; background:transparent; border:0; border-radius:6px; min-height:28px; cursor:pointer }
    button:hover:not(:disabled) { background:var(--palette-hover,color-mix(in srgb,currentColor 8%,transparent)) }
    button:focus-visible { outline:2px solid var(--oneai-accent); outline-offset:-2px }
    .quiet { opacity:.73 }
    .ellipsis { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; min-width:0 }

    /* 全插件统一低饱和护眼状态视觉规范：Running = 柔蓝，Ready = 鼠尾草绿，Confirm / Waiting = 暖砂金，Error = 干枯玫瑰红 */
    .running,.working { color:var(--oneai-accent) }
    .ready,.online,.safe { color:var(--oneai-green) }
    .starting,.unread,.confirm,.waiting,.dormant,.warn { color:var(--oneai-amber) }
    .stopped { color:var(--palette-fg-faint,color-mix(in srgb,currentColor 52%,transparent)) }
    .failed,.error,.danger { color:var(--oneai-red) }

    @keyframes oneai-confirm-pulse {
        0%, 100% { opacity:.48; }
        50% { opacity:1; }
    }
    .dot { width:5px; height:5px; border-radius:50%; background:currentColor; flex:none; box-sizing:border-box; }
    .dot.confirm { animation:oneai-confirm-pulse 1.8s ease-in-out infinite; }
    .dot.stopped,.stopped > .dot {
        background:transparent; border:1.5px solid currentColor;
    }

    @keyframes oneai-matrix-spin {
        0%   { opacity:1; }
        18%  { opacity:.82; }
        38%  { opacity:.44; }
        62%  { opacity:.22; }
        100% { opacity:.22; }
    }
    .state-spinner {
        width:8px; height:11px; display:inline-grid;
        grid-template-columns:repeat(2,2px); grid-template-rows:repeat(4,2px);
        gap:1px 1.5px; align-content:center; justify-content:center; flex:none;
    }
    .state-spinner i {
        display:block; width:2px; height:2px; border-radius:.4px;
        background:currentColor; animation:oneai-matrix-spin .96s steps(8, end) infinite;
    }
    .state-spinner i:nth-child(1) { animation-delay:0s; }
    .state-spinner i:nth-child(2) { animation-delay:-.84s; }
    .state-spinner i:nth-child(4) { animation-delay:-.72s; }
    .state-spinner i:nth-child(6) { animation-delay:-.60s; }
    .state-spinner i:nth-child(8) { animation-delay:-.48s; }
    .state-spinner i:nth-child(7) { animation-delay:-.36s; }
    .state-spinner i:nth-child(5) { animation-delay:-.24s; }
    .state-spinner i:nth-child(3) { animation-delay:-.12s; }
    @media (prefers-reduced-motion: reduce) {
        .state-spinner i,.dot.confirm { animation:none; opacity:.85; }
    }

    .status-badge { display:inline-flex; align-items:center; gap:5px; padding:0; white-space:nowrap;
        font-size:var(--oneai-size-small); font-weight:600; line-height:1.2;
        background:transparent; border:0; border-radius:0; flex:none; }

    /* 全组件极细透明轨道滚动条（默认隐身、悬停显现） */
    ::-webkit-scrollbar { width:6px; height:6px; }
    ::-webkit-scrollbar-track,::-webkit-scrollbar-corner { background:transparent; }
    ::-webkit-scrollbar-button { display:none; width:0; height:0; }
    ::-webkit-scrollbar-thumb { background-color:transparent; border-radius:999px; border:1.5px solid transparent;
        background-clip:content-box; min-height:28px; }
    *:hover::-webkit-scrollbar-thumb { background-color:color-mix(in srgb,var(--palette-fg-subtle,currentColor) 34%,transparent); }
    ::-webkit-scrollbar-thumb:hover { background-color:color-mix(in srgb,var(--palette-fg-subtle,currentColor) 58%,transparent); }
    ::-webkit-scrollbar-thumb:active { background-color:color-mix(in srgb,var(--oneai-accent) 72%,transparent); }
`;

@Component({
    selector: 'oneai-projects',
    styles: [theme, `
        :host { display:flex; flex:none; min-width:0; max-width:100% }
        .panel { display:flex; flex-direction:column; position:relative;
            background:var(--oneai-surface); max-width:41vw; min-height:0 }
        .panel:not(.standalone) > :is(.tree-search-wrap, .tree-wrap, .folder-error, footer) {
            border-inline-end:1px solid var(--oneai-line); }
        .panel.standalone { max-width:none; width:100%!important; border:0 }
        header { position:relative; flex:none; display:flex; align-items:center; justify-content:space-between; gap:6px;
            height:var(--oneai-header-height,var(--tabs-height,38px)); min-height:var(--oneai-header-height,var(--tabs-height,38px));
            box-sizing:border-box; padding:var(--oneai-header-pad-top,0px) 8px 0; overflow:hidden;
            border-bottom:1px solid var(--oneai-tabbar-line,var(--oneai-line));
            background:var(--oneai-tabbar-bg,var(--palette-panel,var(--theme-bg-more,var(--oneai-surface))));
            color:var(--oneai-tabbar-fg,inherit); -webkit-app-region:drag; }
        header button { -webkit-app-region:no-drag; }
        .fused-header { display:flex; align-items:center; gap:7px; min-width:0; flex:1; overflow:hidden; }
        .sidebar-toggle { width:26px; height:26px; min-height:26px; padding:0; border-radius:6px; display:grid; place-items:center;
            color:var(--oneai-tabbar-fg-subtle,var(--palette-fg-subtle,inherit)); flex:none; }
        .sidebar-toggle svg { width:15px!important; height:15px!important; display:block; flex:none; }
        .sidebar-toggle:hover:not(:disabled) { background:var(--oneai-tabbar-hover,var(--palette-hover,color-mix(in srgb,currentColor 8%,transparent)));
            color:var(--oneai-tabbar-fg,inherit); }
        .fused-context { display:inline-flex; align-items:center; gap:6px; min-width:0; flex:1; overflow:hidden; font-size:var(--oneai-size-meta); line-height:1.2; }
        .fused-project { font-weight:600; color:var(--oneai-tabbar-fg,inherit); min-width:0; }
        .fused-branch { display:inline-flex; align-items:center; gap:3px; flex:none; max-width:84px; overflow:hidden;
            font:var(--oneai-size-caption) var(--oneai-mono-font,Consolas,monospace); color:var(--oneai-purple); }
        .fused-branch svg { width:11px!important; height:11px!important; display:block; flex:none; opacity:.85; }
        .fused-dirty { color:var(--oneai-amber); margin-inline-start:1px; flex:none; }
        .fused-native { font-weight:600; color:var(--oneai-tabbar-fg-subtle,var(--palette-fg-subtle,inherit)); min-width:0; }
        .rail header { padding:0; justify-content:center }
        .rail .fused-header { flex:none; justify-content:center; }

        /* 侧栏快速筛选框：与右侧顶部状态栏严格等高齐平，形成第二条贯通水平线 */
        .tree-search-wrap { flex:none; height:var(--oneai-status-height,36px); min-height:var(--oneai-status-height,36px);
            box-sizing:border-box; display:flex; align-items:center; padding:0 8px;
            border-bottom:1px solid var(--oneai-line); background:var(--oneai-surface); }
        .tree-search-box { flex:1; min-width:0; display:flex; align-items:center; gap:7px; height:24px; padding:0 8px; border-radius:6px;
            background:var(--palette-panel,color-mix(in srgb,currentColor 4%,transparent)); border:1px solid var(--oneai-line); }
        .tree-search-box:focus-within { border-color:var(--oneai-accent); }
        .tree-search-box i { font-size:var(--oneai-size-caption); opacity:.62; }
        .tree-search-box input { flex:1; min-width:0; border:0; outline:0; background:transparent; color:inherit;
            font:inherit; font-size:var(--oneai-size-meta); }

        .tree-wrap { position:relative; flex:1 1 auto; min-height:0; display:flex; flex-direction:column; }
        .tree { overflow-x:hidden; overflow-y:auto; padding:7px 8px 12px; flex:1 1 auto; min-height:0; }
        .tree::-webkit-scrollbar { display:none; }
        .tree-scrollbar { position:absolute; top:6px; right:2px; bottom:6px; width:8px; pointer-events:none; z-index:4;
            opacity:0; transition:opacity .18s ease; }
        .tree-wrap:hover .tree-scrollbar.scrollable,
        .tree-wrap.scrolling .tree-scrollbar.scrollable,
        .tree-wrap.dragging .tree-scrollbar.scrollable { opacity:1; }
        .tree-scrollbar-thumb { position:absolute; right:1px; top:0; width:3.5px; border-radius:999px;
            background:color-mix(in srgb,var(--palette-fg-subtle,currentColor) 42%,transparent);
            pointer-events:auto; cursor:pointer; transition:background-color .14s ease,width .14s ease; }
        .tree-scrollbar-thumb:hover { width:4.5px; background:color-mix(in srgb,var(--palette-fg-subtle,currentColor) 68%,transparent); }
        .tree-wrap.dragging .tree-scrollbar-thumb { width:4.5px; background:color-mix(in srgb,var(--oneai-accent) 78%,transparent); }
        .message { margin:10px; font-size:var(--oneai-size-body) }
        .project { margin-bottom:7px; border-radius:9px; overflow:hidden;
            background:color-mix(in srgb,currentColor 2.2%,transparent);
            border:1px solid color-mix(in srgb,var(--oneai-line) 74%,transparent);
            transition:border-color .16s ease,box-shadow .16s ease,background .16s ease; }
        .project:last-child { margin-bottom:0; }
        .project:hover:not(.active-project):not(.running-project):not(.confirm-project) {
            border-color:color-mix(in srgb,var(--oneai-accent) 34%,var(--oneai-line));
            background:color-mix(in srgb,currentColor 3.6%,transparent);
        }
        .project:not(.active-project) .project-title {
            color:color-mix(in srgb,var(--palette-fg,currentColor) 84%,var(--palette-fg-subtle,currentColor));
        }
        .project:not(.active-project) .folder-mark {
            color:color-mix(in srgb,var(--oneai-accent) 72%,var(--palette-fg-subtle,currentColor));
        }
        @keyframes oneai-project-running-glow {
            0%, 100% {
                border-color:color-mix(in srgb,var(--oneai-accent) 54%,var(--oneai-line));
                box-shadow:0 0 0 1px color-mix(in srgb,var(--oneai-accent) 16%,transparent);
            }
            50% {
                border-color:color-mix(in srgb,var(--oneai-accent) 88%,var(--oneai-line));
                box-shadow:0 0 0 1px color-mix(in srgb,var(--oneai-accent) 32%,transparent),
                    0 0 10px -2px color-mix(in srgb,var(--oneai-accent) 28%,transparent);
            }
        }
        @keyframes oneai-project-confirm-glow {
            0%, 100% {
                border-color:color-mix(in srgb,var(--oneai-amber) 58%,var(--oneai-line));
                box-shadow:0 0 0 1px color-mix(in srgb,var(--oneai-amber) 18%,transparent);
            }
            50% {
                border-color:color-mix(in srgb,var(--oneai-amber) 90%,var(--oneai-line));
                box-shadow:0 0 0 1px color-mix(in srgb,var(--oneai-amber) 34%,transparent),
                    0 0 10px -2px color-mix(in srgb,var(--oneai-amber) 30%,transparent);
            }
        }
        .project.active-project {
            border-color:color-mix(in srgb,var(--oneai-accent) 48%,var(--oneai-line));
            box-shadow:0 4px 14px -4px color-mix(in srgb,var(--oneai-accent) 22%,transparent),
                inset 0 1px 0 color-mix(in srgb,var(--oneai-accent) 22%,transparent);
            background:linear-gradient(180deg,
                color-mix(in srgb,var(--oneai-accent) 16%,var(--oneai-surface)) 0%,
                color-mix(in srgb,var(--oneai-accent) 11%,var(--oneai-surface)) 38%,
                color-mix(in srgb,var(--oneai-accent) 8.5%,var(--oneai-surface)) 100%);
            --oneai-tree-line:color-mix(in srgb,var(--oneai-accent) 34%,var(--palette-line-strong,var(--oneai-line)));
        }
        .project.active-project > .project-head {
            background:color-mix(in srgb,var(--oneai-accent) 10%,transparent);
        }
        .project.active-project > .project-head:hover,
        .project.active-project > .project-head:focus-within {
            background:color-mix(in srgb,var(--oneai-accent) 16%,transparent);
        }
        .project.active-project .project-name:hover { background:transparent; }
        .project.active-project .project-title { color:var(--palette-fg,inherit); }
        .project.active-project .folder-mark { color:var(--oneai-accent); }
        .project.active-project > .project-body {
            border-top-color:color-mix(in srgb,var(--oneai-accent) 28%,var(--oneai-line));
        }
        .project.active-project .project-git-bar {
            border-bottom-color:color-mix(in srgb,var(--oneai-accent) 22%,var(--oneai-line));
        }
        .project.active-project .task-row.active {
            background:color-mix(in srgb,var(--oneai-accent) 24%,var(--oneai-surface));
            border-color:color-mix(in srgb,var(--oneai-accent) 56%,var(--oneai-line));
            box-shadow:inset 0 1px 0 color-mix(in srgb,#ffffff 10%,transparent);
        }
        .project.active-project .task-row.active .session-title {
            color:var(--palette-fg,inherit);
            font-weight:600;
        }
        .project.running-project {
            border-color:color-mix(in srgb,var(--oneai-accent) 76%,var(--oneai-line));
            box-shadow:0 0 0 1px color-mix(in srgb,var(--oneai-accent) 26%,transparent);
            background:linear-gradient(180deg,color-mix(in srgb,var(--oneai-accent) 8%,transparent) 0%,color-mix(in srgb,currentColor 2.4%,transparent) 44px);
            animation:oneai-project-running-glow 2.8s ease-in-out infinite;
        }
        .project.active-project.running-project {
            background:linear-gradient(180deg,
                color-mix(in srgb,var(--oneai-accent) 18%,var(--oneai-surface)) 0%,
                color-mix(in srgb,var(--oneai-accent) 11.5%,var(--oneai-surface)) 40%,
                color-mix(in srgb,var(--oneai-accent) 9%,var(--oneai-surface)) 100%);
        }
        .project.confirm-project {
            border-color:color-mix(in srgb,var(--oneai-amber) 78%,var(--oneai-line));
            box-shadow:0 0 0 1px color-mix(in srgb,var(--oneai-amber) 28%,transparent);
            background:linear-gradient(180deg,color-mix(in srgb,var(--oneai-amber) 10%,transparent) 0%,color-mix(in srgb,currentColor 2.4%,transparent) 44px);
            animation:oneai-project-confirm-glow 2.2s ease-in-out infinite;
        }
        .project.active-project.confirm-project {
            background:linear-gradient(180deg,
                color-mix(in srgb,var(--oneai-amber) 15%,var(--oneai-surface)) 0%,
                color-mix(in srgb,var(--oneai-accent) 10%,var(--oneai-surface)) 36%,
                color-mix(in srgb,var(--oneai-accent) 8%,var(--oneai-surface)) 100%);
        }
        .project.active-project.confirm-project > .project-head {
            background:color-mix(in srgb,var(--oneai-amber) 10%,transparent);
        }
        @media (prefers-reduced-motion: reduce) {
            .project.running-project,.project.confirm-project { animation:none; }
        }
        .project-head,.task { display:flex; align-items:center; gap:6px; min-width:0 }
        .project-head { padding:2px 4px 2px 1px; border-radius:0; }
        .project-head:hover,.project-head:focus-within { background:var(--palette-hover,color-mix(in srgb,currentColor 5%,transparent)); }
        .project-name { display:flex; align-items:center; gap:5.5px; min-width:0; flex:1; padding:4px 5px; text-align:start; border-radius:6px; }
        .project-chevron { width:12px; font-size:var(--oneai-size-small); opacity:.65; flex:none; text-align:center; }
        .project-identity { display:flex; align-items:center; gap:5px; min-width:0; flex:1; }
        .project-title { font-weight:600; }
        .folder-mark { flex:none; width:14px; height:14px; color:var(--oneai-accent); }
        .branch,.runtime-badge { display:inline-flex; flex:none; align-items:center; gap:3px; }
        .branch { font:var(--oneai-size-caption) var(--oneai-mono-font,Consolas,monospace); color:var(--oneai-purple);
            padding:1.5px 6px; border-radius:999px; background:color-mix(in srgb,var(--oneai-purple) 11%,transparent);
            border:1px solid color-mix(in srgb,var(--oneai-purple) 28%,transparent); max-width:84px; }
        .branch svg,.runtime-badge svg { flex:none; width:10px; height:10px; }
        .branch-dirty-dot { flex:none; width:5px; height:5px; border-radius:50%; background:var(--oneai-amber); }
        .runtime-badge { font:var(--oneai-size-small) var(--oneai-mono-font,Consolas,monospace); padding:1px 4px;
            border-radius:4px; background:color-mix(in srgb,var(--oneai-accent) 13%,transparent); color:var(--oneai-accent); }
        .runtime-badge.windows { background:color-mix(in srgb,currentColor 7%,transparent); color:inherit; opacity:.75; }
        .project-pin { opacity:0; width:22px; height:22px; min-height:22px; padding:0; border-radius:6px;
            display:grid; place-items:center; color:var(--palette-fg-subtle,inherit); flex:none; font-size:var(--oneai-size-caption); }
        .project-pin i { transform:rotate(38deg); transition:transform .15s; }
        .project-pin.pinned { opacity:1; color:var(--oneai-amber); }
        .project-pin.pinned i { transform:rotate(0deg); }
        .project-head:hover .project-pin,.project-head:focus-within .project-pin { opacity:1; }
        .project-pin:hover { color:var(--oneai-amber); background:var(--palette-control-hover,color-mix(in srgb,currentColor 10%,transparent)); }
        .rail-project { position:relative; width:36px; height:36px; min-height:36px; padding:0; border-radius:9px;
            border:1px solid color-mix(in srgb,var(--oneai-line) 55%,transparent);
            background:var(--palette-panel,color-mix(in srgb,currentColor 6%,transparent));
            color:color-mix(in srgb,var(--oneai-accent) 78%,var(--palette-fg-subtle,currentColor));
            display:grid; place-items:center;
            transition:background .14s ease,border-color .14s ease,box-shadow .14s ease,color .14s ease; }
        .rail-project svg { width:16px!important; height:16px!important; display:block; flex:none; }
        .rail-project:hover:not(:disabled) {
            background:var(--palette-hover,color-mix(in srgb,currentColor 8%,transparent));
            border-color:var(--palette-line-strong,var(--oneai-line));
            color:var(--oneai-accent);
        }
        .rail-project.has-active {
            background:color-mix(in srgb,var(--oneai-accent) 20%,var(--oneai-surface));
            border-color:color-mix(in srgb,var(--oneai-accent) 52%,var(--oneai-line));
            box-shadow:0 2px 8px -2px color-mix(in srgb,var(--oneai-accent) 24%,transparent),
                inset 0 1px 0 color-mix(in srgb,var(--oneai-accent) 24%,transparent);
            color:var(--oneai-accent);
        }
        .rail-project.has-active:hover:not(:disabled) {
            background:color-mix(in srgb,var(--oneai-accent) 26%,var(--oneai-surface));
            border-color:color-mix(in srgb,var(--oneai-accent) 62%,var(--oneai-line));
        }
        .rail-dot { position:absolute; right:4px; bottom:4px; width:5.5px; height:5.5px;
            box-shadow:0 0 0 1.5px var(--oneai-surface); }

        /* 卡片主体 + Git 通栏锚点 + 两级统一中性细折线（Git 圆点 -> 模型(CLI) -> 会话） */
        .project-body { position:relative; border-top:1px solid color-mix(in srgb,var(--oneai-line) 65%,transparent); }
        .project-run-layer { position:absolute; inset:0; pointer-events:none; overflow:hidden; z-index:3; mix-blend-mode:lighten; }
        .tree-run-pulse { position:absolute; left:0; top:0; width:14px; height:2.5px; border-radius:999px;
            background:linear-gradient(90deg,transparent 0%,color-mix(in srgb,var(--oneai-accent) 88%,transparent) 52%,#cbe6fb 100%);
            box-shadow:0 0 6px 1px color-mix(in srgb,var(--oneai-accent) 72%,transparent);
            offset-rotate:auto; pointer-events:none; will-change:offset-distance,opacity; }
        @media (prefers-reduced-motion: reduce) { .project-run-layer { display:none; } }
        .project-git-bar { position:relative; display:flex; width:100%; align-items:center; gap:7px; padding:5px 8px 5px 11px;
            min-height:26px; border-radius:0; min-width:0; text-align:start;
            background:color-mix(in srgb,var(--oneai-amber) 6%,transparent);
            border-bottom:1px solid color-mix(in srgb,var(--oneai-line) 65%,transparent); }
        .project-git-bar.sync-only { background:color-mix(in srgb,var(--oneai-accent) 6%,transparent); }
        .project-git-bar:hover { background:color-mix(in srgb,var(--oneai-amber) 11%,transparent); }
        .project-git-bar.sync-only:hover { background:color-mix(in srgb,var(--oneai-accent) 11%,transparent); }
        .project-git-bar.refreshing { opacity:.62; }
        .project-git-bar.has-children::after { content:''; position:absolute; inset-inline-start:13.75px;
            top:calc(50% + 4px); bottom:-1px; width:1.5px; background:var(--oneai-tree-line); pointer-events:none; }
        .git-anchor { width:7px; height:7px; border-radius:50%; flex:none; position:relative; z-index:2;
            background:var(--oneai-amber); box-shadow:0 0 0 2.5px color-mix(in srgb,var(--oneai-amber) 18%,transparent); }
        .project-git-bar.sync-only .git-anchor { background:var(--oneai-accent);
            box-shadow:0 0 0 2.5px color-mix(in srgb,var(--oneai-accent) 18%,transparent); }
        .git-label { font-size:var(--oneai-size-caption); font-weight:600; color:var(--palette-fg-subtle,inherit); white-space:nowrap; }
        .git-metrics { margin-inline-start:auto; display:inline-flex; align-items:center; gap:5px; flex:none;
            font:var(--oneai-size-caption) var(--oneai-mono-font,Consolas,monospace); font-variant-numeric:tabular-nums; }
        .git-add { color:var(--oneai-green); font-weight:600; }
        .git-del { color:var(--oneai-red); font-weight:600; }
        .git-files { padding:0 5px; min-width:18px; height:16px; line-height:15px; text-align:center; border-radius:5px;
            font-size:var(--oneai-size-small); font-weight:600; color:var(--oneai-amber);
            background:color-mix(in srgb,var(--oneai-amber) 16%,transparent);
            border:1px solid color-mix(in srgb,var(--oneai-amber) 34%,transparent); }
        .git-ahead,.git-behind { padding:0 4.5px; height:16px; line-height:15px; border-radius:5px;
            font-size:var(--oneai-size-small); font-weight:600; }
        .git-ahead { color:var(--oneai-accent); background:color-mix(in srgb,var(--oneai-accent) 15%,transparent);
            border:1px solid color-mix(in srgb,var(--oneai-accent) 32%,transparent); }
        .git-behind { color:var(--oneai-amber); background:color-mix(in srgb,var(--oneai-amber) 15%,transparent);
            border:1px solid color-mix(in srgb,var(--oneai-amber) 32%,transparent); }

        .task-list { margin:0; padding:3px 6px 6px 26px; --tree-x:-12.25px; --tree-w:10.5px; }
        .cli-sessions { margin:0 0 0 12px; padding:1px 0 3px 13px; --tree-x:-13px; --tree-w:11px; }
        .branch-node { position:relative; --node-center:13px; margin:0; }
        .branch-node::before,.branch-node::after { content:''; position:absolute; pointer-events:none; inset-inline-start:var(--tree-x); box-sizing:border-box; }
        .branch-node::after { top:0; height:calc(var(--node-center) + 1.5px); width:var(--tree-w); background:transparent;
            border-inline-start:1.5px solid var(--oneai-tree-line); border-bottom:1.5px solid var(--oneai-tree-line);
            border-end-start-radius:6px; }
        .branch-node:not(:last-child)::before { top:calc(var(--node-center) - 4.5px); bottom:-1px; width:1.5px; background:var(--oneai-tree-line); }
        .branch-node:last-child::before { display:none; }
        .task-list > .branch-node:first-child::after { top:-3px; height:calc(var(--node-center) + 4.5px); }
        .cli-sessions > .branch-node:first-child::after { top:-1px; height:calc(var(--node-center) + 2.5px); }

        .cli-node-title { display:flex; width:100%; gap:6.5px; align-items:center; padding:2.5px 6px;
            font-size:var(--oneai-size-meta); min-height:26px; border-radius:7px; min-width:0; }
        .cli-node-title strong { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; min-width:0; }
        .cli-node-title .cli-chevron { margin-inline-start:auto; font-size:var(--oneai-size-small); opacity:.62; flex:none; }
        .leaf { --node-center:14px; padding-bottom:2px; }
        .leaf.is-running-node::after { border-inline-start-color:color-mix(in srgb,var(--oneai-accent) 42%,var(--oneai-tree-line));
            border-bottom-color:color-mix(in srgb,var(--oneai-accent) 42%,var(--oneai-tree-line)); }
        .leaf:last-child { padding-bottom:0; }
        .more-node { --node-center:12px; padding-top:2px; }
        .more-actions { display:inline-flex; align-items:center; gap:5px; }
        .tree-more { display:inline-flex; align-items:center; gap:4px; height:20px; min-height:20px; padding:0 7.5px;
            border-radius:6px; font-size:var(--oneai-size-small); font-weight:500; line-height:1;
            color:var(--palette-fg-subtle,color-mix(in srgb,currentColor 68%,transparent));
            background:color-mix(in srgb,currentColor 4%,transparent);
            border:1px solid color-mix(in srgb,var(--oneai-line) 72%,transparent);
            transition:color .14s ease,background .14s ease,border-color .14s ease; }
        .tree-more i { font-size:9px; opacity:.78; }
        .tree-more:hover { color:var(--oneai-accent);
            background:color-mix(in srgb,var(--oneai-accent) 10%,transparent);
            border-color:color-mix(in srgb,var(--oneai-accent) 36%,transparent); }
        .tree-collapse { background:transparent; border-color:color-mix(in srgb,var(--oneai-line) 55%,transparent); opacity:.86; }
        .tree-collapse:hover { color:var(--palette-fg,inherit); opacity:1;
            background:color-mix(in srgb,currentColor 7%,transparent);
            border-color:var(--oneai-line); }

        .task-row { display:flex; gap:3px; align-items:center; border-radius:7px; padding-inline:1px 4px;
            border:1px solid transparent; position:relative; }
        .task-row:hover { background:var(--palette-hover,color-mix(in srgb,currentColor 6%,transparent)); }
        .task-row.opened .session-title { color:var(--palette-fg,inherit); font-weight:500 }
        .task-row.active { background:var(--oneai-active); border-color:color-mix(in srgb,var(--oneai-accent) 36%,transparent); }
        .task-row.active .session-title { color:var(--oneai-accent); font-weight:600 }
        .task { flex:1; min-width:0; gap:7px; padding:4px 5px; text-align:start }
        .task > .dot { margin-inline:1.5px; }
        .session-title { flex:1; min-width:0; font-size:var(--oneai-size-body) }
        .unread-pip { flex:none; font-size:var(--oneai-size-small); font-weight:600; padding:1px 5.5px; border-radius:999px;
            line-height:1.25; white-space:nowrap; color:var(--oneai-amber); background:color-mix(in srgb,var(--oneai-amber) 14%,transparent);
            border:1px solid color-mix(in srgb,var(--oneai-amber) 32%,transparent); }
        .row-live-badge { display:inline-flex; align-items:center; gap:4px; flex:none; font-size:var(--oneai-size-small); font-weight:600;
            line-height:1.2; white-space:nowrap; padding:0; background:transparent; border:0; border-radius:0; }
        .task-icon { flex:none; object-fit:contain; }
        .recent-message { margin:5px 7px 1px; font-size:var(--oneai-size-caption) }
        .recent-task { width:100% }
        .recent-date { flex:none; font-size:var(--oneai-size-caption); font-variant-numeric:tabular-nums }
        .row-hover-actions { display:none; align-items:center; gap:2px; flex:none; }
        .task-row:hover .recent-date,.task-row:hover .unread-pip,.task-row:hover .row-live-badge { display:none; }
        .task-row:hover .row-hover-actions { display:inline-flex; }
        .tiny-action { width:21px; height:21px; min-height:21px; padding:0; border-radius:5px;
            display:grid; place-items:center; color:var(--palette-fg-subtle,inherit); font-size:var(--oneai-size-caption); }
        .tiny-action:hover { color:var(--oneai-accent); background:var(--palette-control-hover,color-mix(in srgb,currentColor 10%,transparent)); }

        footer { border-top:1px solid var(--oneai-line); background:var(--palette-panel,transparent);
            flex:none; padding:8px 9px; display:flex; align-items:center; gap:7px }
        footer button { display:inline-flex; align-items:center; justify-content:center; gap:6px; height:32px; min-height:32px;
            border:1px solid var(--oneai-line); border-radius:8px; padding:0 8px; }
        .add-project { flex:1; font-size:var(--oneai-size-body); font-weight:600; color:var(--oneai-accent);
            background:var(--oneai-active); border-color:color-mix(in srgb,var(--oneai-accent) 36%,var(--oneai-line)); }
        .add-project:hover { background:color-mix(in srgb,var(--oneai-accent) 23%,var(--oneai-surface)); }
        .folder-settings { flex:none; width:32px; padding:0; background:var(--palette-control,transparent); }
        .folder-error { padding:0 10px 5px; font-size:var(--oneai-size-caption) }
        .rail footer { height:auto; flex-direction:column; gap:6px; padding:8px 6px }
        .rail footer button { width:36px; height:36px; min-height:36px; border-radius:9px; padding:0; }
        .rail .tree { padding:8px 6px; display:flex; flex-direction:column; align-items:center; gap:6px; }
        .rail .project { border:0; background:transparent; border-radius:0; overflow:visible; margin-bottom:0; box-shadow:none; }
        .rail .project:hover:not(.active-project):not(.running-project):not(.confirm-project) { border-color:transparent; background:transparent; }
        .rail .project-head { justify-content:center; padding:0; }
        .rail .project-head:hover,.rail .project-head:focus-within { background:transparent; }
        .resize { position:absolute; inset:0 -3px 0 auto; width:6px; z-index:2; cursor:col-resize; touch-action:none }

        /* 二级弹窗与圆角菜单 */
        dialog { font:inherit; color:inherit; background-color:var(--oneai-opaque-base,light-dark(#f4f7fb,#151d28));
            background-image:linear-gradient(var(--oneai-surface),var(--oneai-surface));
            border:1px solid var(--oneai-line); border-radius:12px; padding:0; width:min(420px,calc(100vw - 24px));
            user-select:text; box-shadow:0 20px 56px #0008; }
        dialog.add-project-dialog, dialog.oneai-modal { max-height:min(740px,calc(100dvh - 48px)); overflow:hidden; }
        dialog.add-project-dialog { width:min(590px,calc(100vw - 28px)); height:min(650px,calc(100dvh - 48px)); }
        dialog.rename-dialog { width:min(460px,calc(100vw - 28px)); }
        dialog.task-dialog { width:min(440px,calc(100vw - 28px)); }
        dialog.add-project-dialog[open], dialog.oneai-modal[open] { display:flex; flex-direction:column; }
        dialog.add-project-dialog > form, dialog.oneai-modal > form { display:flex; flex-direction:column; flex:1; min-height:0; padding:0; gap:0; overflow:hidden; }
        .rename-input-wrap { position:relative; display:flex; align-items:center; }
        .rename-input-wrap input { width:100%; height:36px; padding:0 32px 0 11px; border-radius:9px;
            border:1px solid var(--palette-line-strong,var(--oneai-line));
            background:var(--palette-control,var(--theme-bg,#141b24)); font-size:var(--oneai-size-body);
            transition:border-color .14s,box-shadow .14s; }
        .rename-input-wrap input:focus { outline:none; border-color:var(--oneai-accent);
            box-shadow:0 0 0 2.5px color-mix(in srgb,var(--oneai-accent) 20%,transparent); }
        .rename-clear-btn { position:absolute; right:6px; width:22px; height:22px; min-height:22px; padding:0; border-radius:6px;
            display:grid; place-items:center; color:var(--palette-fg-subtle,inherit); font-size:13px; line-height:1; opacity:.72; }
        .rename-clear-btn:hover { opacity:1; color:inherit; background:var(--palette-hover,color-mix(in srgb,currentColor 10%,transparent)); }
        .rename-count { font:500 11px/1 var(--oneai-mono-font,Consolas,monospace); font-variant-numeric:tabular-nums; opacity:.66; }
        .rename-note { display:flex; align-items:center; gap:7px; padding:8px 10px; border-radius:8px;
            background:var(--palette-panel,color-mix(in srgb,currentColor 4%,transparent));
            border:1px solid color-mix(in srgb,var(--oneai-line) 85%,transparent);
            font-size:var(--oneai-size-caption); opacity:.8; line-height:1.45; }
        .rename-note i { color:var(--oneai-accent); flex:none; }
        .ap-reset-btn { padding:5px 10px; border-radius:8px; border:1px solid var(--oneai-line);
            background:transparent; font-size:var(--oneai-size-caption); color:var(--palette-fg-subtle,inherit); white-space:nowrap; }
        .ap-reset-btn:hover { color:inherit; border-color:var(--palette-line-strong,var(--oneai-line));
            background:var(--palette-hover,color-mix(in srgb,currentColor 8%,transparent)); }
        .ap-header { flex:none; display:flex; align-items:center; justify-content:space-between; gap:12px; padding:12px 18px;
            border-bottom:1px solid var(--oneai-line); background:var(--palette-panel,color-mix(in srgb,currentColor 3%,transparent)); }
        .ap-header-left { display:flex; align-items:center; gap:10px; min-width:0; }
        .ap-header-icon { width:28px; height:28px; border-radius:8px; display:grid; place-items:center; flex:none;
            background:color-mix(in srgb,var(--oneai-accent) 14%,transparent); color:var(--oneai-accent); }
        .ap-header-title { display:grid; gap:2px; min-width:0; }
        .ap-header-title h2 { font-size:calc(var(--oneai-size) * 1.08); margin:0; line-height:1.25; }
        .ap-header-title span { font-size:var(--oneai-size-caption); }
        .ap-body { flex:1; min-height:0; overflow-y:auto; padding:15px 18px; display:flex; flex-direction:column; gap:14px; }
        .ap-section { flex:none; display:flex; flex-direction:column; gap:7px; min-width:0; }
        .ap-discover-section { flex:1 1 auto; min-height:170px; }
        .ap-label-row { display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; }
        .ap-label, form label.ap-label { display:inline-flex; align-items:center; gap:6px; font-size:var(--oneai-size-meta); font-weight:600; }
        .ap-step { width:17px; height:17px; border-radius:50%; display:grid; place-items:center; flex:none;
            font:700 10px/1 var(--oneai-mono-font,Consolas,monospace);
            background:color-mix(in srgb,var(--oneai-accent) 16%,transparent); color:var(--oneai-accent); }
        .ap-subnote { font-size:var(--oneai-size-small); opacity:.7; }
        .ap-env-grid { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:9px; }
        .ap-env-card { display:flex; align-items:center; justify-content:space-between; gap:10px; padding:9px 12px;
            border-radius:10px; border:1px solid var(--oneai-line); text-align:start; min-height:0;
            background:var(--palette-elevated,color-mix(in srgb,currentColor 4%,transparent));
            contain:layout style paint; }
        .ap-env-card:hover { border-color:var(--palette-line-strong,var(--oneai-line));
            background:var(--palette-hover,color-mix(in srgb,currentColor 7%,transparent)); }
        .ap-env-card.active { border-color:var(--oneai-accent);
            background:color-mix(in srgb,var(--oneai-accent) 11%,var(--palette-elevated,transparent));
            box-shadow:0 0 0 2px color-mix(in srgb,var(--oneai-accent) 16%,transparent); }
        .ap-env-main { display:flex; flex-direction:column; gap:2px; min-width:0; }
        .ap-env-title { display:inline-flex; align-items:center; gap:6px; font-size:var(--oneai-size-body); font-weight:600; }
        .ap-env-sub { font-size:var(--oneai-size-small); opacity:.68; }
        .ap-env-pill { flex:none; font:600 10.5px/1.2 var(--oneai-mono-font,Consolas,monospace); padding:2px 7px; border-radius:999px;
            background:color-mix(in srgb,currentColor 8%,transparent); opacity:.82; }
        .ap-env-card.active .ap-env-pill { background:color-mix(in srgb,var(--oneai-accent) 18%,transparent); color:var(--oneai-accent); opacity:1; }
        .ap-path-row { display:flex; align-items:stretch; gap:8px; min-width:0; }
        .ap-path-row input { flex:1; font-family:var(--oneai-mono-font,Consolas,monospace); font-size:var(--oneai-size-meta); }
        .ap-quick-chips { display:flex; align-items:center; flex-wrap:wrap; gap:6px; }
        .ap-chip { min-height:22px; height:22px; padding:0 8px; border-radius:6px; border:1px solid var(--oneai-line);
            background:var(--palette-panel,color-mix(in srgb,currentColor 4%,transparent));
            font:400 11px/1 var(--oneai-mono-font,Consolas,monospace); opacity:.82; display:inline-flex; align-items:center; gap:4px;
            max-width:260px; }
        .ap-chip:hover { opacity:1; border-color:var(--palette-line-strong,var(--oneai-line));
            background:var(--palette-hover,color-mix(in srgb,currentColor 8%,transparent)); }
        .ap-alert { display:flex; align-items:center; justify-content:space-between; gap:10px; padding:8px 11px;
            border-radius:9px; font-size:var(--oneai-size-caption); line-height:1.45; }
        .ap-alert.warn { background:color-mix(in srgb,var(--oneai-amber) 12%,transparent);
            border:1px solid color-mix(in srgb,var(--oneai-amber) 38%,var(--oneai-line)); color:var(--oneai-amber); }
        .ap-alert.info { background:color-mix(in srgb,var(--oneai-accent) 11%,transparent);
            border:1px solid color-mix(in srgb,var(--oneai-accent) 36%,var(--oneai-line)); color:var(--oneai-accent); }
        .ap-alert-btn { flex:none; min-height:25px; height:25px; padding:0 9px; border-radius:6px; font-size:11px; font-weight:600;
            border:1px solid currentColor; background:color-mix(in srgb,currentColor 14%,transparent); color:inherit; white-space:nowrap; }
        .ap-alert-btn:hover { background:color-mix(in srgb,currentColor 24%,transparent); }
        .ap-discover-search { position:relative; display:flex; align-items:center; }
        .ap-discover-search i { position:absolute; left:9px; font-size:11px; opacity:.58; pointer-events:none; }
        .ap-discover-search input { width:100%; height:29px; padding:0 28px 0 27px; border-radius:8px;
            border:1px solid var(--oneai-line); background:var(--palette-control,var(--theme-bg,#141b24));
            font-size:var(--oneai-size-caption); }
        .ap-discover-search input:focus { outline:none; border-color:var(--oneai-accent); }
        .ap-discover-search input:disabled { opacity:.55; cursor:default; }
        .ap-discover-clear { position:absolute; right:5px; width:20px; height:20px; min-height:20px; padding:0; border-radius:5px;
            display:grid; place-items:center; font-size:13px; line-height:1; opacity:.68; }
        .ap-discover-clear:hover { opacity:1; }
        .ap-discover-time { font:400 10.5px/1 var(--oneai-mono-font,Consolas,monospace); opacity:.62; white-space:nowrap; }
        .ap-discover-list { flex:1 1 auto; min-height:0; border:1px solid var(--oneai-line); border-radius:10px;
            background:var(--palette-panel,color-mix(in srgb,currentColor 3%,transparent));
            overflow-y:auto; display:block; }
        .ap-discover-empty { margin:0; padding:28px 14px; font-size:var(--oneai-size-caption); text-align:center; }
        .ap-discover-item { width:100%; box-sizing:border-box; display:flex; align-items:center; justify-content:space-between; gap:10px; padding:9px 12px;
            border:0; border-top:1px solid color-mix(in srgb,var(--oneai-line) 75%,transparent); border-radius:0; min-height:48px;
            text-align:start; background:transparent; contain:layout style paint; }
        .ap-discover-item:first-child { border-top:0; }
        .ap-discover-item:hover { background:var(--palette-hover,color-mix(in srgb,currentColor 7%,transparent)); }
        .ap-discover-item.selected { background:color-mix(in srgb,var(--oneai-accent) 13%,transparent); }
        .ap-discover-left { display:flex; flex-direction:column; gap:2px; min-width:0; flex:1; }
        .ap-discover-name { display:inline-flex; align-items:center; gap:6px; font-size:var(--oneai-size-meta); font-weight:600; min-width:0; }
        .ap-discover-path { font:400 11px/1.3 var(--oneai-mono-font,Consolas,monospace); opacity:.68; }
        .ap-discover-meta { display:inline-flex; align-items:center; gap:6px; flex:none; font-size:11px; opacity:.78; }
        .ap-discover-icons { display:inline-flex; align-items:center; gap:3px; }
        .ap-tag { display:inline-flex; align-items:center; gap:4px; padding:1px 6px; border-radius:999px; font-size:10.5px; font-weight:600;
            background:color-mix(in srgb,currentColor 8%,transparent); opacity:.86; white-space:nowrap; }
        .ap-tag.warn { color:var(--oneai-amber); background:color-mix(in srgb,var(--oneai-amber) 14%,transparent); opacity:1; }
        .ap-tag.accent { color:var(--oneai-accent); background:color-mix(in srgb,var(--oneai-accent) 14%,transparent); opacity:1; }
        .ap-preflight { flex:none; padding:10px 12px; border-radius:10px; border:1px solid var(--oneai-line);
            background:var(--palette-elevated,color-mix(in srgb,currentColor 4%,transparent)); display:flex; flex-direction:column; gap:8px; }
        .ap-preflight.ok { border-color:color-mix(in srgb,var(--oneai-green) 36%,var(--oneai-line)); }
        .ap-preflight.dup { border-color:color-mix(in srgb,var(--oneai-amber) 40%,var(--oneai-line)); }
        .ap-preflight.err { border-color:color-mix(in srgb,var(--oneai-red) 42%,var(--oneai-line)); }
        .ap-preflight-top { display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; }
        .ap-preflight-badges { display:inline-flex; align-items:center; gap:7px; flex-wrap:wrap; font-size:var(--oneai-size-caption); }
        .ap-alias-row { display:flex; align-items:center; justify-content:space-between; gap:8px; padding-top:7px;
            border-top:1px solid color-mix(in srgb,var(--oneai-line) 70%,transparent); font-size:var(--oneai-size-caption); }
        .ap-alias-input { height:26px; width:200px; padding:0 8px!important; border-radius:6px!important; font-size:var(--oneai-size-caption)!important; }
        .ap-footer { flex:none; display:flex; align-items:center; justify-content:space-between; gap:10px; padding:11px 18px;
            border-top:1px solid var(--oneai-line); background:var(--palette-panel,color-mix(in srgb,currentColor 3%,transparent)); }
        .ap-footer-actions { display:flex; align-items:center; gap:8px; flex:none; }
        .ap-footer-actions button { padding:5px 13px; border-radius:8px; border:1px solid var(--oneai-line);
            background:var(--palette-control,transparent); }
        .ap-footer-actions button:disabled { opacity:.5; cursor:not-allowed; }
        dialog::backdrop { background:#080e1899; }
        .task-menu { box-sizing:border-box; position:fixed; inset:auto; margin:0; padding:5px; min-width:min(224px,calc(100vw - 16px));
            max-height:calc(100dvh - 16px); overflow:auto; color:inherit;
            background-color:var(--oneai-opaque-base,light-dark(#f4f7fb,#151d28));
            background-image:linear-gradient(var(--oneai-surface),var(--oneai-surface));
            border:1px solid var(--palette-line-strong,var(--oneai-line)); border-radius:11px; box-shadow:0 14px 36px #0007; }
        .task-menu button { display:flex; align-items:center; width:100%; gap:9px; text-align:start; padding:6px 9px; border-radius:7px; }
        .task-menu button i { width:16px; text-align:center; flex:none; }
        .task-menu .launch-row { display:flex; align-items:center; }
        .task-menu .account-launch { width:auto; flex:none; color:var(--oneai-accent); }
        .task-menu .menu-divider { margin-top:4px; border-top:1px solid var(--oneai-line); border-radius:0; padding-top:8px; }
        .task-menu p { margin:3px 8px; }
        form { display:grid; gap:12px; padding:18px }
        form h2 { font-size:calc(var(--oneai-size) * 1.12); margin:0 }
        form label,.field-label { display:grid; gap:5px; font-size:var(--oneai-size-meta); font-weight:600 }
        form [hidden] { display:none }
        form input { font:inherit; font-weight:400; background:var(--palette-control,var(--theme-bg,#141b24)); color:inherit; min-width:0;
            border:1px solid var(--oneai-line); border-radius:8px; padding:7px 10px }
        .modal-head { display:flex; align-items:flex-start; justify-content:space-between; gap:12px; }
        .modal-title-group { display:grid; gap:3px; min-width:0; }
        .modal-title-group span { font-size:var(--oneai-size-caption); }
        .dialog-close { width:28px; height:28px; min-height:28px; padding:0; border-radius:7px; font-size:18px; line-height:1;
            display:grid; place-items:center; color:var(--palette-fg-subtle,inherit); flex:none; }
        .field-group { display:grid; gap:6px; min-width:0; }
        .browse-btn { flex:none; display:inline-flex; align-items:center; gap:6px; padding:0 12px; min-height:34px; border-radius:8px;
            border:1px solid var(--oneai-line); background:var(--palette-control,color-mix(in srgb,currentColor 6%,transparent));
            font-size:var(--oneai-size-meta); font-weight:500; white-space:nowrap; }
        .browse-btn:disabled { opacity:.55; cursor:not-allowed; }
        .dir-hint { margin:0; font-size:var(--oneai-size-caption); opacity:.75; line-height:1.45; }
        .cselect-trigger { box-sizing:border-box; width:100%; height:34px; padding:0 10px; border-radius:8px; border:1px solid var(--oneai-line);
            background:var(--palette-control,var(--theme-bg,#141b24)); display:flex; align-items:center; justify-content:space-between;
            gap:8px; font-weight:400; }
        .cselect-popover { position:fixed; z-index:99; min-width:200px; padding:5px; border-radius:11px;
            background-color:var(--oneai-opaque-base,light-dark(#f4f7fb,#151d28));
            background-image:linear-gradient(var(--oneai-surface),var(--oneai-surface));
            border:1px solid var(--palette-line-strong,var(--oneai-line));
            box-shadow:0 14px 36px #0007; display:flex; flex-direction:column; gap:2px; }
        .cselect-option { width:100%; padding:7px 9px; border-radius:7px; display:flex; align-items:center; justify-content:space-between; }
        .cselect-option.selected { background:var(--oneai-active); font-weight:600; }
        .action-row { display:flex; justify-content:flex-end; align-items:center; gap:8px; padding-top:4px }
        .action-row .action-spacer { flex:1; }
        .action-row button { padding:5px 12px; border-radius:8px; border:1px solid var(--oneai-line);
            background:var(--palette-control,transparent); }
        .action-row button:disabled { opacity:.55; cursor:not-allowed; }
        .primary { color:var(--oneai-accent); background:var(--oneai-active)!important;
            border-color:color-mix(in srgb,var(--oneai-accent) 45%,var(--oneai-line))!important; font-weight:600; }
        .error { margin:0; overflow-wrap:anywhere }
    `],
    template: `
        <section class="panel" [class.rail]="small" [class.standalone]="standalone" [style.width.px]="small ? 52 : width">
            <header>
                <div class="fused-header">
                    <button *ngIf="!standalone" type="button" class="sidebar-toggle" [attr.aria-expanded]="!small" [title]="small ? i18n.text('展开侧栏', 'Expand sidebar') : i18n.text('折叠侧栏', 'Collapse sidebar')" [attr.aria-label]="small ? i18n.text('展开侧栏', 'Expand sidebar') : i18n.text('折叠侧栏', 'Collapse sidebar')" (click)="workspace.collapsed = !small">
                        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2.5"/><line x1="9" y1="4" x2="9" y2="20"/></svg>
                    </button>
                    <div *ngIf="!small" class="fused-context">
                        <ng-container *ngIf="activeHeaderProject as proj; else nativeHeaderLabel">
                            <span class="fused-project ellipsis" [title]="proj.name + ' · ' + environment(proj) + ' · ' + proj.directory">{{ proj.name }}</span>
                            <span class="fused-branch" *ngIf="workspace.branches.get(proj.id) as branch" [title]="branchTitle(proj, branch)">
                                <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M4 4v8M12 5c0 3-1 4.5-4 4.5H4"/><circle cx="4" cy="2.5" r="1.5"/><circle cx="4" cy="13.5" r="1.5"/><circle cx="12" cy="3.5" r="1.5"/></svg><span class="ellipsis">{{ branch }}</span><span *ngIf="hasProjectGitActivity(proj)" class="fused-dirty" aria-hidden="true">*</span>
                            </span>
                        </ng-container>
                        <ng-template #nativeHeaderLabel>
                            <span *ngIf="activeNativeContext as native" class="fused-native ellipsis" [title]="native.tooltip">{{ native.headerLabel }}</span>
                        </ng-template>
                    </div>
                </div>
            </header>
            <div *ngIf="!small && workspace.projects.length" class="tree-search-wrap">
                <div class="tree-search-box">
                    <i class="fas fa-search" aria-hidden="true"></i>
                    <input type="search" [placeholder]="i18n.text('筛选项目、CLI 或会话…', 'Filter projects, CLIs or sessions…')" [attr.aria-label]="i18n.text('筛选项目、CLI 或会话', 'Filter projects, CLIs or sessions')"
                        [value]="treeQuery" (input)="treeQuery = $any($event.target).value">
                </div>
            </div>
            <div #treeWrap class="tree-wrap">
            <div #treeEl class="tree">
                <p *ngIf="!small && !workspace.projects.length" class="message quiet">{{ i18n.text('添加项目后，可从目录启动 AI CLI。', 'Add a project folder to launch AI CLIs from its directory.') }}</p>
                <section class="project" [class.active-project]="!small && isActiveProject(project)" [class.running-project]="!small && isRunningProject(project)" [class.confirm-project]="!small && isConfirmProject(project)" [class.folded]="isProjectFolded(project, projectIndex)" *ngFor="let project of filteredProjects; let projectIndex = index; trackBy: byId" [attr.data-project-id]="project.id">
                    <div class="project-head" (contextmenu)="openActions($event, project)">
                        <button type="button" *ngIf="!small" class="project-name" (click)="toggle(project, projectIndex)" (keydown.shift.f10)="openActions($event, project)"
                            aria-haspopup="true" [attr.aria-expanded]="!isProjectFolded(project, projectIndex)" [title]="project.name + ' · ' + environment(project) + ' · ' + project.directory">
                            <i class="fas project-chevron" [class.fa-angle-right]="isProjectFolded(project, projectIndex)" [class.fa-angle-down]="!isProjectFolded(project, projectIndex)" aria-hidden="true"></i>
                            <svg *ngIf="isProjectFolded(project, projectIndex); else openFolderIcon" class="folder-mark" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round" aria-hidden="true"><path d="M2 4.2A1.2 1.2 0 0 1 3.2 3h3l1.6 1.7h5A1.2 1.2 0 0 1 14 5.9v5.9a1.2 1.2 0 0 1-1.2 1.2H3.2A1.2 1.2 0 0 1 2 11.8V4.2Z"/></svg>
                            <ng-template #openFolderIcon><svg class="folder-mark" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round" aria-hidden="true"><path d="M2 12.7V4a1 1 0 0 1 1-1h3l1.6 1.8H13a1 1 0 0 1 1 1v1M2 13h10.5a.8.8 0 0 0 .76-.55L15 8.1a.6.6 0 0 0-.56-.8H5.2a1 1 0 0 0-.9.58L2 13Z"/></svg></ng-template>
                            <span class="project-identity">
                                <span class="project-title ellipsis">{{ project.name }}</span>
                                <span class="runtime-badge" [class.windows]="!project.distro" [title]="project.distro ? 'WSL · ' + project.distro : 'PowerShell 7'" [attr.aria-label]="project.distro ? 'WSL · ' + project.distro : 'Windows'">
                                    <span *ngIf="project.distro; else windowsBadge">{{ wslBadgeLabel(project) }}</span>
                                    <ng-template #windowsBadge><svg width="10" height="10" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true"><path d="M1 1h4.5v4.5H1zM6.5 1H11v4.5H6.5zM1 6.5h4.5V11H1zM6.5 6.5H11V11H6.5z"/></svg></ng-template>
                                </span>
                            </span>
                            <span class="branch" *ngIf="workspace.branches.get(project.id) as branch" [title]="branchTitle(project, branch)">
                                <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M4 4v8M12 5c0 3-1 4.5-4 4.5H4"/><circle cx="4" cy="2.5" r="1.5"/><circle cx="4" cy="13.5" r="1.5"/><circle cx="12" cy="3.5" r="1.5"/></svg><span class="ellipsis">{{ branch }}</span><span *ngIf="hasProjectGitActivity(project)" class="branch-dirty-dot" aria-hidden="true"></span>
                            </span>
                        </button>
                        <button type="button" *ngIf="!small" class="project-pin" [class.pinned]="workspace.isPinned(project)"
                            [title]="(workspace.isPinned(project) ? i18n.text('取消置顶 ', 'Unpin ') : i18n.text('置顶 ', 'Pin ')) + project.name"
                            [attr.aria-label]="(workspace.isPinned(project) ? i18n.text('取消置顶 ', 'Unpin ') : i18n.text('置顶 ', 'Pin ')) + project.name"
                            [attr.aria-pressed]="workspace.isPinned(project)"
                            (click)="togglePin($event, project)">
                            <i class="fas fa-thumbtack" aria-hidden="true"></i>
                        </button>
                        <button type="button" *ngIf="small" class="rail-project" [class.has-active]="isActiveProject(project)"
                            [title]="project.name + ' · ' + environment(project)"
                            [attr.aria-label]="project.name + i18n.text(' 项目操作', ' project actions')"
                            [attr.aria-current]="isActiveProject(project) ? 'true' : null"
                            aria-haspopup="true" (click)="openActions($event, project)">
                            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>
                            <span *ngIf="railStatus(project) as st" class="dot rail-dot" [ngClass]="st" aria-hidden="true"></span>
                        </button>
                    </div>
                    <div class="project-body" *ngIf="!small && !isProjectFolded(project, projectIndex)">
                        <div class="project-run-layer" aria-hidden="true"></div>
                        <button *ngIf="hasProjectGitActivity(project) && gitStatusFor(project) as git" type="button" class="project-git-bar"
                            [class.sync-only]="!git.changed && git.ahead > 0"
                            [class.refreshing]="isRefreshingGit(project)"
                            [class.has-children]="groupsFor(project, projectIndex).length > 0"
                            [title]="i18n.text('点击刷新 Git 状态', 'Click to refresh Git status')"
                            (click)="refreshGit($event, project)">
                            <span class="git-anchor" aria-hidden="true"></span>
                            <span class="git-label">{{ gitRowLabel(git) }}</span>
                            <span class="git-metrics">
                                <span *ngIf="git.changed && git.added" class="git-add">+{{ git.added }}</span>
                                <span *ngIf="git.changed && git.deleted" class="git-del">-{{ git.deleted }}</span>
                                <span *ngIf="git.changed" class="git-files">{{ git.changed }}</span>
                                <span *ngIf="git.ahead" class="git-ahead">↑{{ git.ahead }}</span>
                                <span *ngIf="git.behind" class="git-behind">↓{{ git.behind }}</span>
                            </span>
                        </button>
                        <div *ngIf="groupsFor(project, projectIndex).length" class="task-list">
                        <div *ngFor="let group of groupsFor(project, projectIndex); let groupIndex = index; trackBy: byId" class="cli-node branch-node"
                            [class.has-running-cli]="group.status === 'working' || group.status === 'running'">
                            <button type="button" class="cli-node-title" [attr.aria-expanded]="!isGroupFolded(group.id, groupIndex, projectIndex)" (click)="toggleGroup(group.id, groupIndex, projectIndex)"
                                (contextmenu)="openActions($event, project, undefined, group)" (keydown.shift.f10)="openActions($event, project, undefined, group)"
                                aria-haspopup="true" [title]="group.label ? group.name + ' · ' + group.label : group.name">
                                <img class="task-icon" width="15" height="15" [src]="group.icon" [alt]="group.name">
                                <strong>{{ group.name }}</strong>
                                <small *ngIf="group.label" class="status-badge" [ngClass]="group.status">
                                    <span class="dot" [ngClass]="group.status" aria-hidden="true"></span>{{ group.label }}
                                </small>
                                <i class="fas cli-chevron" [class.fa-angle-right]="isGroupFolded(group.id, groupIndex, projectIndex)" [class.fa-angle-down]="!isGroupFolded(group.id, groupIndex, projectIndex)" aria-hidden="true"></i>
                            </button>
                            <div *ngIf="!isGroupFolded(group.id, groupIndex, projectIndex)" class="cli-sessions">
                                <div *ngFor="let row of group.rows; trackBy: byId" class="branch-node leaf" [class.is-running-node]="isRunningRow(row.task)">
                                    <div class="task-row" [class.active]="row.task && workspace.selected === row.task"
                                        [class.opened]="row.task?.status === 'running' || row.task?.status === 'starting'"
                                        (contextmenu)="openActions($event, project, row.task || row.entry)" (keydown.shift.f10)="openActions($event, project, row.task || row.entry)">
                                        <button type="button" class="task" [class.recent-task]="row.entry" aria-haspopup="true"
                                            [disabled]="!!row.entry && restoringHistory" [attr.aria-current]="row.task && workspace.selected === row.task ? 'true' : null"
                                            (click)="$event.detail === 0 && openSessionRow(project, row.task || row.entry)" (dblclick)="openSessionRow(project, row.task || row.entry)"
                                            [title]="row.task ? sessionTitle(row.task) : row.title">
                                            <span *ngIf="isRunningRow(row.task); else staticRowDot" class="state-spinner" [ngClass]="statusDisplay(row.task!)" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></span>
                                            <ng-template #staticRowDot><span class="dot" [ngClass]="row.task ? statusDisplay(row.task) : 'stopped'" aria-hidden="true"></span></ng-template>
                                            <span class="session-title ellipsis">{{ row.title }}</span>
                                            <span *ngIf="row.task && isLiveRow(row.task)" class="row-live-badge" [ngClass]="statusDisplay(row.task)">
                                                {{ taskStatusLabel(row.task) }}
                                            </span>
                                            <span *ngIf="row.task?.unread && !isLiveRow(row.task)" class="unread-pip">{{ i18n.text('新输出', 'New') }}</span>
                                            <time *ngIf="!row.task?.unread && !isLiveRow(row.task) && row.time" class="recent-date quiet" [attr.datetime]="row.time | date:'yyyy-MM-ddTHH:mm:ssZZ'"
                                                [title]="row.time | date:'yyyy-MM-dd HH:mm'">{{ row.time | date:row.dateFormat }}</time>
                                        </button>
                                        <span class="row-hover-actions" *ngIf="group.executable">
                                            <button type="button" class="tiny-action" [title]="i18n.text('查看该会话用量统计', 'View session usage')" [attr.aria-label]="i18n.text('查看用量统计', 'View usage')"
                                                (click)="openQuickPanel($event, 'usage', row.task || row.entry)">
                                                <i class="fas fa-chart-bar" aria-hidden="true"></i>
                                            </button>
                                            <button type="button" class="tiny-action" [title]="i18n.text('查看历史提示词', 'View prompt history')" [attr.aria-label]="i18n.text('查看历史提示词', 'View prompt history')"
                                                (click)="openQuickPanel($event, 'history', row.task || row.entry)">
                                                <i class="fas fa-history" aria-hidden="true"></i>
                                            </button>
                                        </span>
                                    </div>
                                </div>
                                <div *ngIf="group.more || group.canCollapse" class="branch-node more-node">
                                    <div class="more-actions">
                                        <button *ngIf="group.more" type="button" class="tree-more" [attr.aria-label]="i18n.text('展开更多 ' + group.name + ' 会话', 'Show more ' + group.name + ' sessions')" (click)="showMore(project, group.id, group.limit)"><i class="fas fa-angle-down" aria-hidden="true"></i><span>{{ i18n.text('展开更多', 'More') }}</span></button>
                                        <button *ngIf="group.canCollapse" type="button" class="tree-more tree-collapse" [attr.aria-label]="i18n.text('收起 ' + group.name + ' 会话', 'Collapse ' + group.name + ' sessions')" (click)="collapseMore(group.id)"><i class="fas fa-angle-up" aria-hidden="true"></i><span>{{ i18n.text('收起', 'Less') }}</span></button>
                                    </div>
                                </div>
                            </div>
                        </div>
                        </div>
                        <p *ngIf="!workspace.tasksFor(project).length && !workspace.recentFor(project)?.length" class="recent-message quiet">{{ workspace.recentFor(project) ? i18n.text('暂无会话，右键项目启动 AI CLI', 'No sessions yet. Right-click project to start an AI CLI') : i18n.text('正在读取会话…', 'Loading sessions…') }}</p>
                        <p *ngIf="historyErrorProject === project.id" role="alert" class="recent-message error">{{ i18n.text('无法恢复会话，请检查原目录和运行环境。', 'Unable to restore session. Check directory and runtime environment.') }}</p>
                    </div>
                </section>
            </div>
            <div #treeScrollbar class="tree-scrollbar" aria-hidden="true">
                <div #treeScrollThumb class="tree-scrollbar-thumb"></div>
            </div>
            </div>
            <p *ngIf="folderError && !small" class="folder-error error" role="alert">{{ folderError }}</p>
            <footer>
                <button #addButton type="button" class="add-project" [title]="i18n.text('添加项目', 'Add project')" [attr.aria-label]="i18n.text('添加项目', 'Add project')" aria-haspopup="dialog" [disabled]="busy" (click)="openAddProjectDialog()"><i class="fas fa-folder-plus" aria-hidden="true"></i><span *ngIf="!small">{{ i18n.text('添加项目', 'Add Project') }}</span></button>
                <button type="button" class="folder-settings" [title]="i18n.text('工作台设置', 'Workbench Settings')" [attr.aria-label]="i18n.text('设置', 'Settings')" (click)="navigation.open('settings')"><i class="fas fa-cog" aria-hidden="true"></i></button>
            </footer>
            <div *ngIf="!standalone && !small" class="resize" role="separator" [attr.aria-label]="i18n.text('调整侧栏宽度', 'Resize sidebar')" aria-orientation="vertical" tabindex="0"
                (pointerdown)="beginResize($event)" (pointermove)="resize($event)" (keydown.arrowleft)="resizeBy(-12, $event)" (keydown.arrowright)="resizeBy(12, $event)"></div>
        </section>
        <dialog #projectDialog class="add-project-dialog" [attr.aria-label]="i18n.text('添加项目', 'Add Project')" (click)="dismissProjectDialog($event)" (close)="onProjectDialogClose()">
            <form (submit)="saveProject($event)">
                <div class="ap-header">
                    <div class="ap-header-left">
                        <span class="ap-header-icon" aria-hidden="true"><i class="fas fa-folder-plus"></i></span>
                        <div class="ap-header-title">
                            <h2>{{ i18n.text('添加项目', 'Add Project') }}</h2>
                            <span class="quiet ellipsis">{{ i18n.text('选择运行环境与项目目录，自动导入该目录下已有 AI 会话', 'Choose runtime environment and folder to auto-import AI CLI sessions') }}</span>
                        </div>
                    </div>
                    <button type="button" class="dialog-close" [attr.aria-label]="i18n.text('关闭', 'Close')" (click)="projectDialog.close()">×</button>
                </div>

                <div class="ap-body">
                    <div class="ap-section">
                        <div class="ap-label-row">
                            <span class="ap-label"><span class="ap-step">1</span>{{ i18n.text('选择运行环境', 'Runtime Environment') }}</span>
                            <span class="ap-subnote">{{ i18n.text('切换环境自动隔离路径草稿，避免跨盘误解析', 'Draft paths stay isolated per environment') }}</span>
                        </div>
                        <div class="ap-env-grid" role="radiogroup" [attr.aria-label]="i18n.text('运行环境', 'Runtime Environment')">
                            <button type="button" class="ap-env-card" role="radio" [attr.aria-checked]="!projectDistro" [class.active]="!projectDistro" (click)="selectProjectEnv(undefined)">
                                <div class="ap-env-main">
                                    <span class="ap-env-title"><i class="fab fa-windows" aria-hidden="true"></i>PowerShell 7</span>
                                    <span class="ap-env-sub ellipsis">{{ i18n.text('Windows 本机目录 · 原生选择器', 'Native Windows directories') }}</span>
                                </div>
                                <span *ngIf="envCliCountLabel(undefined) as badge" class="ap-env-pill">{{ badge }}</span>
                            </button>
                            <button *ngFor="let distro of projectDistros; trackBy: byValue" type="button" class="ap-env-card" role="radio"
                                [attr.aria-checked]="projectDistro === distro" [class.active]="projectDistro === distro" (click)="selectProjectEnv(distro)">
                                <div class="ap-env-main">
                                    <span class="ap-env-title"><i class="fas fa-terminal" aria-hidden="true"></i>WSL · {{ distro }}</span>
                                    <span class="ap-env-sub ellipsis">{{ i18n.text('Linux 原生路径 · 自动识别 \\\\wsl.localhost', 'Native Linux path · \\\\wsl.localhost supported') }}</span>
                                </div>
                                <span *ngIf="envCliCountLabel(distro) as badge" class="ap-env-pill">{{ badge }}</span>
                            </button>
                        </div>
                    </div>

                    <div class="ap-section">
                        <div class="ap-label-row">
                            <label class="ap-label" for="oneai-project-dir"><span class="ap-step">2</span>{{ i18n.text('选择或输入项目目录', 'Project Directory') }}</label>
                            <span class="ap-subnote">{{ projectPathHint }}</span>
                        </div>
                        <div class="ap-path-row">
                            <input #projectDirectory id="oneai-project-dir" type="text" [value]="projectPath"
                                (input)="onProjectPathInput($any($event.target).value)" [placeholder]="projectPathPlaceholder">
                            <button type="button" class="browse-btn" [disabled]="busy || pickingDirectory" (click)="browseProjectDirectory()">
                                <i class="fas fa-folder-open" aria-hidden="true"></i>{{ pickingDirectory ? i18n.text('选择中…', 'Picking…') : (projectDistro ? i18n.text('浏览 WSL 目录…', 'Browse WSL…') : i18n.text('浏览文件夹…', 'Browse…')) }}
                            </button>
                        </div>
                        <div *ngIf="projectQuickPaths.length" class="ap-quick-chips">
                            <span class="ap-subnote">{{ i18n.text('快捷路径：', 'Quick paths:') }}</span>
                            <button *ngFor="let qpath of projectQuickPaths; trackBy: byValue" type="button" class="ap-chip" [title]="qpath" (click)="pickQuickPath(qpath)">
                                <span class="ellipsis">{{ qpath }}</span>
                            </button>
                        </div>
                        <div *ngIf="preflight?.warningMessage" class="ap-alert" [class.warn]="preflight?.warningKind === 'cross-drive'" [class.info]="preflight?.warningKind !== 'cross-drive'">
                            <span>{{ preflight?.warningMessage }}</span>
                            <button *ngIf="preflight?.suggestedLabel" type="button" class="ap-alert-btn" (click)="applySuggestedEnv()">
                                {{ i18n.text('切到 ' + preflight!.suggestedLabel!, 'Switch to ' + preflight!.suggestedLabel!) }}
                            </button>
                        </div>
                    </div>

                    <div class="ap-section ap-discover-section">
                        <div class="ap-label-row">
                            <span class="ap-label">
                                <span class="ap-step">3</span>{{ i18n.text('从当前环境已有 AI 会话快速发现', 'Discover from Existing AI Sessions') }}
                                <span *ngIf="discoveredProjects.length" class="ap-tag">{{ discoverCountLabel }}</span>
                            </span>
                            <span class="ap-subnote">{{ discoveringProjects ? i18n.text('正在扫描本地 CLI 索引…', 'Scanning local CLI history…') : i18n.text('按最近活跃排序 · 点击填入预检', 'Sorted by most recent · Click to fill') }}</span>
                        </div>
                        <div class="ap-discover-search">
                            <i class="fas fa-search" aria-hidden="true"></i>
                            <input type="text" [value]="discoverQuery" [disabled]="!discoveredProjects.length" (input)="discoverQuery = $any($event.target).value"
                                [placeholder]="i18n.text('搜索项目名、路径或 CLI（如 agy / codex）…', 'Filter by name, path or CLI…')"
                                [attr.aria-label]="i18n.text('搜索自动发现的项目', 'Search discovered projects')">
                            <button *ngIf="discoverQuery" type="button" class="ap-discover-clear" [attr.aria-label]="i18n.text('清空搜索', 'Clear search')" (click)="discoverQuery = ''">×</button>
                        </div>
                        <div class="ap-discover-list">
                            <p *ngIf="discoveringProjects && !discoveredProjects.length" class="ap-discover-empty quiet">{{ i18n.text('正在读取当前环境的 AI CLI 会话目录…', 'Scanning AI CLI session directories…') }}</p>
                            <p *ngIf="!discoveringProjects && !discoveredProjects.length" class="ap-discover-empty quiet">{{ i18n.text('当前环境暂未发现历史会话目录，可直接输入或浏览目录添加。', 'No existing AI CLI session folders found in this environment.') }}</p>
                            <p *ngIf="!discoveringProjects && discoveredProjects.length && !filteredDiscoveredProjects.length" class="ap-discover-empty quiet">{{ i18n.text('没有匹配「' + discoverQuery.trim() + '」的项目目录。', 'No discovered projects match "' + discoverQuery.trim() + '".') }}</p>
                            <button *ngFor="let item of filteredDiscoveredProjects; trackBy: byDiscoveredDir" type="button" class="ap-discover-item"
                                [class.selected]="isDiscoveredSelected(item)" (click)="pickDiscoveredProject(item)">
                                <div class="ap-discover-left">
                                    <span class="ap-discover-name">
                                        <span class="ellipsis">{{ item.name }}</span>
                                        <span *ngIf="item.existingProjectId" class="ap-tag warn">{{ i18n.text('已添加', 'Added') }}</span>
                                        <span *ngIf="!item.existingProjectId && item.removedProjectId" class="ap-tag accent">{{ i18n.text('曾移除', 'Removed') }}</span>
                                    </span>
                                    <span class="ap-discover-path ellipsis">{{ item.directory }}</span>
                                </div>
                                <div class="ap-discover-meta">
                                    <span class="ap-discover-icons">
                                        <img *ngFor="let cli of item.clis; trackBy: byExec" width="13" height="13" [src]="cli.icon" [alt]="cli.name" [title]="cli.name + ' · ' + cli.count">
                                    </span>
                                    <span>{{ item.existingProjectId ? i18n.text('点击定位', 'Locate') : (item.removedProjectId ? i18n.text('点击恢复', 'Restore') : i18n.text(item.totalSessions + ' 条会话', item.totalSessions + ' sessions')) }}</span>
                                    <span *ngIf="formatDiscoverTime(item.updatedAt) as recentAt" class="ap-discover-time">{{ recentAt }}</span>
                                </div>
                            </button>
                        </div>
                    </div>

                    <div class="ap-preflight"
                        [class.ok]="!preflightLoading && (preflight?.status === 'valid' || preflight?.status === 'removed')"
                        [class.dup]="!preflightLoading && preflight?.status === 'duplicate'"
                        [class.err]="!preflightLoading && preflight?.status === 'invalid'">
                        <div class="ap-preflight-top">
                            <div class="ap-preflight-badges">
                                <span *ngIf="preflightLoading" class="status-badge starting"><span class="dot starting" aria-hidden="true"></span>{{ i18n.text('正在校验目录…', 'Validating directory…') }}</span>
                                <ng-container *ngIf="!preflightLoading">
                                    <span *ngIf="!preflight || preflight.status === 'empty'" class="status-badge stopped"><span class="dot stopped" aria-hidden="true"></span>{{ i18n.text('请输入或选择项目目录', 'Enter or select a project folder') }}</span>
                                    <span *ngIf="preflight?.status === 'duplicate'" class="status-badge waiting"><span class="dot waiting" aria-hidden="true"></span>{{ i18n.text('该项目已在工作台中', 'Project already in workbench') }}</span>
                                    <span *ngIf="preflight?.status === 'removed'" class="status-badge ready"><span class="dot ready" aria-hidden="true"></span>{{ i18n.text('曾从工作台移除，可直接恢复', 'Previously removed · ready to restore') }}</span>
                                    <span *ngIf="preflight?.status === 'valid'" class="status-badge ready"><span class="dot ready" aria-hidden="true"></span>{{ i18n.text('目录有效', 'Directory valid') }}</span>
                                    <span *ngIf="preflight?.status === 'invalid'" class="status-badge failed"><span class="dot failed" aria-hidden="true"></span>{{ preflight?.message || i18n.text('目录不可用', 'Invalid directory') }}</span>
                                    <span *ngIf="preflight && (preflight.status === 'valid' || preflight.status === 'removed' || preflight.status === 'duplicate')" class="ap-tag">{{ projectDistro ? 'WSL · ' + projectDistro : 'PowerShell 7' }}</span>
                                    <span *ngIf="preflight?.branch" class="ap-tag">{{ preflight!.branch }}</span>
                                </ng-container>
                            </div>
                            <span *ngIf="!preflightLoading && (preflight?.status === 'valid' || preflight?.status === 'removed')" class="ap-subnote">
                                {{ preflight?.discovered ? i18n.text('将自动导入 ' + preflight!.discovered!.totalSessions + ' 条历史会话（' + preflight!.discovered!.summary + '）', 'Will import ' + preflight!.discovered!.totalSessions + ' sessions (' + preflight!.discovered!.summary + ')') : i18n.text('空项目，添加后可立即启动 AI CLI', 'Empty project · launch any AI CLI right away') }}
                            </span>
                        </div>
                        <div *ngIf="!preflightLoading && (preflight?.status === 'valid' || preflight?.status === 'removed')" class="ap-alias-row">
                            <span class="quiet">{{ i18n.text('工作台显示名（可选，默认目录名 ', 'Display name (optional, default ') }}<strong>{{ preflight!.folderName }}</strong>{{ i18n.text('）', ')') }}</span>
                            <input class="ap-alias-input" type="text" maxlength="60" [value]="projectAlias"
                                (input)="projectAlias = $any($event.target).value" [placeholder]="preflight!.folderName">
                        </div>
                    </div>
                    <p *ngIf="error" class="error" role="alert">{{ error }}</p>
                </div>

                <div class="ap-footer">
                    <span class="ap-subnote">{{ i18n.text('仅在本地只读扫描 CLI 会话日志，不改动项目源码。', 'Read-only local scan of CLI session logs.') }}</span>
                    <div class="ap-footer-actions">
                        <button type="button" (click)="projectDialog.close()">{{ i18n.text('取消', 'Cancel') }}</button>
                        <button class="primary" type="submit" [disabled]="!canSubmitProject">{{ projectSubmitLabel }}</button>
                    </div>
                </div>
            </form>
        </dialog>
        <div #actionsMenu popover="auto" class="task-menu actions-menu" role="group" [attr.aria-label]="i18n.text('工作台操作', 'Workbench actions')" (toggle)="focusActions()">
            <button *ngIf="actionGroup" type="button" (click)="startGroup()"><i class="fas fa-play" aria-hidden="true"></i>{{ i18n.text('新建 ' + actionGroup.name + ' 会话', 'New ' + actionGroup.name + ' Session') }}</button>
            <button *ngIf="actionGroup?.executable" type="button" (click)="searchProjectSessions(actionGroup?.executable)"><i class="fas fa-search" aria-hidden="true"></i>{{ i18n.text('查找 ' + actionGroup?.name + ' 历史会话…', 'Search ' + actionGroup?.name + ' History…') }}</button>
            <ng-container *ngIf="!actionGroup && !actionSession">
                <p *ngIf="detecting" class="quiet" role="status">{{ i18n.text('正在检测 CLI…', 'Detecting CLIs…') }}</p>
                <p *ngIf="cliProbeFailed" class="quiet" role="status">{{ i18n.text('CLI 检测失败，可在设置中重试。', 'CLI detection failed. Retry in Settings.') }}</p>
                <p *ngIf="!detecting && !cliProbeFailed && !cliOptions.length" class="quiet" role="status">{{ hasDetectedProjectClis ? i18n.text('当前环境的 AI CLI 均已隐藏。', 'All detected AI CLIs in this environment are hidden.') : i18n.text('未检测到当前环境的 AI CLI。', 'No AI CLIs detected in this environment.') }}</p>
                <div *ngFor="let item of cliOptions; trackBy: byExec" class="launch-row">
                    <button type="button" [attr.data-cli]="item.executable" (click)="launchCliFromAction(item)"><img width="16" height="16" [src]="item.source" [class.codex-mark]="item.executable === 'codex'" alt="">{{ item.name }}</button>
                    <button *ngIf="item.executable === 'codex' && accountOptions.length" class="account-launch" type="button" [attr.aria-label]="i18n.text('选择 Codex 账号', 'Choose Codex account')" [title]="i18n.text('选择 Codex 账号', 'Choose Codex account')" (click)="openCustomFromAction()"><i class="fas fa-user" aria-hidden="true"></i></button>
                </div>
                <button *ngIf="actionProject" type="button" data-cli="shell" [title]="actionProject.distro ? 'WSL · ' + actionProject.distro : 'PowerShell 7'" (click)="openProjectShellFromAction()">
                    <i class="fas fa-terminal" aria-hidden="true"></i>{{ actionProject.distro ? 'WSL' : 'PowerShell 7' }}
                </button>
                <button *ngIf="actionProject" type="button" class="menu-divider"
                    [title]="i18n.text('查找或刷新该项目历史会话与侧栏列表', 'Search or refresh project session history and sidebar list')"
                    (click)="searchProjectSessions()">
                    <i class="fas fa-search" aria-hidden="true"></i>{{ i18n.text('查找历史会话…', 'Find Session History…') }}
                </button>
                <button *ngIf="actionProject" type="button" (click)="openProjectFolderFromAction()">
                    <i class="fas fa-folder-open" aria-hidden="true"></i>{{ i18n.text('打开项目文件夹', 'Open Project Folder') }}
                </button>
            </ng-container>
            <button *ngIf="actionSession" type="button" (click)="openSessionAction()"><i class="fas fa-play" aria-hidden="true"></i>{{ i18n.text('打开会话', 'Open Session') }}</button>
            <button *ngIf="actionSession" type="button" (click)="openRenameAction()"><i class="fas fa-pen" aria-hidden="true"></i>{{ i18n.text('重命名会话', 'Rename Session') }}</button>
            <button *ngIf="canViewPrompts" type="button" class="view-usage" (click)="viewUsage()"><i class="fas fa-chart-bar" aria-hidden="true"></i>{{ i18n.text('查看用量统计', 'View Usage Analytics') }}</button>
            <button *ngIf="canViewPrompts" type="button" class="view-prompts" (click)="viewPrompts()"><i class="fas fa-history" aria-hidden="true"></i>{{ i18n.text('查看历史提示词', 'View Prompt History') }}</button>
            <button *ngIf="!actionGroup" type="button" class="remove-item" (click)="removeAction()"><i class="fas fa-minus-circle" aria-hidden="true"></i>{{ actionSession ? i18n.text('从工作台移除会话', 'Remove Session from Workbench') : i18n.text('从工作台移除项目', 'Remove Project from Workbench') }}</button>
        </div>
        <dialog #taskDialog class="oneai-modal task-dialog" [attr.aria-label]="i18n.text('启动 Codex', 'Launch Codex')">
            <form (submit)="saveTask($event, taskName.value)">
                <div class="ap-header">
                    <div class="ap-header-left">
                        <span class="ap-header-icon" aria-hidden="true"><i class="fas fa-play"></i></span>
                        <div class="ap-header-title">
                            <h2>{{ i18n.text('启动 Codex', 'Launch Codex') }}</h2>
                            <span *ngIf="project" class="quiet ellipsis">{{ project.name }} · {{ environment(project) }}</span>
                        </div>
                    </div>
                    <button type="button" class="dialog-close" [attr.aria-label]="i18n.text('关闭', 'Close')" (click)="taskDialog.close()">×</button>
                </div>
                <div class="ap-body">
                    <div class="ap-section">
                        <span class="ap-label">{{ i18n.text('Codex 账号 / 数据目录', 'Codex Account') }}</span>
                        <button #accountTrigger type="button" class="cselect-trigger account-select"
                            [attr.aria-expanded]="accountMenuOpen" (click)="toggleAccountMenu(accountTrigger, $event)">
                            <span class="ellipsis">{{ selectedAccountName }}</span>
                            <i class="fas fa-angle-down" aria-hidden="true"></i>
                        </button>
                    </div>
                    <div *ngIf="accountMenuOpen" class="cselect-popover" role="listbox"
                        [style.left.px]="accountMenuLeft" [style.top.px]="accountMenuTop" [style.width.px]="accountMenuWidth"
                        (click)="$event.stopPropagation()">
                        <button type="button" class="cselect-option" [class.selected]="accountId === 'default'" (click)="selectAccount('default')">
                            <span>{{ i18n.text('默认账号', 'Default account') }}</span><span style="color:var(--oneai-accent)">{{ accountId === 'default' ? '✓' : '' }}</span>
                        </button>
                        <button *ngFor="let item of accountOptions; trackBy: byId" type="button" class="cselect-option"
                            [class.selected]="accountId === item.id" (click)="selectAccount(item.id)">
                            <span class="ellipsis">{{ item.name }}</span><span style="color:var(--oneai-accent)">{{ accountId === item.id ? '✓' : '' }}</span>
                        </button>
                    </div>
                    <div class="ap-section">
                        <label class="ap-label" for="oneai-codex-task-name">{{ i18n.text('任务名称（可选）', 'Task Name (Optional)') }}</label>
                        <div class="rename-input-wrap">
                            <input #taskName id="oneai-codex-task-name" [placeholder]="i18n.text('默认使用 Codex', 'Defaults to Codex')" maxlength="60">
                        </div>
                    </div>
                    <p *ngIf="error" class="error" role="alert">{{ error }}</p>
                </div>
                <div class="ap-footer">
                    <span></span>
                    <div class="ap-footer-actions">
                        <button type="button" (click)="taskDialog.close()">{{ i18n.text('取消', 'Cancel') }}</button>
                        <button class="primary" type="submit">{{ i18n.text('启动会话', 'Launch') }}</button>
                    </div>
                </div>
            </form>
        </dialog>
        <dialog #renameDialog class="oneai-modal rename-dialog" [attr.aria-label]="i18n.text('重命名会话', 'Rename Session')" (click)="dismissRenameDialog($event)" (close)="onRenameDialogClose()">
            <form (submit)="saveRename($event)">
                <div class="ap-header">
                    <div class="ap-header-left">
                        <span class="ap-header-icon" aria-hidden="true">
                            <img *ngIf="renameCliIcon; else renamePenIcon" width="16" height="16" [src]="renameCliIcon" alt="">
                            <ng-template #renamePenIcon><i class="fas fa-pen"></i></ng-template>
                        </span>
                        <div class="ap-header-title">
                            <h2>{{ i18n.text('重命名会话', 'Rename Session') }}</h2>
                            <span *ngIf="renameSubtitle" class="quiet ellipsis">{{ renameSubtitle }}</span>
                        </div>
                    </div>
                    <button type="button" class="dialog-close" [attr.aria-label]="i18n.text('关闭', 'Close')" (click)="renameDialog.close()">×</button>
                </div>
                <div class="ap-body">
                    <div class="ap-section">
                        <div class="ap-label-row">
                            <label class="ap-label" for="oneai-session-rename">{{ i18n.text('会话名称', 'Session Name') }}</label>
                            <span class="rename-count">{{ renameValue.trim().length }} / 120</span>
                        </div>
                        <div class="rename-input-wrap">
                            <input #renameInput id="oneai-session-rename" type="text" required maxlength="120" [value]="renameValue"
                                (input)="renameValue = $any($event.target).value" [placeholder]="i18n.text('输入新的会话名称', 'Enter a new session name')">
                            <button *ngIf="renameValue" type="button" class="rename-clear-btn" [attr.aria-label]="i18n.text('清空', 'Clear')" (click)="clearRenameInput()">×</button>
                        </div>
                    </div>
                    <div class="rename-note">
                        <i class="fas fa-info-circle" aria-hidden="true"></i>
                        <span>{{ i18n.text('仅在工作台与 Tabby 标签页生效，不修改底层 AI CLI 原始会话文件。', 'Applies to the Workbench and Tabby tab title without modifying native CLI session files.') }}</span>
                    </div>
                    <p *ngIf="renameError" class="error" role="alert">{{ renameError }}</p>
                </div>
                <div class="ap-footer">
                    <button *ngIf="renameCanReset; else renameFooterSpacer" type="button" class="ap-reset-btn" (click)="resetRename()">
                        <i class="fas fa-undo" aria-hidden="true"></i> {{ i18n.text('恢复默认名称', 'Reset Name') }}
                    </button>
                    <ng-template #renameFooterSpacer><span></span></ng-template>
                    <div class="ap-footer-actions">
                        <button type="button" (click)="renameDialog.close()">{{ i18n.text('取消', 'Cancel') }}</button>
                        <button class="primary" type="submit" [disabled]="!renameValue.trim()">{{ i18n.text('保存名称', 'Save') }}</button>
                    </div>
                </div>
            </form>
        </dialog>
    `,
})
export class ProjectsComponent implements OnInit, AfterViewInit, OnDestroy {
    @Input() standalone = false;
    @ViewChild('treeWrap') treeWrap?: ElementRef<HTMLDivElement>;
    @ViewChild('treeEl') treeEl?: ElementRef<HTMLDivElement>;
    @ViewChild('treeScrollbar') treeScrollbar?: ElementRef<HTMLDivElement>;
    @ViewChild('treeScrollThumb') treeScrollThumb?: ElementRef<HTMLDivElement>;
    @ViewChild('projectDialog', { static: true }) projectDialog!: ElementRef<HTMLDialogElement>;
    @ViewChild('taskDialog', { static: true }) taskDialog!: ElementRef<HTMLDialogElement>;
    @ViewChild('renameDialog', { static: true }) renameDialog!: ElementRef<HTMLDialogElement>;
    @ViewChild('actionsMenu', { static: true }) actionsMenu!: ElementRef<HTMLElement>;
    @ViewChild('addButton', { static: true }) addButton!: ElementRef<HTMLElement>;
    @ViewChild('projectDirectory') projectDirectoryInput?: ElementRef<HTMLInputElement>;
    @ViewChild('renameInput') renameInput?: ElementRef<HTMLInputElement>;
    actionSession?: Task | HistoryEntry;
    actionGroup?: { executable?: string; name: string };
    private actionProject?: Project;
    private actionAnchor?: HTMLElement;
    private renameTarget?: Task | HistoryEntry;
    private renameProject?: Project;
    renameValue = '';
    renameSubtitle = '';
    renameCliIcon = '';
    renameCanReset = false;
    renameError = '';
    width = this.initialWidth();
    treeQuery = '';
    cliOptions: typeof supportedCli = [];
    hasDetectedProjectClis = false;
    accountMenuOpen = false;
    accountMenuLeft = 0;
    accountMenuTop = 0;
    accountMenuWidth = 220;
    detecting = false;
    cliProbeFailed = false;
    busy = false;
    pickingDirectory = false;
    restoringHistory = false;
    historyErrorProject?: string;
    private readonly groupFoldOverride = new Map<string, boolean>();
    private readonly visibleSessions = new Map<string, number>();
    private readonly refreshingGitIds = new Set<string>();
    folderError = '';
    projectDistros: string[] = [];
    projectDistro?: string;
    projectPath = '';
    projectAlias = '';
    projectQuickPaths: string[] = [];
    discoveredProjects: DiscoveredProject[] = [];
    discoverQuery = '';
    discoveringProjects = false;
    preflight?: ProjectCandidateReport;
    preflightLoading = false;
    private readonly projectDrafts = new Map<string, string>();
    private readonly projectCliCounts = new Map<string, number>();
    private discoverSeq = 0;
    private preflightSeq = 0;
    private preflightTimer?: ReturnType<typeof setTimeout>;
    private static readonly addProjectEnvKey = 'tabby-oneai.add-project-env.v1';
    error = '';
    project?: Project;
    accountId = defaultAccount;
    readonly environment = environment;
    readonly statusDisplay = statusDisplay;
    readonly taskStatusLabel = taskStatusLabel;
    isRunningTask(task: Task): boolean {
        const state = statusDisplay(task);
        return state === 'working' || state === 'running';
    }
    readonly byId = (_: number, item: { id: string }) => item.id;
    readonly byExec = (_: number, item: { executable: string }) => item.executable;
    readonly byValue = (_: number, value: string) => value;
    readonly byDiscoveredDir = (_: number, item: DiscoveredProject) => item.directory;
    readonly terminalIcon = terminalIconSource;
    readonly cliBrand = cliBrand;
    private langSubscription?: Subscription;
    private activeTabSubscription?: Subscription;
    private activeTitleSubscription?: Subscription;
    private activeFocusSubscription?: Subscription;
    private treeScrollDispose?: () => void;

    constructor(
        @Inject(WorkspaceService) readonly workspace: WorkspaceService,
        @Inject(WorkbenchNavigation) readonly navigation: WorkbenchNavigation,
        @Inject(WorkbenchI18n) readonly i18n: WorkbenchI18n,
        @Inject(ChangeDetectorRef) private readonly cdr: ChangeDetectorRef,
        @Inject(NgZone) private readonly zone: NgZone,
    ) {}

    ngOnInit(): void {
        this.langSubscription = this.i18n.changed$.subscribe(() => this.cdr.markForCheck());
        const watchPane = (pane: Tab | null | undefined) => {
            this.activeTitleSubscription?.unsubscribe();
            this.activeTitleSubscription = pane?.frontend?.title$?.subscribe(() => this.zone.run(() => this.cdr.markForCheck()));
            this.cdr.markForCheck();
        };
        const watchTab = (tab: Tab | null | undefined) => {
            this.activeFocusSubscription?.unsubscribe();
            this.activeFocusSubscription = tab?.focusChanged$?.subscribe(child => this.zone.run(() => watchPane(child)));
            watchPane(tab?.getFocusedTab?.() ?? tab);
        };
        watchTab(this.workspace.app.activeTab);
        this.activeTabSubscription = this.workspace.app.activeTabChange$.subscribe(tab => this.zone.run(() => watchTab(tab)));
    }

    ngAfterViewInit(): void {
        this.setupTreeScrollbar();
    }

    ngOnDestroy(): void {
        this.langSubscription?.unsubscribe();
        this.activeTabSubscription?.unsubscribe();
        this.activeTitleSubscription?.unsubscribe();
        this.activeFocusSubscription?.unsubscribe();
        this.treeScrollDispose?.();
        this.treeScrollDispose = undefined;
        if (this.preflightTimer) clearTimeout(this.preflightTimer);
    }

    private setupTreeScrollbar(): void {
        const wrap = this.treeWrap?.nativeElement;
        const tree = this.treeEl?.nativeElement;
        const track = this.treeScrollbar?.nativeElement;
        const thumb = this.treeScrollThumb?.nativeElement;
        if (!wrap || !tree || !track || !thumb) return;
        this.zone.runOutsideAngular(() => {
            let hideTimer: ReturnType<typeof setTimeout> | undefined;
            let rafId: number | undefined;
            let activeMove: ((event: PointerEvent) => void) | undefined;
            let activeUp: (() => void) | undefined;

            const sync = () => {
                rafId = undefined;
                const viewH = tree.clientHeight;
                const totalH = tree.scrollHeight;
                const maxScroll = totalH - viewH;
                if (maxScroll <= 1) {
                    track.classList.remove('scrollable');
                    return;
                }
                track.classList.add('scrollable');
                const trackH = Math.max(40, track.clientHeight || (viewH - 12));
                const proportional = Math.round((viewH / totalH) * trackH);
                const thumbH = Math.max(28, Math.min(56, proportional));
                const ratio = tree.scrollTop / maxScroll;
                const thumbTop = Math.round(ratio * (trackH - thumbH));
                thumb.style.height = `${thumbH}px`;
                thumb.style.transform = `translateY(${thumbTop}px)`;
            };
            const scheduleSync = () => {
                if (rafId === undefined) rafId = requestAnimationFrame(sync);
            };
            const onScroll = () => {
                sync();
                wrap.classList.add('scrolling');
                if (hideTimer) clearTimeout(hideTimer);
                hideTimer = setTimeout(() => wrap.classList.remove('scrolling'), 750);
            };
            const onPointerDown = (event: PointerEvent) => {
                if (event.button !== 0) return;
                event.preventDefault();
                const startY = event.clientY;
                const startScroll = tree.scrollTop;
                const maxScroll = tree.scrollHeight - tree.clientHeight;
                const trackH = Math.max(40, track.clientHeight);
                const thumbH = thumb.offsetHeight || 40;
                const travel = Math.max(1, trackH - thumbH);
                wrap.classList.add('dragging');
                const cleanupDrag = () => {
                    wrap.classList.remove('dragging');
                    if (activeMove) window.removeEventListener('pointermove', activeMove);
                    if (activeUp) window.removeEventListener('pointerup', activeUp);
                    activeMove = undefined;
                    activeUp = undefined;
                };
                activeMove = (ev: PointerEvent) => {
                    const dy = ev.clientY - startY;
                    tree.scrollTop = Math.max(0, Math.min(maxScroll, startScroll + (dy / travel) * maxScroll));
                };
                activeUp = cleanupDrag;
                window.addEventListener('pointermove', activeMove);
                window.addEventListener('pointerup', activeUp);
            };

            const pulseCache = new WeakMap<Element, { sig: string; anims: Animation[] }>();
            const activePulseAnims = new Set<Animation>();
            const measurePath = typeof document !== 'undefined' && typeof document.createElementNS === 'function'
                ? document.createElementNS('http://www.w3.org/2000/svg', 'path')
                : undefined;
            const exactLen = (d: string, fallback: number) => {
                if (!measurePath) return fallback;
                try {
                    measurePath.setAttribute('d', d);
                    const total = measurePath.getTotalLength();
                    return Number.isFinite(total) && total > 0 ? total : fallback;
                } catch {
                    return fallback;
                }
            };
            const clearBodyPulses = (body: Element, layer: Element) => {
                const prev = pulseCache.get(body);
                if (prev) {
                    for (const anim of prev.anims) {
                        try { anim.cancel(); } catch {}
                        activePulseAnims.delete(anim);
                    }
                    pulseCache.delete(body);
                }
                if (layer.childNodes.length) layer.textContent = '';
            };
            const syncRunningPulses = () => {
                const reduced = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
                    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
                const bodies = tree.querySelectorAll('.project-body');
                const hidden = typeof document !== 'undefined' && Boolean(document.hidden);
                const speed = 78;
                const pauseSec = 0.5;
                const r = 6;
                bodies.forEach(body => {
                    const layer = body.querySelector(':scope > .project-run-layer');
                    if (!layer) return;
                    if (reduced) {
                        clearBodyPulses(body, layer);
                        return;
                    }
                    const runningClis = body.querySelectorAll('.cli-node.has-running-cli');
                    if (!runningClis.length) {
                        if (pulseCache.has(body)) clearBodyPulses(body, layer);
                        return;
                    }
                    const bodyRect = body.getBoundingClientRect();
                    if (!bodyRect.height) return;
                    const gitAnchor = body.querySelector(':scope > .project-git-bar .git-anchor');
                    const anchorRect = gitAnchor?.getBoundingClientRect();
                    const x1 = anchorRect ? (anchorRect.left - bodyRect.left + anchorRect.width / 2) : 14.5;
                    const y0 = anchorRect ? (anchorRect.top - bodyRect.top + anchorRect.height / 2) : 0;
                    const paths: { d: string; len: number }[] = [];
                    runningClis.forEach(cliNode => {
                        const cliHead = cliNode.querySelector(':scope > .cli-node-title');
                        if (!cliHead) return;
                        const cliRect = cliHead.getBoundingClientRect();
                        const yCli = cliRect.top - bodyRect.top + 13.75;
                        const runningSessions = cliNode.querySelectorAll(':scope > .cli-sessions > .leaf.is-running-node');
                        if (!runningSessions.length) {
                            const d = `M ${x1.toFixed(2)} ${y0.toFixed(2)} L ${x1.toFixed(2)} ${(yCli - r).toFixed(2)} Q ${x1.toFixed(2)} ${yCli.toFixed(2)} ${(x1 + r).toFixed(2)} ${yCli.toFixed(2)} L ${(x1 + 10.5).toFixed(2)} ${yCli.toFixed(2)}`;
                            paths.push({ d, len: exactLen(d, Math.max(24, (yCli - y0) + 10.5)) });
                            return;
                        }
                        const cliSessions = cliNode.querySelector(':scope > .cli-sessions');
                        const x2 = cliSessions ? (cliSessions.getBoundingClientRect().left - bodyRect.left + 0.75) : (x1 + 24.25);
                        runningSessions.forEach(sessNode => {
                            const sessRect = sessNode.getBoundingClientRect();
                            const ySess = sessRect.top - bodyRect.top + 14.75;
                            const r2 = Math.min(r, Math.max(3, (ySess - yCli) / 3));
                            const d = [
                                `M ${x1.toFixed(2)} ${y0.toFixed(2)}`,
                                `L ${x1.toFixed(2)} ${(yCli - r).toFixed(2)}`,
                                `Q ${x1.toFixed(2)} ${yCli.toFixed(2)} ${(x1 + r).toFixed(2)} ${yCli.toFixed(2)}`,
                                `L ${(x2 - r2).toFixed(2)} ${yCli.toFixed(2)}`,
                                `Q ${x2.toFixed(2)} ${yCli.toFixed(2)} ${x2.toFixed(2)} ${(yCli + r2).toFixed(2)}`,
                                `L ${x2.toFixed(2)} ${(ySess - r).toFixed(2)}`,
                                `Q ${x2.toFixed(2)} ${ySess.toFixed(2)} ${(x2 + r).toFixed(2)} ${ySess.toFixed(2)}`,
                                `L ${(x2 + 11).toFixed(2)} ${ySess.toFixed(2)}`,
                            ].join(' ');
                            paths.push({ d, len: exactLen(d, Math.max(30, (yCli - y0) + (x2 - x1) + (ySess - yCli) + 11)) });
                        });
                    });
                    if (!paths.length) {
                        if (pulseCache.has(body)) clearBodyPulses(body, layer);
                        return;
                    }
                    const sig = paths.map(p => p.d).join('|');
                    if (pulseCache.get(body)?.sig === sig) return;
                    clearBodyPulses(body, layer);
                    const maxLen = Math.max(...paths.map(p => p.len));
                    const cycleSec = Math.max(1.6, maxLen / speed + pauseSec);
                    const startAt = typeof document !== 'undefined' && typeof document.timeline?.currentTime === 'number'
                        ? document.timeline.currentTime
                        : 0;
                    const anims: Animation[] = [];
                    for (const { d, len } of paths) {
                        const dot = document.createElement('span');
                        dot.className = 'tree-run-pulse';
                        // Inline styles bypass Angular ViewEncapsulation (_ngcontent-*) for dynamically created nodes.
                        Object.assign(dot.style, {
                            position: 'absolute',
                            left: '0',
                            top: '0',
                            width: '14px',
                            height: '2.5px',
                            borderRadius: '999px',
                            background: 'linear-gradient(90deg, transparent 0%, color-mix(in srgb, var(--oneai-accent) 88%, transparent) 52%, #cbe6fb 100%)',
                            boxShadow: '0 0 6px 1px color-mix(in srgb, var(--oneai-accent) 72%, transparent)',
                            offsetPath: `path("${d}")`,
                            offsetRotate: 'auto',
                            pointerEvents: 'none',
                            willChange: 'offset-distance, opacity',
                        });
                        layer.appendChild(dot);
                        if (typeof dot.animate === 'function') {
                            const endFrac = Math.min(0.95, (len / speed) / cycleSec);
                            const fadeIn = Math.min(0.06, endFrac * 0.22);
                            const fadeOutStart = Math.max(fadeIn + 0.01, endFrac - Math.min(0.08, endFrac * 0.18));
                            const anim = dot.animate([
                                { offsetDistance: '0%', opacity: 0, offset: 0 },
                                { offsetDistance: `${((fadeIn / endFrac) * 100).toFixed(2)}%`, opacity: 0.96, offset: fadeIn },
                                { offsetDistance: `${((fadeOutStart / endFrac) * 100).toFixed(2)}%`, opacity: 0.92, offset: fadeOutStart },
                                { offsetDistance: '100%', opacity: 0, offset: endFrac },
                                { offsetDistance: '100%', opacity: 0, offset: 1 },
                            ], { duration: cycleSec * 1000, iterations: Infinity, easing: 'linear' });
                            anim.startTime = startAt;
                            if (hidden) anim.pause();
                            anims.push(anim);
                            activePulseAnims.add(anim);
                        }
                    }
                    pulseCache.set(body, { sig, anims });
                });
            };
            const onVisibility = () => {
                const hidden = typeof document !== 'undefined' && Boolean(document.hidden);
                for (const anim of activePulseAnims) {
                    try { if (hidden) anim.pause(); else anim.play(); } catch {}
                }
            };
            if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
                document.addEventListener('visibilitychange', onVisibility);
            }
            let pulseRafId: number | undefined;
            const scheduleSyncWithPulses = () => {
                scheduleSync();
                if (pulseRafId === undefined) {
                    pulseRafId = requestAnimationFrame(() => {
                        pulseRafId = undefined;
                        syncRunningPulses();
                    });
                }
            };

            tree.addEventListener('scroll', onScroll, { passive: true });
            thumb.addEventListener('pointerdown', onPointerDown);
            const resizeObserver = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(scheduleSyncWithPulses) : undefined;
            resizeObserver?.observe(tree);
            const mutationObserver = typeof MutationObserver !== 'undefined'
                ? new MutationObserver(records => {
                    if (records.every(rec => rec.target instanceof Element && Boolean(rec.target.closest('.project-run-layer')))) return;
                    scheduleSyncWithPulses();
                })
                : undefined;
            mutationObserver?.observe(tree, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
            scheduleSyncWithPulses();

            this.treeScrollDispose = () => {
                tree.removeEventListener('scroll', onScroll);
                thumb.removeEventListener('pointerdown', onPointerDown);
                if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
                    document.removeEventListener('visibilitychange', onVisibility);
                }
                for (const anim of activePulseAnims) {
                    try { anim.cancel(); } catch {}
                }
                activePulseAnims.clear();
                if (activeMove) window.removeEventListener('pointermove', activeMove);
                if (activeUp) window.removeEventListener('pointerup', activeUp);
                if (hideTimer) clearTimeout(hideTimer);
                if (rafId !== undefined) cancelAnimationFrame(rafId);
                if (pulseRafId !== undefined) cancelAnimationFrame(pulseRafId);
                resizeObserver?.disconnect();
                mutationObserver?.disconnect();
            };
        });
    }

    @HostListener('document:click')
    closeAccountMenu(): void {
        this.accountMenuOpen = false;
    }

    get small(): boolean { return !this.standalone && this.workspace.collapsed; }
    get accountOptions() { return this.workspace.codex.accounts.filter(item => item.distro === this.project?.distro); }
    get selectedAccountName(): string {
        if (this.accountId === defaultAccount) return this.i18n.text('默认账号', 'Default account');
        return this.accountOptions.find(item => item.id === this.accountId)?.name ?? this.i18n.text('默认账号', 'Default account');
    }

    private localTreeVersion = 0;
    private cachedProjectsKey = '';
    private cachedProjects: Project[] = [];
    private readonly cachedGroups = new Map<string, { key: string; groups: any[] }>();

    get filteredProjects(): Project[] {
        const q = this.treeQuery.trim().toLowerCase();
        const cacheKey = `${this.workspace.treeVersion}|${this.localTreeVersion}|${this.i18n.lang}|${q}`;
        if (this.cachedProjectsKey === cacheKey) return this.cachedProjects;
        const sorted = [...this.workspace.projects].sort((left, right) => {
            const leftPinned = this.workspace.isPinned(left) ? 1 : 0;
            const rightPinned = this.workspace.isPinned(right) ? 1 : 0;
            if (leftPinned !== rightPinned) return rightPinned - leftPinned;
            return this.workspace.projectUpdatedAt(right) - this.workspace.projectUpdatedAt(left);
        });
        const result = !q ? sorted : sorted.filter(project =>
            project.name.toLowerCase().includes(q) || this.groupsFor(project).length > 0,
        );
        this.cachedProjectsKey = cacheKey;
        this.cachedProjects = result;
        return result;
    }

    wslBadgeLabel(project: Project): string {
        if (!project.distro) return '';
        const distinctDistros = new Set(this.workspace.projects.map(item => item.distro).filter(Boolean));
        return distinctDistros.size > 1 ? `WSL · ${project.distro}` : 'WSL';
    }

    togglePin(event: MouseEvent, project: Project): void {
        event.preventDefault();
        event.stopPropagation();
        this.workspace.togglePin(project);
    }

    groupsFor(project: Project, projectIndex = 1) {
        const today = new Date().setHours(0, 0, 0, 0);
        const query = this.treeQuery.trim().toLowerCase();
        const cacheKey = `${this.workspace.treeVersion}|${this.localTreeVersion}|${this.i18n.lang}|${today}|${query}|${projectIndex}`;
        const hit = this.cachedGroups.get(project.id);
        if (hit && hit.key === cacheKey) return hit.groups;
        const projectMatch = !query || project.name.toLowerCase().includes(query);
        const groups = new Map<string, { id: string; executable?: string; name: string; icon: string; tasks: Task[]; history: HistoryEntry[] }>();
        const groupFor = (executable: string) => {
            const brand = cliBrand(executable);
            const name = brand?.name ?? this.i18n.text('终端', 'Terminal');
            let group = groups.get(name);
            if (!group) {
                group = { id: project.id + ':' + name, executable: brand?.executable, name, icon: brand?.source ?? this.terminalIcon, tasks: [], history: [] };
                groups.set(name, group);
            }
            return group;
        };
        for (const task of this.workspace.tasksFor(project)) groupFor(task.executable).tasks.push(task);
        for (const entry of this.workspace.recentFor(project) ?? []) groupFor(entry.cli?.executable ?? 'codex').history.push(entry);
        const priority = ['confirm', 'working', 'error', 'failed', 'starting', 'ready', 'online', 'dormant'];
        const visibleGroups = [...groups.values()].filter(group => !group.executable || this.workspace.isCliVisible(group.executable, project.distro));
        const prepared = visibleGroups.map(group => {
            const task = priority.map(status => group.tasks.find(item => statusDisplay(item) === status)).find(Boolean);
            const allRows: { id: string; title: string; time: number; task?: Task; entry?: HistoryEntry }[] = [];
            for (const item of [...group.tasks].reverse()) allRows.push({ id: item.id, title: item.name, time: this.workspace.sessionUpdatedAt(project, item), task: item });
            for (const entry of group.history) allRows.push({ id: `${entry.scope.key}:${entry.id}`, title: entry.title, time: entry.updatedAt, entry });
            allRows.sort((left, right) => right.time - left.time);
            const latestTime = allRows[0]?.time ?? 0;
            const cliMatch = group.name.toLowerCase().includes(query);
            const rows = projectMatch || cliMatch
                ? allRows
                : allRows.filter(row => row.title.toLowerCase().includes(query));
            return { group, task, latestTime, rows };
        }).sort((left, right) => right.latestTime - left.latestTime)
            .filter(item => !query || projectMatch || item.group.name.toLowerCase().includes(query) || item.rows.length > 0);
        const computed = prepared.map(({ group, task, latestTime, rows }, groupIndex) => {
            const defaultLimit = projectIndex === 0 && groupIndex === 0 ? 2 : 1;
            const limit = this.visibleSessions.get(group.id) ?? defaultLimit;
            return {
                ...group,
                latestTime,
                status: task ? statusDisplay(task) : 'stopped',
                label: task ? taskStatusLabel(task) : '',
                limit,
                rows: rows.slice(0, limit).map(row => ({ ...row, dateFormat: row.time >= today ? 'HH:mm' : 'MM-dd' })),
                more: rows.length > limit || Boolean(group.executable && this.workspace.hasMoreHistory(project, group.executable)),
                canCollapse: limit > defaultLimit,
            };
        });
        this.cachedGroups.set(project.id, { key: cacheKey, groups: computed });
        return computed;
    }

    showMore(project: Project, groupId: string, previous: number): void {
        const limit = previous + 3;
        this.visibleSessions.set(groupId, limit);
        this.localTreeVersion++;
        this.workspace.loadMoreHistory(project, limit);
    }

    collapseMore(groupId: string): void {
        this.visibleSessions.delete(groupId);
        this.localTreeVersion++;
    }

    sessionTitle(task: Task): string {
        return [task.name, taskStatusLabel(task), task.unread ? 'Unread' : '', task.error || task.detail?.summary].filter(Boolean).join(' · ');
    }

    isGroupFolded(id: string, index: number, projectIndex = 1): boolean {
        const override = this.groupFoldOverride.get(id);
        if (override !== undefined) return override;
        if (this.treeQuery.trim()) return false;
        return index >= (projectIndex === 0 ? 2 : 1);
    }

    toggleGroup(id: string, index: number, projectIndex = 1): void {
        this.groupFoldOverride.set(id, !this.isGroupFolded(id, index, projectIndex));
    }

    async resumeRecent(entry: HistoryEntry, project: Project): Promise<void> {
        if (this.restoringHistory) return;
        this.restoringHistory = true;
        this.historyErrorProject = undefined;
        try { await this.workspace.restoreHistory(entry); }
        catch { this.historyErrorProject = project.id; }
        finally { this.restoringHistory = false; }
    }

    activateSession(task: Task): void {
        if (task.status === 'stopped' || task.status === 'failed') void this.workspace.start(task);
        else this.workspace.select(task);
    }

    isLiveRow(task?: Task): boolean {
        if (!task) return false;
        const state = statusDisplay(task);
        return state === 'confirm' || state === 'working' || state === 'starting' || state === 'running';
    }

    isRunningRow(task?: Task): boolean {
        if (!task) return false;
        const state = statusDisplay(task);
        return state === 'working' || state === 'running';
    }

    openSessionRow(project: Project, session?: Task | HistoryEntry): void {
        if (!session) return;
        if ('status' in session) this.activateSession(session);
        else void this.resumeRecent(session, project);
    }

    openQuickPanel(event: MouseEvent, page: 'usage' | 'history', session?: Task | HistoryEntry): void {
        event.preventDefault();
        event.stopPropagation();
        if (session) this.navigation.open(page, session);
    }

    get hasMultipleDistros(): boolean {
        return new Set(this.workspace.projects.map(item => item.distro).filter(Boolean)).size > 1;
    }

    get activeNativeContext(): NativeTabContext | undefined {
        if (this.workspace.selected) return undefined;
        return resolveNativeTabContext(this.workspace.app.activeTab, this.workspace.projects, this.hasMultipleDistros);
    }

    get activeHeaderProject(): Project | undefined {
        if (this.workspace.selected) return this.workspace.projectFor(this.workspace.selected);
        return this.activeNativeContext?.project;
    }

    isActiveProject(project: Project): boolean {
        return this.activeHeaderProject?.id === project.id;
    }

    isRunningProject(project: Project): boolean {
        return this.workspace.tasksFor(project).some(task => {
            const state = statusDisplay(task);
            return state === 'working' || state === 'running';
        });
    }

    isConfirmProject(project: Project): boolean {
        return this.workspace.tasksFor(project).some(task => statusDisplay(task) === 'confirm');
    }

    railStatus(project: Project): string {
        const states = this.workspace.tasksFor(project).map(task => statusDisplay(task));
        if (states.includes('confirm')) return 'confirm';
        if (states.includes('working') || states.includes('running')) return 'running';
        if (states.includes('failed') || states.includes('error')) return 'error';
        if (states.includes('dormant') || states.includes('starting')) return 'waiting';
        if (states.includes('ready') || states.includes('online')) return 'ready';
        return '';
    }

    gitStatusFor(project: Project): GitStatus | undefined {
        return this.workspace.gitStates.get(project.id);
    }

    hasProjectGitActivity(project: Project): boolean {
        const git = this.gitStatusFor(project);
        return Boolean(git && (git.changed > 0 || git.ahead > 0 || git.behind > 0));
    }

    gitRowLabel(git: GitStatus): string {
        if (git.changed > 0) return 'Git';
        if (git.ahead > 0) return this.i18n.text('Git 待推送', 'Git Ahead');
        return this.i18n.text('Git 落后', 'Git Behind');
    }

    branchTitle(project: Project, branch: string): string {
        const git = this.gitStatusFor(project);
        if (!git) return branch;
        const parts = [branch];
        if (git.changed > 0) {
            const diff = (git.added || git.deleted) ? ` (+${git.added} -${git.deleted})` : '';
            parts.push(this.i18n.text(`${git.changed} 个改动文件${diff}`, `${git.changed} changed${diff}`));
        }
        if (git.ahead > 0) parts.push(this.i18n.text(`待推送 ${git.ahead}`, `${git.ahead} ahead`));
        if (git.behind > 0) parts.push(this.i18n.text(`落后 ${git.behind}`, `${git.behind} behind`));
        return parts.join(' · ');
    }

    isRefreshingGit(project: Project): boolean {
        return this.refreshingGitIds.has(project.id);
    }

    refreshGit(event: MouseEvent, project: Project): void {
        event.preventDefault();
        event.stopPropagation();
        if (this.refreshingGitIds.has(project.id)) return;
        this.refreshingGitIds.add(project.id);
        this.cdr.markForCheck();
        void this.workspace.refreshProjectGit(project, 0).finally(() => {
            this.refreshingGitIds.delete(project.id);
            this.cdr.markForCheck();
        });
    }

    get projectPathPlaceholder(): string {
        return this.projectDistro
            ? '/home/user/project'
            : 'E:\\Project\\MyApp';
    }

    get projectPathHint(): string {
        if (this.projectDistro) {
            return this.i18n.text(
                '支持粘贴 Linux 路径或 \\\\wsl.localhost\\ 路径',
                'Supports Linux paths or \\\\wsl.localhost\\ paths',
            );
        }
        return this.i18n.text(
            '支持粘贴 Windows 目录路径',
            'Supports Windows directory paths',
        );
    }

    get canSubmitProject(): boolean {
        if (this.busy || this.pickingDirectory || this.preflightLoading) return false;
        const status = this.preflight?.status;
        return status === 'valid' || status === 'duplicate' || status === 'removed';
    }

    get projectSubmitLabel(): string {
        if (this.busy) return this.i18n.text('处理中…', 'Working…');
        if (this.preflight?.status === 'duplicate') return this.i18n.text('定位到该项目', 'Locate Project');
        if (this.preflight?.status === 'removed') return this.i18n.text('恢复该项目', 'Restore Project');
        if (this.preflight?.discovered?.totalSessions) return this.i18n.text('添加并导入会话', 'Add & Import Sessions');
        return this.i18n.text('添加项目', 'Add Project');
    }

    envCliCountLabel(distro?: string): string {
        const key = distro ?? '';
        const count = this.projectCliCounts.get(key);
        if (count === undefined) return '';
        return `${count} CLI`;
    }

    private cachedDiscoverSource?: DiscoveredProject[];
    private cachedDiscoverQuery = '';
    private cachedDiscoverResult: DiscoveredProject[] = [];

    get filteredDiscoveredProjects(): DiscoveredProject[] {
        const q = this.discoverQuery.trim().toLowerCase();
        if (this.cachedDiscoverSource === this.discoveredProjects && this.cachedDiscoverQuery === q) {
            return this.cachedDiscoverResult;
        }
        this.cachedDiscoverSource = this.discoveredProjects;
        this.cachedDiscoverQuery = q;
        this.cachedDiscoverResult = !q
            ? this.discoveredProjects
            : this.discoveredProjects.filter(item =>
                item.name.toLowerCase().includes(q)
                || item.directory.toLowerCase().includes(q)
                || item.clis.some(cli => cli.name.toLowerCase().includes(q) || cli.executable.toLowerCase().includes(q)));
        return this.cachedDiscoverResult;
    }

    get discoverCountLabel(): string {
        const total = this.discoveredProjects.length;
        if (!this.discoverQuery.trim()) return this.i18n.text(`${total} 个`, `${total}`);
        return `${this.filteredDiscoveredProjects.length} / ${total}`;
    }

    formatDiscoverTime(at?: number): string {
        if (!at || !Number.isFinite(at) || at <= 0) return '';
        const d = new Date(at);
        const now = new Date();
        const pad = (n: number) => String(n).padStart(2, '0');
        if (d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()) {
            return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
        }
        if (d.getFullYear() === now.getFullYear()) {
            return `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
        }
        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
    }

    isDiscoveredSelected(item: DiscoveredProject): boolean {
        const current = this.preflight?.normalizedPath || this.projectPath.trim();
        if (!current) return false;
        return this.projectDistro ? current === item.directory : current.toLowerCase() === item.directory.toLowerCase();
    }

    private rememberProjectEnv(distro?: string): void {
        try {
            localStorage.setItem(ProjectsComponent.addProjectEnvKey, distro ? `wsl:${distro}` : 'ps7');
        } catch { /* Storage can be unavailable. */ }
    }

    private initialProjectEnv(availableDistros: string[]): string | undefined {
        try {
            const saved = localStorage.getItem(ProjectsComponent.addProjectEnvKey);
            if (saved === 'ps7') return undefined;
            if (saved?.startsWith('wsl:')) {
                const name = saved.slice(4);
                if (name) return availableDistros.find(d => d.toLowerCase() === name.toLowerCase()) ?? name;
            }
        } catch { /* Ignore storage errors. */ }
        const activeProject = this.workspace.selected ? this.workspace.projectFor(this.workspace.selected) : undefined;
        return activeProject?.distro;
    }

    private refreshEnvCliCounts(distros: string[]): void {
        const targets: (string | undefined)[] = [undefined, ...distros];
        for (const distro of targets) {
            const key = distro ?? '';
            const cached = this.workspace.cachedCli(distro);
            if (cached) this.projectCliCounts.set(key, cached.length);
            void this.workspace.availableCli(distro).then(list => {
                this.projectCliCounts.set(key, list.length);
                if (this.projectDialog.nativeElement.open) this.cdr.markForCheck();
            }).catch(() => undefined);
        }
    }

    private async loadEnvContext(distro?: string): Promise<void> {
        const seq = ++this.discoverSeq;
        this.discoveringProjects = true;
        this.discoveredProjects = [];
        this.discoverQuery = '';
        this.projectQuickPaths = [];
        this.cdr.markForCheck();

        const pathApi = distro ? posix : win32;
        const parentSet = new Set<string>();
        const quickList: string[] = [];
        const addQuick = (dir?: string) => {
            const trimmed = dir?.trim();
            if (!trimmed) return;
            const key = distro ? trimmed : trimmed.toLowerCase();
            if (parentSet.has(key)) return;
            parentSet.add(key);
            quickList.push(trimmed);
        };

        const [home, found] = await Promise.all([
            this.workspace.runtimeHome(distro).catch(() => ''),
            this.workspace.discoverProjects(distro).catch(() => [] as DiscoveredProject[]),
        ]);
        if (seq !== this.discoverSeq || !this.projectDialog.nativeElement.open) return;

        for (const project of this.workspace.projects) {
            if (project.distro?.toLowerCase() !== distro?.toLowerCase()) continue;
            const parent = pathApi.dirname(project.directory);
            if (parent && parent !== project.directory && parent !== '/' && !/^[a-zA-Z]:\\$/.test(parent)) {
                addQuick(parent);
            }
            if (quickList.length >= 2) break;
        }
        if (home) addQuick(home);
        if (found[0]) {
            const firstParent = pathApi.dirname(found[0].directory);
            if (firstParent && firstParent !== '/' && !/^[a-zA-Z]:\\$/.test(firstParent)) addQuick(firstParent);
        }

        this.projectQuickPaths = quickList.slice(0, 3);
        this.discoveredProjects = found;
        this.discoveringProjects = false;
        this.cdr.markForCheck();
        if (this.projectPath.trim()) this.schedulePreflight(0);
    }

    private schedulePreflight(delayMs = 220): void {
        if (this.preflightTimer) clearTimeout(this.preflightTimer);
        const raw = this.projectPath;
        if (!raw.trim()) {
            this.preflightSeq++;
            this.preflightLoading = false;
            this.preflight = { rawPath: '', normalizedPath: '', distro: this.projectDistro, folderName: '', status: 'empty' };
            this.cdr.markForCheck();
            return;
        }
        this.preflightLoading = true;
        this.cdr.markForCheck();
        const run = async () => {
            const seq = ++this.preflightSeq;
            const distro = this.projectDistro;
            const report = await this.workspace.inspectProjectCandidate(raw, distro, this.discoveredProjects);
            if (seq !== this.preflightSeq || !this.projectDialog.nativeElement.open) return;
            this.preflightLoading = false;
            this.preflight = report;
            this.cdr.markForCheck();
        };
        if (delayMs <= 0) {
            void run();
        } else {
            this.preflightTimer = setTimeout(() => { void run(); }, delayMs);
        }
    }

    openAddProjectDialog(): void {
        if (this.busy) return;
        this.folderError = '';
        this.error = '';
        this.pickingDirectory = false;
        this.projectDrafts.clear();
        this.projectAlias = '';
        const existing = [...new Set(this.workspace.projects.map(item => item.distro).filter((item): item is string => Boolean(item)))];
        const initialDistro = this.initialProjectEnv(existing);
        this.projectDistros = initialDistro && !existing.includes(initialDistro) ? [initialDistro, ...existing] : existing;
        this.projectDistro = initialDistro;
        this.projectPath = '';
        this.preflight = { rawPath: '', normalizedPath: '', distro: initialDistro, folderName: '', status: 'empty' };
        this.preflightLoading = false;
        if (this.projectDirectoryInput) this.projectDirectoryInput.nativeElement.value = '';
        const dialog = this.projectDialog.nativeElement;
        if (!dialog.isConnected) return;
        try {
            if (!dialog.open) dialog.showModal();
        } catch { return; }
        this.refreshEnvCliCounts(this.projectDistros);
        void this.loadEnvContext(this.projectDistro);
        this.cdr.markForCheck();
        setTimeout(() => {
            if (dialog.isConnected && dialog.open) this.projectDirectoryInput?.nativeElement.focus();
        }, 0);
        void distributions().then(found => {
            if (!dialog.isConnected || !dialog.open) return;
            const merged = [...new Set([...found, ...this.projectDistros])];
            if (merged.length !== this.projectDistros.length || merged.some((d, i) => d !== this.projectDistros[i])) {
                this.projectDistros = merged;
                this.refreshEnvCliCounts(merged);
                this.cdr.markForCheck();
            }
        }).catch(() => undefined);
    }

    selectProjectEnv(distro?: string): void {
        if (this.projectDistro === distro) return;
        this.projectDrafts.set(this.projectDistro ?? '', this.projectPath);
        this.projectDistro = distro;
        this.rememberProjectEnv(distro);
        this.projectPath = this.projectDrafts.get(distro ?? '') ?? '';
        this.projectAlias = '';
        this.error = '';
        if (this.projectDirectoryInput) this.projectDirectoryInput.nativeElement.value = this.projectPath;
        void this.loadEnvContext(distro);
        this.schedulePreflight(0);
    }

    onProjectPathInput(value: string, immediate = false): void {
        this.projectPath = value;
        this.projectDrafts.set(this.projectDistro ?? '', value);
        this.error = '';
        this.schedulePreflight(immediate ? 0 : 220);
    }

    pickQuickPath(path: string): void {
        this.projectAlias = '';
        if (this.projectDirectoryInput) this.projectDirectoryInput.nativeElement.value = path;
        this.onProjectPathInput(path, true);
        this.projectDirectoryInput?.nativeElement.focus();
    }

    pickDiscoveredProject(item: DiscoveredProject): void {
        this.projectAlias = '';
        if (this.projectDirectoryInput) this.projectDirectoryInput.nativeElement.value = item.directory;
        this.onProjectPathInput(item.directory, true);
    }

    applySuggestedEnv(): void {
        const report = this.preflight;
        if (!report || report.suggestedDistro === undefined) return;
        const targetDistro = report.suggestedDistro || undefined;
        const targetPath = report.suggestedPath ?? '';
        if (targetDistro && !this.projectDistros.includes(targetDistro)) {
            this.projectDistros = [...this.projectDistros, targetDistro];
            this.refreshEnvCliCounts(this.projectDistros);
        }
        this.projectDrafts.set(this.projectDistro ?? '', this.projectPath);
        this.projectDistro = targetDistro;
        this.rememberProjectEnv(targetDistro);
        this.projectPath = targetPath;
        this.projectDrafts.set(targetDistro ?? '', targetPath);
        this.projectAlias = '';
        this.error = '';
        if (this.projectDirectoryInput) this.projectDirectoryInput.nativeElement.value = targetPath;
        void this.loadEnvContext(targetDistro);
        this.schedulePreflight(0);
    }

    async browseProjectDirectory(): Promise<void> {
        if (this.busy || this.pickingDirectory) return;
        this.pickingDirectory = true;
        this.error = '';
        this.cdr.markForCheck();
        try {
            const picked = await this.workspace.platform.pickDirectory();
            if (!picked || !this.projectDialog.nativeElement.isConnected) return;
            // Never silently switch projectDistro; feed into preflight so cross-env paths show explicit 1-click switch banner.
            const trimmed = picked.trim();
            if (this.projectDistro) {
                const share = trimmed.match(/^(?:\\\\|\/\/)(?:wsl\.localhost|wsl\$)[\\/]([^\\/]+)(.*)$/i);
                if (share && share[1].toLowerCase() === this.projectDistro.toLowerCase()) {
                    const linuxPath = posix.normalize((share[2] || '/').replace(/\\/g, '/'));
                    const cleanPosix = linuxPath.length > 1 ? linuxPath.replace(/\/+$/, '') : linuxPath;
                    if (this.projectDirectoryInput) this.projectDirectoryInput.nativeElement.value = cleanPosix;
                    this.onProjectPathInput(cleanPosix, true);
                    return;
                }
            }
            if (this.projectDirectoryInput) this.projectDirectoryInput.nativeElement.value = trimmed;
            this.onProjectPathInput(trimmed, true);
        } catch (error) {
            this.error = error instanceof Error ? error.message.split('\n')[0] : this.i18n.text('无法读取目录。', 'Unable to read folder.');
        } finally {
            this.pickingDirectory = false;
            this.cdr.markForCheck();
        }
    }

    dismissProjectDialog(event: MouseEvent): void {
        if (this.busy || this.pickingDirectory) return;
        const dialog = this.projectDialog.nativeElement;
        if (event.target !== dialog) return;
        const bounds = dialog.getBoundingClientRect();
        if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) {
            dialog.close();
        }
    }

    onProjectDialogClose(): void {
        this.pickingDirectory = false;
        this.preflightLoading = false;
        this.error = '';
        this.discoverSeq++;
        this.preflightSeq++;
        if (this.preflightTimer) {
            clearTimeout(this.preflightTimer);
            this.preflightTimer = undefined;
        }
        this.cdr.markForCheck();
    }

    private locateExistingProject(projectId: string): void {
        if (this.treeQuery.trim()) this.treeQuery = '';
        this.workspace.folded.delete(projectId);
        this.workspace.unfolded.add(projectId);
        this.cdr.markForCheck();
        setTimeout(() => {
            const el = this.treeEl?.nativeElement.querySelector(`[data-project-id="${projectId}"]`);
            el?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }, 0);
    }

    async saveProject(event: SubmitEvent): Promise<void> {
        event.preventDefault();
        if (!this.canSubmitProject || !this.preflight) return;
        const dialog = this.projectDialog.nativeElement;
        if (this.preflight.status === 'duplicate' && this.preflight.existingProjectId) {
            const targetId = this.preflight.existingProjectId;
            if (dialog.isConnected && dialog.open) dialog.close();
            this.locateExistingProject(targetId);
            return;
        }
        const path = this.preflight.normalizedPath || this.projectPath.trim();
        if (!path) return;
        this.busy = true;
        this.error = '';
        this.cdr.markForCheck();
        try {
            this.rememberProjectEnv(this.projectDistro);
            const added = await this.workspace.addFolder(path, this.projectDistro, this.projectAlias);
            if (dialog.isConnected && dialog.open) dialog.close();
            this.locateExistingProject(added.id);
        } catch (error) {
            this.error = error instanceof Error ? error.message.split('\n')[0] : this.i18n.text('无法添加目录。', 'Unable to add directory.');
        } finally {
            this.busy = false;
            this.cdr.markForCheck();
        }
    }

    private setProjectCliOptions(available: readonly string[], distro: string | undefined): void {
        this.hasDetectedProjectClis = available.length > 0;
        this.cliOptions = supportedCli.filter(cli => available.includes(cli.executable) && this.workspace.isCliVisible(cli.executable, distro));
    }

    private async loadProjectClis(project: Project, menu: HTMLElement, anchor: HTMLElement, pointer?: MouseEvent): Promise<void> {
        this.project = project;
        const cached = this.workspace.cachedCli(project.distro);
        this.setProjectCliOptions(cached ?? [], project.distro);
        this.detecting = cached === undefined;
        this.cliProbeFailed = false;
        if (!menu.isConnected) return;
        try { if (!menu.matches(':popover-open')) menu.showPopover(); } catch { return; }
        this.placeMenu(menu, anchor, pointer);
        if (cached === undefined) {
            try {
                const available = await this.workspace.availableCli(project.distro);
                if (this.project !== project || !menu.isConnected || !menu.matches(':popover-open')) return;
                this.setProjectCliOptions(available, project.distro);
            } catch {
                if (this.project !== project || !menu.isConnected || !menu.matches(':popover-open')) return;
                this.cliProbeFailed = true;
            }
            this.detecting = false;
        }
        setTimeout(() => {
            if (this.project === project && menu.isConnected && menu.matches(':popover-open')) this.placeMenu(menu, anchor, pointer);
        });
    }

    private placeMenu(menu: HTMLElement, anchor: HTMLElement, pointer?: MouseEvent): void {
        const box = anchor.getBoundingClientRect();
        const x = pointer?.clientX ?? box.left;
        const y = pointer?.clientY ?? box.bottom + 4;
        menu.style.top = `${Math.max(8, Math.min(y, window.innerHeight - menu.offsetHeight - 8))}px`;
        menu.style.left = `${Math.max(8, Math.min(x, window.innerWidth - menu.offsetWidth - 8))}px`;
    }

    openActions(event: MouseEvent | KeyboardEvent, project: Project, session?: Task | HistoryEntry, group?: { executable?: string; name: string }): void {
        event.preventDefault();
        event.stopPropagation();
        const menu = this.actionsMenu.nativeElement;
        if (!menu.isConnected) return;
        const anchor = event.currentTarget as HTMLElement;
        const pointer = event instanceof MouseEvent && event.type === 'contextmenu' && (event.clientX || event.clientY) ? event : undefined;
        this.actionProject = project;
        this.actionSession = session;
        this.actionGroup = group;
        this.actionAnchor = anchor;
        this.folderError = '';
        if (!group && !session) {
            void this.loadProjectClis(project, menu, anchor, pointer);
            return;
        }
        try { if (!menu.matches(':popover-open')) menu.showPopover(); } catch { return; }
        this.placeMenu(menu, anchor, pointer);
        setTimeout(() => {
            if (this.actionAnchor === anchor && menu.isConnected && menu.matches(':popover-open')) this.placeMenu(menu, anchor, pointer);
        });
    }

    focusActions(): void {
        if (this.actionsMenu.nativeElement.matches(':popover-open')) this.actionsMenu.nativeElement.querySelector('button')?.focus();
    }

    startGroup(): void {
        if (!this.actionProject || !this.actionGroup) return;
        const { executable, name } = this.actionGroup;
        const command = executable ? { executable, args: [] } : terminalCommand(this.actionProject);
        this.actionsMenu.nativeElement.hidePopover();
        this.startCommand(this.actionProject, name, command);
    }

    searchProjectSessions(cli?: string): void {
        if (!this.actionProject) return;
        const project = this.actionProject;
        this.actionsMenu.nativeElement.hidePopover();
        this.navigation.open('search', undefined, project, cli);
    }

    async openProjectShellFromAction(): Promise<void> {
        const project = this.actionProject;
        if (!project) return;
        this.actionsMenu.nativeElement.hidePopover();
        this.folderError = '';
        try {
            await this.workspace.openProjectShell(project);
        } catch (error) {
            this.folderError = error instanceof Error ? error.message.split('\n')[0] : this.i18n.text('无法打开 Shell 控制台。', 'Unable to open shell console.');
            this.cdr.markForCheck();
        }
    }

    async openProjectFolderFromAction(): Promise<void> {
        const project = this.actionProject;
        if (!project) return;
        this.actionsMenu.nativeElement.hidePopover();
        this.folderError = '';
        try {
            await this.workspace.openProjectFolder(project);
        } catch (error) {
            this.folderError = error instanceof Error ? error.message.split('\n')[0] : this.i18n.text('无法打开项目文件夹。', 'Unable to open project folder.');
            this.cdr.markForCheck();
        }
    }

    openSessionAction(): void {
        if (!this.actionProject || !this.actionSession) return;
        this.actionsMenu.nativeElement.hidePopover();
        if ('scope' in this.actionSession) void this.resumeRecent(this.actionSession, this.actionProject);
        else this.activateSession(this.actionSession);
    }

    openRenameAction(): void {
        if (!this.actionProject || !this.actionSession) return;
        const dialog = this.renameDialog.nativeElement;
        if (this.actionsMenu.nativeElement.matches(':popover-open')) this.actionsMenu.nativeElement.hidePopover();
        this.renameProject = this.actionProject;
        this.renameTarget = this.actionSession;
        this.renameValue = 'name' in this.actionSession ? this.actionSession.name : this.actionSession.title;
        const exec = 'executable' in this.actionSession ? this.actionSession.executable : (this.actionSession.cli?.executable ?? 'codex');
        const brand = cliBrand(exec);
        const cliName = brand?.name ?? exec;
        this.renameCliIcon = brand?.source ?? '';
        this.renameSubtitle = `${cliName} · ${this.actionProject.name}`;
        this.renameCanReset = this.workspace.hasCustomSessionTitle(this.actionSession);
        this.renameError = '';
        if (!dialog.isConnected) return;
        try { if (!dialog.open) dialog.showModal(); } catch { return; }
        setTimeout(() => {
            const input = this.renameInput?.nativeElement;
            if (!input) return;
            input.focus();
            input.select();
        });
    }

    saveRename(event: SubmitEvent): void {
        event.preventDefault();
        if (!this.renameProject || !this.renameTarget) return;
        const next = this.renameValue.trim();
        if (!next) return;
        try {
            if (this.workspace.renameSession(this.renameProject, this.renameTarget, next)) {
                this.renameDialog.nativeElement.close();
            }
        } catch {
            this.renameError = this.i18n.text('无法保存会话名称。', 'Unable to save session name.');
        }
    }

    resetRename(): void {
        if (!this.renameProject || !this.renameTarget) return;
        try {
            this.workspace.resetSessionTitle(this.renameProject, this.renameTarget);
            this.renameDialog.nativeElement.close();
        } catch {
            this.renameError = this.i18n.text('无法恢复默认名称。', 'Unable to reset session name.');
        }
    }

    dismissRenameDialog(event: MouseEvent): void {
        if (event.target === this.renameDialog.nativeElement) this.renameDialog.nativeElement.close();
    }

    clearRenameInput(): void {
        this.renameValue = '';
        this.renameError = '';
        const input = this.renameInput?.nativeElement;
        if (input) {
            input.value = '';
            input.focus();
        }
    }

    onRenameDialogClose(): void {
        this.renameTarget = undefined;
        this.renameProject = undefined;
        this.renameCliIcon = '';
        this.renameError = '';
    }

    removeAction(): void {
        if (!this.actionProject) return;
        try {
            if (this.actionSession) this.workspace.removeSession(this.actionProject, this.actionSession);
            else this.workspace.removeProject(this.actionProject);
            this.actionsMenu.nativeElement.hidePopover();
            this.addButton.nativeElement.focus();
        } catch { this.folderError = this.i18n.text('无法保存工作台移除记录。', 'Unable to save removed record.'); }
    }

    get canViewPrompts(): boolean {
        return Boolean(this.actionSession && ('scope' in this.actionSession || this.actionSession.codex || this.actionSession.cliSession || 'status' in this.actionSession));
    }

    viewPrompts(): void {
        this.actionsMenu.nativeElement.hidePopover();
        this.navigation.open('history', this.actionSession);
    }

    viewUsage(): void {
        this.actionsMenu.nativeElement.hidePopover();
        this.navigation.open('usage', this.actionSession);
    }

    launchCliFromAction(cli: typeof supportedCli[number]): void {
        const project = this.actionProject;
        if (!project) return;
        this.actionsMenu.nativeElement.hidePopover();
        this.startCommand(project, cli.name, { executable: cli.executable, args: [] });
    }

    private startCommand(project: Project, name: string, command: ReturnType<typeof terminalCommand>): void {
        const codex = command.executable === 'codex' ? { accountId: this.workspace.codex.preferred(project.distro) } : undefined;
        void this.workspace.createTask(project, name, command, codex);
    }

    openCustom(): void {
        const project = this.project;
        if (!project) return;
        const dialog = this.taskDialog.nativeElement;
        if (this.actionsMenu.nativeElement.matches(':popover-open')) this.actionsMenu.nativeElement.hidePopover();
        this.accountMenuOpen = false;
        this.error = '';
        this.accountId = this.workspace.codex.preferred(project.distro);
        dialog.querySelector('form')?.reset();
        if (!dialog.isConnected) return;
        try { if (!dialog.open) dialog.showModal(); } catch {}
    }

    openCustomFromAction(): void {
        this.project = this.actionProject;
        this.openCustom();
    }

    toggleAccountMenu(trigger: HTMLElement, event: MouseEvent): void {
        event.stopPropagation();
        if (this.accountMenuOpen) {
            this.accountMenuOpen = false;
            return;
        }
        const rect = trigger.getBoundingClientRect();
        this.accountMenuWidth = Math.max(rect.width, 200);
        this.accountMenuLeft = Math.min(Math.max(8, rect.left), window.innerWidth - this.accountMenuWidth - 8);
        this.accountMenuTop = rect.bottom + 5;
        this.accountMenuOpen = true;
    }

    selectAccount(accountId: string): void {
        this.accountId = accountId;
        this.accountMenuOpen = false;
    }

    saveTask(event: SubmitEvent, name: string): void {
        event.preventDefault();
        const project = this.project;
        if (!project) return;
        this.taskDialog.nativeElement.close();
        const codex = { accountId: this.accountId };
        void this.workspace.createTask(project, name.trim() || 'Codex', { executable: 'codex', args: [] }, codex);
    }

    isProjectFolded(project: Project, index: number): boolean {
        if (this.treeQuery.trim()) return false;
        if (this.workspace.folded.has(project.id)) return true;
        if (this.workspace.unfolded.has(project.id)) return false;
        return index >= 3;
    }

    toggle(project: Project, index: number): void {
        if (this.isProjectFolded(project, index)) {
            this.workspace.folded.delete(project.id);
            this.workspace.unfolded.add(project.id);
            void this.workspace.refreshProjectGit(project, 10_000);
        } else {
            this.workspace.unfolded.delete(project.id);
            this.workspace.folded.add(project.id);
        }
    }

    beginResize(event: PointerEvent): void {
        if (event.button === 0) (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    }

    resize(event: PointerEvent): void {
        if ((event.currentTarget as HTMLElement).hasPointerCapture(event.pointerId)) this.setWidth(event.clientX);
    }

    resizeBy(delta: number, event: Event): void {
        event.preventDefault();
        this.setWidth(this.width + delta);
    }

    private initialWidth(): number {
        try {
            const raw = Number(localStorage.getItem('tabby-oneai.sidebar.width.v1') ?? '');
            if (Number.isFinite(raw) && raw > 0) return Math.min(420, Math.max(210, Math.round(raw)));
        } catch {}
        return 252;
    }

    private setWidth(width: number): void {
        this.width = Math.min(420, Math.max(210, Math.round(width)));
        try { localStorage.setItem('tabby-oneai.sidebar.width.v1', String(this.width)); } catch {}
    }
}

@Component({
    selector: 'oneai-status',
    styles: [theme, `
        :host { display:block; flex:none; min-width:0; background:var(--oneai-surface) }
        .bar-wrap { container-type:inline-size; min-width:0 }
        .bar { display:flex; align-items:center; justify-content:space-between; padding:0 10px 0 12px; gap:8px; height:36px; min-height:36px;
            box-sizing:border-box; border-bottom:1px solid var(--oneai-line); min-width:0 }
        .status-left { display:flex; align-items:center; gap:8px; min-width:0; flex:1 1 auto; overflow:hidden; }
        .sb-status-pill { display:inline-flex; align-items:center; gap:6px; height:22px; padding:0 9px; border-radius:999px; flex:none;
            background:color-mix(in srgb,currentColor 11%,var(--oneai-surface));
            border:1px solid color-mix(in srgb,currentColor 28%,var(--oneai-line));
            font-size:var(--oneai-size-caption); font-weight:600; white-space:nowrap; }
        .sb-status-pill img { width:13px; height:13px; flex:none; }
        .sb-status-pill .sb-cli-label { color:var(--palette-fg,var(--theme-fg,#e5edf5)); }
        .sb-status-pill .sb-dot-sep { color:var(--palette-fg,var(--theme-fg,#e5edf5)); opacity:.42; font-weight:400; }
        .sb-status-pill .sb-state-text { font-weight:600; }
        .sb-status-pill .sb-tps { font:600 var(--oneai-size-small)/1 var(--oneai-mono-font,Consolas,monospace); font-variant-numeric:tabular-nums;
            color:var(--palette-fg-muted,var(--theme-fg,#e5edf5)); opacity:.9; flex:none; }
        .sb-crumb { display:inline-flex; align-items:center; gap:5px; min-width:0; overflow:hidden;
            font-size:var(--oneai-size-caption); color:var(--palette-fg-subtle,inherit); white-space:nowrap; }
        .origin-project { color:var(--palette-fg-muted,inherit); opacity:.88; max-width:14em; }
        .origin-sep { opacity:.38; flex:none; }
        .origin-runtime { flex:none; font-family:var(--oneai-mono-font,Consolas,monospace); font-size:var(--oneai-size-small); font-weight:600; }
        .origin-runtime.wsl { color:var(--oneai-accent); }
        .hint { flex:0 1 auto; min-width:0; font-size:var(--oneai-size-caption) }

        .metrics { margin-inline-start:auto; display:flex; gap:2px; align-items:center; flex:none;
            font:var(--oneai-size-caption) var(--oneai-mono-font,Consolas,monospace); font-variant-numeric:tabular-nums; white-space:nowrap; }
        .sb-item { display:inline-flex; align-items:center; gap:5px; height:22px; min-height:22px; padding:0 6px; border-radius:5px;
            flex:none; background:transparent; border:0; font-variant-numeric:tabular-nums; }
        button.sb-item:hover { background:var(--palette-hover,color-mix(in srgb,currentColor 8%,transparent)); }
        button.sb-item.quota[aria-expanded="true"] { background:var(--oneai-active); }
        .sb-sep { width:1px; height:11px; background:var(--oneai-line); margin:0 3px; flex:none; }
        .sb-inline-dot { opacity:.32; margin:0 2px; flex:none; }
        .pool-tag { font-size:9.5px; font-weight:700; padding:1px 4px; border-radius:4px; line-height:1.1;
            color:var(--oneai-accent); background:color-mix(in srgb,var(--oneai-accent) 16%,transparent); }
        .metric-label,.reset-in { color:inherit; opacity:.62; font-size:var(--oneai-size-small); }
        .sb-item strong { font-weight:600; }
        .token strong { color:var(--oneai-purple); }
        .context-val { color:var(--oneai-accent); }
        .context-val.warn { color:var(--oneai-amber); }
        .context-val.danger { color:var(--oneai-red); }
        .model { max-width:136px; }
        .effort-chip { font-size:10px; font-weight:600; padding:0 4.5px; border-radius:4px; line-height:16px;
            background:color-mix(in srgb,var(--oneai-amber) 13%,transparent); color:var(--oneai-amber); flex:none; }
        .mini-bar { width:28px; height:5px; border-radius:99px; background:color-mix(in srgb,currentColor 7%,transparent);
            border:1px solid color-mix(in srgb,currentColor 22%,transparent); overflow:hidden; flex:none; box-sizing:border-box; display:inline-flex; }
        .mini-bar-fill { display:block; height:100%; border-radius:99px; background:var(--oneai-accent); transition:width .24s ease,background-color .2s ease; }
        .mini-bar-fill.safe { background:var(--oneai-green); }
        .mini-bar-fill.starting,.mini-bar-fill.warn { background:var(--oneai-amber); }
        .mini-bar-fill.failed,.mini-bar-fill.danger { background:var(--oneai-red); }
        .mini-bar-fill.quiet { background:var(--palette-fg-faint,currentColor); opacity:.45; }
        .metric-actions { display:inline-flex; align-items:center; gap:2px; margin-inline-start:3px; padding-inline-start:6px; border-inline-start:1px solid var(--oneai-line); }
        .metrics .action-btn { display:inline-flex; align-items:center; justify-content:center; gap:4px; height:22px; min-height:22px;
            min-width:24px; padding:0 5px; border-radius:5px; color:var(--palette-fg-subtle,inherit); font-size:var(--oneai-size-caption); }
        .metrics .action-btn:hover:not(:disabled) { color:var(--oneai-accent); background:var(--oneai-active); }
        .action-count-inline { font:700 var(--oneai-size-small)/1 var(--oneai-mono-font,Consolas,monospace); font-variant-numeric:tabular-nums;
            color:var(--palette-fg-muted,inherit); }
        .metrics .action-btn:hover .action-count-inline { color:var(--oneai-accent); }

        /* 顶部额度与上下文摘要悬浮小弹窗 */
        .quota-popover { position:fixed; z-index:110; width:min(440px,calc(100vw - 24px)); border-radius:12px;
            background-color:var(--oneai-opaque-base,light-dark(#f4f7fb,#1c1e2a));
            background-image:linear-gradient(var(--oneai-surface),var(--oneai-surface));
            border:1px solid var(--palette-line-strong,var(--oneai-line));
            box-shadow:0 18px 48px #0008, 0 0 0 1px color-mix(in srgb,currentColor 4%,transparent);
            color:inherit; font-family:var(--oneai-interface-font,inherit); overflow:hidden; }
        .qp-head { display:flex; align-items:center; justify-content:space-between; gap:8px; padding:10px 14px;
            border-bottom:1px solid var(--oneai-line); background:var(--palette-panel,color-mix(in srgb,currentColor 3%,transparent)); }
        .qp-title { display:flex; align-items:center; gap:7px; min-width:0; white-space:nowrap; }
        .qp-title strong { font-size:var(--oneai-size-body); font-weight:600; white-space:nowrap; }
        .qp-meta { font-size:var(--oneai-size-small); opacity:.68; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
        .qp-head-actions { display:flex; align-items:center; gap:4px; flex:none; }
        .qp-icon-btn { width:24px; height:24px; min-height:24px; padding:0; border-radius:6px; display:grid; place-items:center;
            color:var(--palette-fg-subtle,inherit); border:1px solid transparent; }
        .qp-icon-btn:hover:not(:disabled) { color:var(--oneai-accent); border-color:var(--oneai-line);
            background:var(--palette-hover,color-mix(in srgb,currentColor 8%,transparent)); }
        .qp-body { padding:11px 14px; display:grid; gap:10px; max-height:min(72vh,540px); overflow-y:auto; }
        .qp-account { display:flex; align-items:center; justify-content:space-between; gap:10px; padding:7px 10px; border-radius:9px;
            background:color-mix(in srgb,var(--oneai-accent) 8%,var(--palette-elevated,transparent));
            border:1px solid color-mix(in srgb,var(--oneai-accent) 26%,var(--oneai-line)); font-size:var(--oneai-size-caption);
            flex-wrap:nowrap; min-width:0; }
        .qp-account-left { display:inline-flex; align-items:center; gap:6px; min-width:0; white-space:nowrap; }
        .qp-account-left i { color:var(--oneai-accent); flex:none; }
        .qp-account-left strong { font-weight:600; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
        .qp-account-right { display:inline-flex; align-items:center; gap:6px; flex:none; white-space:nowrap; }
        .qp-plan-pill { font:600 10px/1.2 var(--oneai-mono-font,Consolas,monospace); padding:1.5px 6px; border-radius:999px;
            color:var(--oneai-accent); background:color-mix(in srgb,var(--oneai-accent) 16%,transparent);
            border:1px solid color-mix(in srgb,var(--oneai-accent) 34%,transparent); white-space:nowrap; }
        .qp-used { font-size:var(--oneai-size-small); opacity:.68; white-space:nowrap; }
        .qp-section { display:grid; gap:7px; padding:9px 11px; border-radius:9px;
            background:var(--palette-elevated,color-mix(in srgb,currentColor 4%,transparent));
            border:1px solid var(--oneai-line); min-width:0; }
        .qp-section-head { display:flex; align-items:center; justify-content:space-between; gap:8px; font-size:var(--oneai-size-caption);
            flex-wrap:nowrap; min-width:0; }
        .qp-section-head strong { font-weight:600; display:inline-flex; align-items:center; gap:6px; white-space:nowrap; min-width:0; }
        .qp-badge { font-size:9.5px; font-weight:600; padding:1px 5px; border-radius:999px; white-space:nowrap; flex:none;
            color:var(--oneai-accent); background:color-mix(in srgb,var(--oneai-accent) 16%,transparent);
            border:1px solid color-mix(in srgb,var(--oneai-accent) 34%,transparent); }
        .qp-window { display:grid; gap:4px; min-width:0; }
        .qp-window-top { display:flex; align-items:baseline; justify-content:space-between; gap:10px; flex-wrap:nowrap; min-width:0;
            font:var(--oneai-size-caption) var(--oneai-mono-font,Consolas,monospace); font-variant-numeric:tabular-nums; }
        .qp-window-left { display:inline-flex; align-items:baseline; gap:7px; white-space:nowrap; flex:none; }
        .qp-window-left strong { white-space:nowrap; }
        .qp-window-label { opacity:.74; white-space:nowrap; }
        .qp-window-reset { font-size:var(--oneai-size-small); opacity:.68; white-space:nowrap; min-width:0; overflow:hidden; text-overflow:ellipsis; text-align:end; }
        .qp-bar { height:6px; border-radius:999px; background:color-mix(in srgb,currentColor 7%,transparent);
            border:1px solid color-mix(in srgb,currentColor 18%,transparent); overflow:hidden; box-sizing:border-box; }
        .qp-bar-fill { display:block; height:100%; border-radius:999px; transition:width .24s ease; }
        .qp-bar-fill.safe { background:var(--oneai-green); }
        .qp-bar-fill.warn { background:var(--oneai-amber); }
        .qp-bar-fill.danger { background:var(--oneai-red); }
        .qp-bar-fill.quiet { background:var(--palette-fg-faint,currentColor); opacity:.45; }
        .qp-bar-fill.ctx { background:var(--oneai-accent); }
        .qp-bar-fill.ctx.warn { background:var(--oneai-amber); }
        .qp-bar-fill.ctx.danger { background:var(--oneai-red); }
        .qp-kv-grid { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:6px 12px; }
        .qp-kv { display:grid; gap:1px; min-width:0; }
        .qp-kv span { font-size:var(--oneai-size-small); opacity:.66; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
        .qp-kv strong { font:600 var(--oneai-size-caption) var(--oneai-mono-font,Consolas,monospace); font-variant-numeric:tabular-nums;
            overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
        .qp-foot { display:flex; align-items:center; justify-content:space-between; gap:8px; padding:8px 14px;
            border-top:1px solid var(--oneai-line); background:var(--palette-panel,color-mix(in srgb,currentColor 3%,transparent)); }
        .qp-foot-msg { font-size:var(--oneai-size-small); opacity:.72; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
        .qp-foot-btn { padding:3px 9px; min-height:24px; border-radius:6px; font-size:var(--oneai-size-caption); font-weight:600;
            color:var(--oneai-accent); border:1px solid color-mix(in srgb,var(--oneai-accent) 42%,var(--oneai-line));
            background:color-mix(in srgb,var(--oneai-accent) 12%,transparent); flex:none; white-space:nowrap; }
        .qp-foot-btn:hover { background:color-mix(in srgb,var(--oneai-accent) 22%,transparent); }
        @keyframes qp-spin { from { transform:rotate(0deg); } to { transform:rotate(360deg); } }
        .qp-spinning { animation:qp-spin .85s linear infinite; }

        @container (max-width:74em) { .metrics .reset-in { display:none } }
        @container (max-width:58em) { .sb-crumb { display:none } }
        @container (max-width:46em) { .metrics .model-group, .metrics .sep-model { display:none } }
        @container (max-width:34em) { .metrics .token, .metrics .sep-token { display:none } .bar { gap:5px; padding-inline:8px } }
        @container (max-width:26em) { .metrics .aux { display:none } }
    `],
    template: `
        <div class="bar-wrap"><div class="bar" [attr.aria-label]="i18n.text('任务状态栏', 'Task status bar')">
            <ng-container *ngIf="workspace.selected as task; else nativeShellBar">
                <div class="status-left">
                    <span class="sb-status-pill" [ngClass]="statusDisplay(task)" [title]="statusPillTitle(task)">
                        <span *ngIf="isRunningTask(task); else statusStaticDot" class="state-spinner" [ngClass]="statusDisplay(task)" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></span>
                        <ng-template #statusStaticDot><span class="dot" [ngClass]="statusDisplay(task)" aria-hidden="true"></span></ng-template>
                        <img *ngIf="cliBrand(task.executable) as cli" width="13" height="13" [src]="cli.source" [alt]="cli.name">
                        <span class="sb-cli-label">{{ cliBrand(task.executable)?.name || task.executable }}</span>
                        <span class="sb-dot-sep" aria-hidden="true">·</span>
                        <span class="sb-state-text">{{ taskStatusLabel(task) }}</span>
                        <ng-container *ngIf="liveTpsLabel(task) as tps">
                            <span class="sb-dot-sep" aria-hidden="true">·</span>
                            <span class="sb-tps">{{ tps }}</span>
                        </ng-container>
                    </span>
                    <span class="sb-crumb" *ngIf="workspace.projectFor(task) as project" [title]="(task.directory || project.directory) + ' · ' + environment(project)">
                        <span class="origin-project ellipsis">{{ project.name }}</span>
                        <span class="origin-sep">/</span>
                        <span class="origin-runtime" [class.wsl]="project.distro">{{ project.distro ? (hasMultipleDistros ? 'WSL · ' + project.distro : 'WSL') : 'PS7' }}</span>
                    </span>
                    <span class="hint error ellipsis" *ngIf="task.error" [title]="task.error">{{ task.error }}</span>
                </div>
                <div *ngIf="hasAnyMetric(task) || hasMetricActions(task)" class="metrics" aria-label="Session metrics">
                    <button *ngIf="hasTokens(task)" type="button" class="sb-item token" [title]="i18n.text('会话累计 Token · 点击查看用量统计', 'Session Tokens · Click to view usage')" (click)="navigation.open('usage', task)">
                        <span class="metric-label">Tok</span><strong>{{ tokens(task) }}</strong>
                    </button>
                    <span *ngIf="hasTokens(task) && (hasQuota(task) || hasModel(task) || hasContext(task))" class="sb-sep sep-token" aria-hidden="true"></span>
                    <button *ngIf="hasQuota(task)" type="button" class="sb-item quota"
                        [attr.aria-expanded]="quotaOpen" [title]="quotaButtonTitle(task)"
                        (click)="toggleQuotaPopover($event, task)">
                        <span *ngIf="quotaPoolBadge(task.detail?.quota) as poolTag" class="pool-tag">{{ poolTag }}</span>
                        <ng-container *ngIf="hasQuotaWindow(task.detail?.quota, 'fiveHour')">
                            <span class="metric-label">5h</span>
                            <span class="mini-bar" aria-hidden="true"><span class="mini-bar-fill" [ngClass]="tone(task.detail?.quota,'fiveHour')" [style.width.%]="remainingPercentNum(task.detail?.quota,'fiveHour')"></span></span>
                            <strong [class]="tone(task.detail?.quota,'fiveHour')">{{ percentage(task.detail?.quota,'fiveHour') }}</strong>
                            <span class="reset-in" *ngIf="compactResetIn(task.detail?.quota,'fiveHour', task.refreshing) as reset">{{ reset }}</span>
                        </ng-container>
                        <span *ngIf="hasQuotaWindow(task.detail?.quota, 'fiveHour') && hasQuotaWindow(task.detail?.quota, 'weekly')" class="sb-inline-dot" aria-hidden="true">·</span>
                        <ng-container *ngIf="hasQuotaWindow(task.detail?.quota, 'weekly')">
                            <span class="metric-label">7d</span>
                            <span class="mini-bar" aria-hidden="true"><span class="mini-bar-fill" [ngClass]="tone(task.detail?.quota,'weekly')" [style.width.%]="remainingPercentNum(task.detail?.quota,'weekly')"></span></span>
                            <strong [class]="tone(task.detail?.quota,'weekly')">{{ percentage(task.detail?.quota,'weekly') }}</strong>
                            <span class="reset-in" *ngIf="compactResetIn(task.detail?.quota,'weekly', task.refreshing) as reset">{{ reset }}</span>
                        </ng-container>
                    </button>
                    <span *ngIf="hasQuota(task) && (hasModel(task) || hasContext(task))" class="sb-sep sep-model" aria-hidden="true"></span>
                    <span *ngIf="hasModel(task)" class="sb-item model-group" [title]="task.detail?.model + (task.detail?.effort ? ' · ' + task.detail?.effort : '')">
                        <strong class="model ellipsis">{{ task.detail?.model }}</strong>
                        <span *ngIf="task.detail?.effort" class="effort-chip" title="Reasoning effort">{{ task.detail?.effort }}</span>
                    </span>
                    <span *ngIf="hasModel(task) && hasContext(task)" class="sb-sep sep-model" aria-hidden="true"></span>
                    <span *ngIf="hasContext(task)" class="sb-item" [title]="contextTitle(task)">
                        <span class="metric-label">Ctx</span>
                        <span *ngIf="contextPercent(task) !== undefined" class="mini-bar" aria-hidden="true">
                            <span class="mini-bar-fill" [ngClass]="contextTone(task)" [style.width.%]="contextPercent(task)"></span>
                        </span>
                        <strong class="context-val" [ngClass]="contextTone(task)">{{ contextUsage(task) }}</strong>
                    </span>
                    <span class="metric-actions" *ngIf="hasMetricActions(task)">
                        <button *ngIf="task.codex" type="button" class="action-btn" [disabled]="task.refreshing" [title]="task.refreshMessage || i18n.text('刷新账号额度', 'Refresh quota')" [attr.aria-label]="i18n.text('刷新账号额度', 'Refresh quota')" (click)="workspace.refreshQuota(task)"><i class="fas fa-sync-alt" [class.qp-spinning]="task.refreshing" aria-hidden="true"></i></button>
                        <button *ngIf="supportsUsage(task)" type="button" class="action-btn aux" [title]="i18n.text('项目用量统计', 'Project usage analytics')" [attr.aria-label]="i18n.text('打开项目用量统计', 'Open project usage analytics')" (click)="navigation.open('usage', undefined, workspace.projectFor(task))"><i class="fas fa-chart-bar" aria-hidden="true"></i></button>
                        <button type="button" class="action-btn aux history-btn" [title]="promptHistoryTitle(task)" [attr.aria-label]="promptHistoryTitle(task)" (click)="navigation.open('history', task)"><i class="fas fa-history" aria-hidden="true"></i><span *ngIf="promptCount(task) as count" class="action-count-inline">{{ count > 99 ? '99+' : count }}</span></button>
                    </span>
                </div>
            </ng-container>
            <ng-template #nativeShellBar>
                <div class="status-left" *ngIf="nativeContext as native">
                    <span class="sb-status-pill ready" [title]="native.tooltip">
                        <span class="dot ready" aria-hidden="true"></span>
                        <span class="sb-cli-label">{{ native.kind }}</span>
                        <span class="sb-dot-sep" aria-hidden="true">·</span>
                        <span class="sb-state-text">Ready</span>
                    </span>
                    <span class="sb-crumb" *ngIf="native.project as project; else nativeDetailCrumb" [title]="native.tooltip">
                        <span class="origin-project ellipsis">{{ project.name }}</span>
                        <span class="origin-sep">/</span>
                        <span class="origin-runtime" [class.wsl]="project.distro || native.isWsl">{{ native.runtimeTag || (project.distro ? (hasMultipleDistros ? 'WSL · ' + project.distro : 'WSL') : 'PS7') }}</span>
                    </span>
                    <ng-template #nativeDetailCrumb>
                        <span class="sb-crumb" *ngIf="native.detail as detail" [title]="native.tooltip">
                            <span class="origin-project ellipsis">{{ detail }}</span>
                        </span>
                    </ng-template>
                </div>
            </ng-template>
        </div></div>
        <div *ngIf="quotaOpen && workspace.selected as task" class="quota-popover" role="dialog"
            [attr.aria-label]="i18n.text('额度与用量摘要', 'Quota and Usage Summary')"
            [style.left.px]="quotaLeft" [style.top.px]="quotaTop ?? null" [style.bottom.px]="quotaBottom ?? null" (click)="$event.stopPropagation()">
            <div class="qp-head">
                <div class="qp-title">
                    <img *ngIf="cliBrand(task.executable) as cli" width="15" height="15" [src]="cli.source" [alt]="cli.name">
                    <strong>{{ cliBrand(task.executable)?.name || task.executable }}</strong>
                    <span class="qp-meta">{{ quotaSourceText(task) }} · {{ quotaUpdatedAgo(task.detail?.quota) }}</span>
                </div>
                <div class="qp-head-actions">
                    <button *ngIf="canRefreshQuota(task)" type="button" class="qp-icon-btn" [disabled]="task.refreshing"
                        [title]="i18n.text('立即刷新额度', 'Refresh quota now')" [attr.aria-label]="i18n.text('刷新额度', 'Refresh quota')"
                        (click)="workspace.refreshQuota(task)">
                        <i class="fas fa-sync-alt" [class.qp-spinning]="task.refreshing" aria-hidden="true"></i>
                    </button>
                    <button type="button" class="qp-icon-btn" [attr.aria-label]="i18n.text('关闭', 'Close')" (click)="closeQuotaPopover()">×</button>
                </div>
            </div>
            <div class="qp-body">
                <div *ngIf="quotaAccountSummary(task) as acct" class="qp-account">
                    <span class="qp-account-left">
                        <i class="fas fa-user-circle" aria-hidden="true"></i>
                        <strong class="ellipsis" [title]="acct.primary">{{ acct.primary }}</strong>
                        <span *ngIf="acct.alias" class="qp-meta">({{ acct.alias }})</span>
                    </span>
                    <span class="qp-account-right">
                        <span *ngIf="acct.plan" class="qp-plan-pill">{{ acct.plan }}</span>
                        <span *ngIf="acct.credits" class="qp-meta">{{ acct.credits }}</span>
                    </span>
                </div>
                <div *ngFor="let pool of quotaPoolsFor(task); trackBy: byPoolId" class="qp-section">
                    <div class="qp-section-head">
                        <strong>
                            <span>{{ poolDisplayLabel(pool, task) }}</span>
                            <span *ngIf="pool.active && quotaPoolsFor(task).length > 1" class="qp-badge">{{ i18n.text('当前模型', 'Active') }}</span>
                        </strong>
                        <span *ngIf="task.codex && pool.id === 'codex'" class="qp-meta">{{ codexAccountLabel(task) }}</span>
                    </div>
                    <div *ngIf="pool.fiveHour as w5" class="qp-window">
                        <div class="qp-window-top">
                            <span class="qp-window-left">
                                <span class="qp-window-label">{{ i18n.text('5 小时窗口', '5h Window') }}</span>
                                <strong [class]="windowTone(task.detail?.quota, w5, 'fiveHour')">{{ windowRemainingText(task.detail?.quota, w5, 'fiveHour') }}</strong>
                                <span *ngIf="windowUsedText(task.detail?.quota, w5, 'fiveHour') as used" class="qp-used">{{ used }}</span>
                            </span>
                            <span class="qp-window-reset">{{ windowResetDetail(task.detail?.quota, w5, 'fiveHour', task.refreshing) }}</span>
                        </div>
                        <div class="qp-bar">
                            <span class="qp-bar-fill" [ngClass]="windowTone(task.detail?.quota, w5, 'fiveHour')" [style.width.%]="windowPercentNum(task.detail?.quota, w5, 'fiveHour')"></span>
                        </div>
                    </div>
                    <div *ngIf="pool.weekly as w7" class="qp-window">
                        <div class="qp-window-top">
                            <span class="qp-window-left">
                                <span class="qp-window-label">{{ i18n.text('7 天周额度', '7d Weekly') }}</span>
                                <strong [class]="windowTone(task.detail?.quota, w7, 'weekly')">{{ windowRemainingText(task.detail?.quota, w7, 'weekly') }}</strong>
                                <span *ngIf="windowUsedText(task.detail?.quota, w7, 'weekly') as used" class="qp-used">{{ used }}</span>
                            </span>
                            <span class="qp-window-reset">{{ windowResetDetail(task.detail?.quota, w7, 'weekly', task.refreshing) }}</span>
                        </div>
                        <div class="qp-bar">
                            <span class="qp-bar-fill" [ngClass]="windowTone(task.detail?.quota, w7, 'weekly')" [style.width.%]="windowPercentNum(task.detail?.quota, w7, 'weekly')"></span>
                        </div>
                    </div>
                </div>

                <div *ngIf="hasModel(task) || hasContext(task) || hasThroughput(task)" class="qp-section">
                    <div class="qp-section-head">
                        <strong>{{ i18n.text('当前模型与上下文', 'Model & Context') }}</strong>
                        <span class="qp-meta">{{ task.detail?.model }}{{ task.detail?.effort ? ' · ' + task.detail?.effort : '' }}</span>
                    </div>
                    <div *ngIf="hasContext(task)" class="qp-window">
                        <div class="qp-window-top">
                            <span class="qp-window-left">
                                <span class="qp-window-label">{{ i18n.text('上下文占用', 'Context Used') }}</span>
                                <strong class="context-val" [ngClass]="contextTone(task)">{{ contextUsedHeadline(task) }}</strong>
                                <span *ngIf="contextRemainingSub(task) as rem" class="qp-used">{{ rem }}</span>
                            </span>
                            <span class="qp-window-reset">{{ contextExactText(task) }}</span>
                        </div>
                        <div *ngIf="contextPercent(task) !== undefined" class="qp-bar">
                            <span class="qp-bar-fill ctx" [ngClass]="contextTone(task)" [style.width.%]="contextPercent(task)"></span>
                        </div>
                    </div>
                    <div *ngIf="task.detail?.throughput as tp" class="qp-window">
                        <div class="qp-window-top">
                            <span class="qp-window-left">
                                <span class="qp-window-label">{{ i18n.text('生成速度', 'Throughput') }}</span>
                                <strong class="context-val">{{ throughputFullLabel(tp) }}</strong>
                                <span class="qp-used">{{ throughputModeLabel(tp) }}</span>
                            </span>
                            <span *ngIf="throughputDetailText(tp) as tpDetail" class="qp-window-reset">{{ tpDetail }}</span>
                        </div>
                    </div>
                </div>

                <div *ngIf="hasTokenSummary(task)" class="qp-section">
                    <div class="qp-section-head">
                        <strong>{{ i18n.text('Token 消耗概览', 'Token Consumption') }}</strong>
                        <span *ngIf="task.detail?.liveUsage?.costUsd !== undefined" class="qp-meta">\${{ task.detail?.liveUsage?.costUsd | number:'1.2-2' }}</span>
                    </div>
                    <div class="qp-kv-grid">
                        <div *ngFor="let item of tokenBreakdown(task)" class="qp-kv">
                            <span>{{ item.label }}</span>
                            <strong>{{ item.value }}</strong>
                        </div>
                    </div>
                </div>
            </div>
            <div class="qp-foot">
                <span class="qp-foot-msg">{{ task.refreshMessage || i18n.text('数据实时同步，仅供参考', 'Live synced · for reference') }}</span>
                <button type="button" class="qp-foot-btn" (click)="openUsageFromPopover(task)">{{ i18n.text('完整用量统计', 'Full Usage') }}</button>
            </div>
        </div>
    `,
})
export class StatusComponent implements OnInit, OnDestroy {
    showsMetrics(task: Task): boolean {
        const cli = cliBrand(task.executable)?.executable;
        return Boolean(task.codex || cli === 'agy' || cli === 'claude' || cli === 'kimi' || cli === 'grok' || cli === 'pi' || cli === 'opencode' || cli === 'copilot');
    }

    hasTokens(task: Task): boolean {
        return this.showsMetrics(task) && task.detail?.tokens !== undefined;
    }

    hasQuotaWindow(quota: Quota | undefined, key: 'fiveHour' | 'weekly'): boolean {
        return Boolean(quota?.[key]);
    }

    hasQuota(task: Task): boolean {
        return this.showsMetrics(task) && (this.hasQuotaWindow(task.detail?.quota, 'fiveHour') || this.hasQuotaWindow(task.detail?.quota, 'weekly'));
    }

    hasModel(task: Task): boolean {
        return this.showsMetrics(task) && Boolean(task.detail?.model);
    }

    hasContext(task: Task): boolean {
        return this.showsMetrics(task) && this.contextUsage(task) !== '—';
    }

    hasAnyMetric(task: Task): boolean {
        return this.hasTokens(task) || this.hasQuota(task) || this.hasModel(task) || this.hasContext(task);
    }

    supportsUsage(task: Task): boolean {
        return this.showsMetrics(task);
    }

    hasMetricActions(task: Task): boolean {
        return Boolean(task.codex || task.cliSession || this.showsMetrics(task));
    }

    promptCount(task: Task): number {
        const count = task.detail?.promptCount ?? task.promptCount ?? 0;
        return count > 0 ? count : 0;
    }

    promptHistoryTitle(task: Task): string {
        const count = this.promptCount(task);
        if (!count) return this.i18n.text('会话提示词', 'Session prompts');
        return this.i18n.text(`会话提示词（共 ${count} 条）`, `Session prompts (${count})`);
    }

    readonly statusDisplay = statusDisplay;
    readonly taskStatusLabel = taskStatusLabel;
    isRunningTask(task: Task): boolean {
        const state = statusDisplay(task);
        return state === 'working' || state === 'running';
    }

    hasThroughput(task: Task): boolean {
        const tp = task.detail?.throughput;
        return Boolean(tp && Number.isFinite(tp.tps) && tp.tps > 0);
    }

    liveTpsLabel(task: Task): string {
        const tp = task.detail?.throughput;
        if (!tp || !Number.isFinite(tp.tps) || tp.tps <= 0) return '';
        return formatThroughputTps(tp.tps);
    }

    throughputFullLabel(tp: ThroughputMetric): string {
        return `${tp.tps.toFixed(1)} tok/s`;
    }

    throughputModeLabel(tp: ThroughputMetric): string {
        if (tp.mode === 'api') return this.i18n.text('纯 API 耗时', 'API time');
        if (tp.mode === 'stream') return this.i18n.text('实时窗口', 'Live window');
        return this.i18n.text('单步均速', 'Last step');
    }

    throughputDetailText(tp: ThroughputMetric): string {
        if (!tp.outputTokens || !tp.durationMs) return '';
        const sec = tp.durationMs >= 10_000 ? `${Math.round(tp.durationMs / 1000)}s` : `${(tp.durationMs / 1000).toFixed(1)}s`;
        return `${this.format.format(tp.outputTokens)} tok / ${sec}`;
    }

    statusPillTitle(task: Task): string {
        const base = `${cliBrand(task.executable)?.name || task.executable} · ${taskStatusLabel(task)} · ${task.name}`;
        const tp = task.detail?.throughput;
        if (!tp || !Number.isFinite(tp.tps) || tp.tps <= 0) return base;
        return `${base} · ${this.throughputFullLabel(tp)}（${this.throughputModeLabel(tp)}）`;
    }
    readonly cliBrand = cliBrand;
    readonly environment = environment;
    get nativeContext(): NativeTabContext | undefined {
        if (this.workspace.selected) return undefined;
        return resolveNativeTabContext(this.workspace.app.activeTab, this.workspace.projects, this.hasMultipleDistros);
    }

    get hasMultipleDistros(): boolean {
        return new Set(this.workspace.projects.map(item => item.distro).filter(Boolean)).size > 1;
    }
    private readonly format = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
    private langSubscription?: Subscription;
    private activeTabSubscription?: Subscription;
    private activeTitleSubscription?: Subscription;
    private activeFocusSubscription?: Subscription;
    private tickTimer?: ReturnType<typeof setInterval>;
    private onVisibility?: () => void;
    quotaOpen = false;
    quotaLeft = 12;
    quotaTop?: number = 44;
    quotaBottom?: number;
    readonly byPoolId = (_: number, pool: QuotaPool) => pool.id;

    constructor(
        @Inject(WorkspaceService) readonly workspace: WorkspaceService,
        @Inject(WorkbenchNavigation) readonly navigation: WorkbenchNavigation,
        @Inject(WorkbenchI18n) readonly i18n: WorkbenchI18n,
        @Inject(ChangeDetectorRef) private readonly cdr: ChangeDetectorRef,
        @Inject(NgZone) private readonly zone: NgZone,
    ) {}

    ngOnInit(): void {
        this.langSubscription = this.i18n.changed$.subscribe(() => this.cdr.markForCheck());
        const watchPane = (pane: Tab | null | undefined) => {
            this.activeTitleSubscription?.unsubscribe();
            this.activeTitleSubscription = pane?.frontend?.title$?.subscribe(() => this.zone.run(() => this.cdr.markForCheck()));
            this.cdr.markForCheck();
        };
        const watchTab = (tab: Tab | null | undefined) => {
            this.activeFocusSubscription?.unsubscribe();
            this.activeFocusSubscription = tab?.focusChanged$?.subscribe(child => this.zone.run(() => watchPane(child)));
            watchPane(tab?.getFocusedTab?.() ?? tab);
        };
        watchTab(this.workspace.app.activeTab);
        this.activeTabSubscription = this.workspace.app.activeTabChange$.subscribe(tab => this.zone.run(() => watchTab(tab)));
        this.zone.runOutsideAngular(() => {
            this.tickTimer = setInterval(() => {
                if (typeof document !== 'undefined' && document.hidden) return;
                if (this.workspace.selected?.detail?.quota || this.quotaOpen) {
                    this.zone.run(() => this.cdr.markForCheck());
                }
            }, 30000);
            if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
                this.onVisibility = () => {
                    if (!document.hidden && (this.workspace.selected?.detail?.quota || this.quotaOpen)) {
                        this.zone.run(() => this.cdr.markForCheck());
                    }
                };
                document.addEventListener('visibilitychange', this.onVisibility);
            }
        });
    }

    ngOnDestroy(): void {
        this.langSubscription?.unsubscribe();
        this.activeTabSubscription?.unsubscribe();
        this.activeTitleSubscription?.unsubscribe();
        this.activeFocusSubscription?.unsubscribe();
        if (this.tickTimer) clearInterval(this.tickTimer);
        if (this.onVisibility && typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
            document.removeEventListener('visibilitychange', this.onVisibility);
        }
    }

    @HostListener('document:click')
    closeQuotaPopover(): void {
        if (this.quotaOpen) {
            this.quotaOpen = false;
            this.cdr.markForCheck();
        }
    }

    @HostListener('document:keydown.escape')
    onEscapeQuotaPopover(): void {
        this.closeQuotaPopover();
    }

    toggleQuotaPopover(event: MouseEvent, task: Task): void {
        event.stopPropagation();
        if (this.quotaOpen) {
            this.quotaOpen = false;
            return;
        }
        const trigger = event.currentTarget as HTMLElement | null;
        const rect = trigger?.getBoundingClientRect();
        const width = Math.min(440, window.innerWidth - 24);
        this.quotaLeft = rect
            ? Math.max(12, Math.min(rect.right - width, window.innerWidth - width - 12))
            : Math.max(12, window.innerWidth - width - 12);
        const openUp = Boolean(rect && rect.top > window.innerHeight - rect.bottom);
        if (openUp && rect) {
            this.quotaTop = undefined;
            this.quotaBottom = Math.max(12, Math.round(window.innerHeight - rect.top + 8));
        } else {
            this.quotaBottom = undefined;
            this.quotaTop = rect ? Math.min(rect.bottom + 6, window.innerHeight - 120) : 44;
        }
        this.quotaOpen = true;
        if (this.canRefreshQuota(task) && (this.isAnyWindowStale(task.detail?.quota) || (task.codex && !task.detail?.quota?.account?.email))) {
            void this.workspace.refreshQuota(task);
        }
    }

    openUsageFromPopover(task: Task): void {
        this.quotaOpen = false;
        this.navigation.open('usage', task);
    }

    canRefreshQuota(task: Task): boolean {
        return Boolean(task.codex || cliBrand(task.executable)?.executable === 'agy');
    }

    quotaPoolBadge(quota?: Quota): string {
        if (!quota || quota.source !== 'agy') return '';
        if (quota.activePool === '3p') return '3P';
        if (quota.activePool === 'gemini-argon') return 'Argon';
        return '';
    }

    quotaPoolsFor(task: Task): QuotaPool[] {
        const quota = task.detail?.quota;
        if (!quota) return [];
        if (quota.pools?.length) return quota.pools;
        if (quota.fiveHour || quota.weekly) {
            return [{
                id: quota.activePool ?? quota.source,
                label: quota.source === 'agy' ? 'Gemini' : 'Codex',
                active: true,
                fiveHour: quota.fiveHour,
                weekly: quota.weekly,
            }];
        }
        return [];
    }

    poolDisplayLabel(pool: QuotaPool, task: Task): string {
        if (task.codex) return pool.id === 'codex' ? this.i18n.text('Codex 主额度池', 'Codex Quota') : pool.label;
        if (pool.id === 'gemini') return this.i18n.text('Gemini 额度池', 'Gemini Quota');
        if (pool.id === '3p') return this.i18n.text('3P 第三方模型池', '3P Models Quota');
        if (pool.id === 'gemini-argon') return this.i18n.text('Gemini Argon 额度池', 'Gemini Argon Quota');
        return pool.label;
    }

    codexAccountLabel(task: Task): string {
        const accountId = task.codex?.accountId;
        if (!accountId || accountId === defaultAccount) return this.i18n.text('默认账号', 'Default');
        const distro = this.workspace.projectFor(task)?.distro;
        return this.workspace.codex.accounts.find(a => a.id === accountId && a.distro === distro)?.name ?? accountId;
    }

    quotaAccountSummary(task: Task): { primary: string; alias?: string; plan?: string; credits?: string } | undefined {
        const account = task.detail?.quota?.account;
        const email = account?.email?.trim();
        const plan = account?.plan?.trim();
        const workspace = account?.workspace?.trim();
        const credits = account?.creditsBalance ? this.i18n.text(`积分 ${account.creditsBalance}`, `Credits ${account.creditsBalance}`) : undefined;
        if (task.codex) {
            const alias = this.codexAccountLabel(task);
            const primary = email || workspace || alias;
            return {
                primary,
                alias: email && alias !== email ? alias : undefined,
                plan,
                credits,
            };
        }
        if (!email && !plan && !workspace) return undefined;
        return {
            primary: email || workspace || this.i18n.text('已登录账号', 'Signed-in account'),
            alias: email && workspace ? workspace : undefined,
            plan,
            credits,
        };
    }

    quotaSourceText(task: Task): string {
        const source = task.detail?.quota?.source;
        if (source === 'agy') return this.i18n.text('实时桥接', 'Live bridge');
        if (source === 'codex') return this.i18n.text('线上实时', 'Live API');
        if (source === 'local') return this.i18n.text('本地日志', 'Local log');
        return '';
    }

    quotaUpdatedAgo(quota?: Quota): string {
        if (!quota?.updatedAt) return '';
        const sec = Math.max(0, Math.floor((Date.now() - quota.updatedAt) / 1000));
        if (sec < 15) return this.i18n.text('刚刚更新', 'Just now');
        if (sec < 60) return this.i18n.text(`${sec} 秒前`, `${sec}s ago`);
        const min = Math.floor(sec / 60);
        if (min < 60) return this.i18n.text(`${min} 分钟前`, `${min}m ago`);
        const hr = Math.floor(min / 60);
        return this.i18n.text(`${hr} 小时前`, `${hr}h ago`);
    }

    private isFreshWindowObj(quota: Quota | undefined, window: QuotaWindow, key: 'fiveHour' | 'weekly'): boolean {
        const spanMs = (key === 'fiveHour' ? 5 : 168) * 3600000;
        const fallbackExpiry = (quota?.updatedAt ?? 0) + spanMs;
        if (window.remaining === 100) return fallbackExpiry > Date.now();
        const expiry = window.resetsAt ?? fallbackExpiry;
        return expiry > Date.now();
    }

    private isAnyWindowStale(quota?: Quota): boolean {
        if (!quota) return false;
        if (quota.fiveHour && !this.isFreshWindowObj(quota, quota.fiveHour, 'fiveHour')) return true;
        if (quota.weekly && !this.isFreshWindowObj(quota, quota.weekly, 'weekly')) return true;
        for (const pool of quota.pools ?? []) {
            if (pool.fiveHour && !this.isFreshWindowObj(quota, pool.fiveHour, 'fiveHour')) return true;
            if (pool.weekly && !this.isFreshWindowObj(quota, pool.weekly, 'weekly')) return true;
        }
        return false;
    }

    windowPercentage(quota: Quota | undefined, window: QuotaWindow, key: 'fiveHour' | 'weekly'): string {
        return this.isFreshWindowObj(quota, window, key) ? `${window.remaining}%` : this.i18n.text('已过期', 'Stale');
    }

    windowRemainingText(quota: Quota | undefined, window: QuotaWindow, key: 'fiveHour' | 'weekly'): string {
        if (!this.isFreshWindowObj(quota, window, key)) return this.i18n.text('已过期', 'Stale');
        return this.i18n.text(`剩 ${window.remaining}%`, `${window.remaining}% left`);
    }

    windowUsedText(quota: Quota | undefined, window: QuotaWindow, key: 'fiveHour' | 'weekly'): string {
        if (!this.isFreshWindowObj(quota, window, key)) return '';
        const used = Math.round(Math.min(100, Math.max(0, 100 - window.remaining)) * 10) / 10;
        return this.i18n.text(`已用 ${used}%`, `${used}% used`);
    }

    windowUsedHeadline(quota: Quota | undefined, window: QuotaWindow, key: 'fiveHour' | 'weekly'): string {
        if (!this.isFreshWindowObj(quota, window, key)) return this.i18n.text('已过期', 'Stale');
        const used = this.windowUsedPercentNum(quota, window, key);
        return this.i18n.text(`已用 ${used}%`, `${used}% used`);
    }

    windowRemainingSub(quota: Quota | undefined, window: QuotaWindow, key: 'fiveHour' | 'weekly'): string {
        if (!this.isFreshWindowObj(quota, window, key)) return '';
        return this.i18n.text(`剩 ${window.remaining}%`, `${window.remaining}% left`);
    }

    windowPercentNum(quota: Quota | undefined, window: QuotaWindow, key: 'fiveHour' | 'weekly'): number {
        return this.isFreshWindowObj(quota, window, key) ? Math.min(100, Math.max(0, window.remaining)) : 0;
    }

    windowUsedPercentNum(quota: Quota | undefined, window: QuotaWindow, key: 'fiveHour' | 'weekly'): number {
        if (!this.isFreshWindowObj(quota, window, key)) return 0;
        return Math.round(Math.min(100, Math.max(0, 100 - window.remaining)) * 10) / 10;
    }

    windowTone(quota: Quota | undefined, window: QuotaWindow, key: 'fiveHour' | 'weekly'): string {
        if (!this.isFreshWindowObj(quota, window, key)) return 'quiet';
        return window.remaining < 25 ? 'danger' : window.remaining < 60 ? 'warn' : 'safe';
    }

    windowResetDetail(quota: Quota | undefined, window: QuotaWindow, key: 'fiveHour' | 'weekly', refreshing = false): string {
        if (!this.isFreshWindowObj(quota, window, key)) {
            return refreshing
                ? this.i18n.text('正在刷新新周期…', 'Refreshing new cycle…')
                : this.i18n.text('点击刷新获取新周期', 'Refresh for new cycle');
        }
        if (window.remaining === 100) return this.i18n.text('满额就绪', 'Full');
        if (!window.resetsAt) return '';
        const minutes = Math.max(1, Math.ceil((window.resetsAt - Date.now()) / 60000));
        const countdown = minutes < 60
            ? `${minutes}m`
            : minutes < 1440
                ? `${Math.floor(minutes / 60)}h ${minutes % 60}m`
                : `${Math.floor(minutes / 1440)}d ${Math.floor((minutes % 1440) / 60)}h`;
        const dt = new Date(window.resetsAt);
        const pad = (n: number) => String(n).padStart(2, '0');
        const clock = `${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
        const sameDay = dt.toDateString() === new Date().toDateString();
        const at = sameDay ? clock : `${pad(dt.getMonth() + 1)}-${pad(dt.getDate())} ${clock}`;
        return this.i18n.text(`${countdown} 后重置 (${at})`, `Resets in ${countdown} (${at})`);
    }

    contextExactText(task: Task): string {
        const ctx = task.detail?.context;
        if (!ctx) return '';
        if (ctx.tokens !== undefined && ctx.window) return `${this.format.format(ctx.tokens)} / ${this.format.format(ctx.window)}`;
        if (ctx.tokens !== undefined) return `${this.format.format(ctx.tokens)} tokens`;
        return ctx.window ? `Window ${this.format.format(ctx.window)}` : '';
    }

    hasTokenSummary(task: Task): boolean {
        return this.tokenBreakdown(task).length > 0;
    }

    tokenBreakdown(task: Task): { label: string; value: string }[] {
        const detail = task.detail;
        if (!detail) return [];
        const rows: { label: string; value: string }[] = [];
        const live = detail.liveUsage;
        if (task.codex) {
            if (detail.tokens !== undefined) rows.push({ label: this.i18n.text('会话总计', 'Session Total'), value: this.format.format(detail.tokens) });
            if (live?.inputTokens !== undefined) rows.push({ label: 'Input', value: this.format.format(live.inputTokens) });
            if (live?.cachedInputTokens !== undefined) rows.push({ label: this.i18n.text('缓存命中', 'Cached'), value: this.format.format(live.cachedInputTokens) });
            if (live?.outputTokens !== undefined) rows.push({ label: 'Output', value: this.format.format(live.outputTokens) });
            if (live?.reasoningOutputTokens) rows.push({ label: this.i18n.text('推理输出', 'Reasoning'), value: this.format.format(live.reasoningOutputTokens) });
            return rows;
        }
        if (live?.totalTokens !== undefined) rows.push({ label: this.i18n.text('实时净消耗', 'Live Net'), value: this.format.format(live.totalTokens) });
        if (detail.tokens !== undefined && detail.tokens !== live?.totalTokens) {
            rows.push({ label: this.i18n.text('累计总计（含缓存）', 'Total (incl. cache)'), value: this.format.format(detail.tokens) });
        }
        if (live?.inputTokens !== undefined) rows.push({ label: 'Input', value: this.format.format(live.inputTokens) });
        if (live?.outputTokens !== undefined) rows.push({ label: 'Output', value: this.format.format(live.outputTokens) });
        if (live?.cachedInputTokens) rows.push({ label: this.i18n.text('当轮缓存读取', 'Turn Cache Read'), value: this.format.format(live.cachedInputTokens) });
        return rows;
    }

    tokens(task: Task): string {
        const tokens = task.detail?.tokens;
        return tokens === undefined ? '—' : this.format.format(tokens);
    }

    contextPercent(task: Task): number | undefined {
        const context = task.detail?.context;
        if (!context) return undefined;
        if (context.percent !== undefined) return Math.min(100, Math.max(0, Math.round(context.percent * 10) / 10));
        if (context.tokens !== undefined && context.window && context.window > 0) {
            return Math.min(100, Math.max(0, Math.round((context.tokens * 1000) / context.window) / 10));
        }
        return undefined;
    }

    contextRemainingPercent(task: Task): number | undefined {
        const used = this.contextPercent(task);
        if (used === undefined) return undefined;
        return Math.round(Math.min(100, Math.max(0, 100 - used)) * 10) / 10;
    }

    contextTone(task: Task): string {
        const pct = this.contextPercent(task);
        if (pct === undefined) return '';
        return pct >= 80 ? 'danger' : pct >= 55 ? 'warn' : '';
    }

    contextUsedHeadline(task: Task): string {
        const used = this.contextPercent(task);
        if (used !== undefined) return this.i18n.text(`已用 ${used}%`, `${used}% used`);
        return this.contextUsage(task);
    }

    contextRemainingSub(task: Task): string {
        const rem = this.contextRemainingPercent(task);
        if (rem === undefined) return '';
        return this.i18n.text(`剩 ${rem}%`, `${rem}% left`);
    }

    contextUsage(task: Task): string {
        const context = task.detail?.context;
        if (!context) return '—';
        const pct = this.contextPercent(task);
        if (pct !== undefined) return `${pct}%`;
        return context.tokens === undefined ? '—' : this.format.format(context.tokens);
    }

    contextTitle(task: Task): string {
        const context = task.detail?.context;
        const used = this.contextPercent(task);
        const rem = this.contextRemainingPercent(task);
        const exact = this.contextExactText(task);
        if (used !== undefined && rem !== undefined) {
            return this.i18n.text(
                `上下文已用 ${used}% · 剩 ${rem}%${exact ? `（${exact}）` : ''}`,
                `Context ${used}% used · ${rem}% left${exact ? ` (${exact})` : ''}`,
            );
        }
        if (context?.tokens !== undefined) {
            return context.window
                ? `${this.format.format(context.tokens)} / ${this.format.format(context.window)} tokens`
                : `${this.format.format(context.tokens)} tokens`;
        }
        return task.detail?.model ?? '';
    }

    remainingPercentNum(quota: Quota | undefined, key: 'fiveHour' | 'weekly'): number {
        const window = this.freshWindow(quota, key);
        if (!window) return 0;
        return Math.round(Math.min(100, Math.max(0, window.remaining)) * 10) / 10;
    }

    percentage(quota: Quota | undefined, key: 'fiveHour' | 'weekly'): string {
        const window = this.freshWindow(quota, key);
        return window ? `${window.remaining}%` : '—';
    }

    usedPercentNum(quota: Quota | undefined, key: 'fiveHour' | 'weekly'): number {
        const window = this.freshWindow(quota, key);
        if (!window) return 0;
        return Math.round(Math.min(100, Math.max(0, 100 - window.remaining)) * 10) / 10;
    }

    usedPercentage(quota: Quota | undefined, key: 'fiveHour' | 'weekly'): string {
        const window = this.freshWindow(quota, key);
        if (!window) return '—';
        const used = Math.round(Math.min(100, Math.max(0, 100 - window.remaining)) * 10) / 10;
        return `${used}%`;
    }

    compactResetIn(quota: Quota | undefined, key: 'fiveHour' | 'weekly', refreshing = false): string {
        const window = this.freshWindow(quota, key);
        if (!window) {
            if (!quota?.[key]) return '';
            return refreshing ? this.i18n.text('更新中', 'Updating') : this.i18n.text('过期', 'Stale');
        }
        if (window.remaining === 100) return this.i18n.text('满额', 'Full');
        if (!window.resetsAt) return '';
        const minutes = Math.max(1, Math.ceil((window.resetsAt - Date.now()) / 60000));
        if (minutes < 60) return `${minutes}m`;
        const hours = Math.floor(minutes / 60);
        return hours < 24 ? `${hours}h${minutes % 60}m` : `${Math.floor(hours / 24)}d${hours % 24}h`;
    }

    quotaButtonTitle(task: Task): string {
        const q = task.detail?.quota;
        if (!q) return this.i18n.text('点击查看额度与上下文明细', 'Click to view quota and context breakdown');
        const parts: string[] = [];
        const acct = q.account?.email;
        if (acct) parts.push(acct);
        const fmt = (label: string, key: 'fiveHour' | 'weekly') => {
            const w = this.freshWindow(q, key);
            if (!w) return;
            const used = Math.round(Math.min(100, Math.max(0, 100 - w.remaining)) * 10) / 10;
            parts.push(this.i18n.text(`${label} 剩 ${w.remaining}% · 已用 ${used}%`, `${label} ${w.remaining}% left · ${used}% used`));
        };
        fmt('5h', 'fiveHour');
        fmt('7d', 'weekly');
        parts.push(this.i18n.text('点击展开详情（实心 = 剩余，空心 = 已用）', 'Click for details (solid = left, hollow = used)'));
        return parts.join(' · ');
    }

    tone(quota: Quota | undefined, key: 'fiveHour' | 'weekly'): string {
        const window = this.freshWindow(quota, key);
        if (!window) return 'quiet';
        return window.remaining < 25 ? 'danger' : window.remaining < 60 ? 'warn' : 'safe';
    }

    quotaTitle(quota: Quota | undefined, key: 'fiveHour' | 'weekly'): string {
        if (!quota?.[key]) return 'No quota data';
        const window = this.freshWindow(quota, key);
        if (!window) return 'Quota expired. Refresh to update.';
        const reset = window.resetsAt ? ` · Resets ${new Date(window.resetsAt).toLocaleString('en')}` : '';
        const source = { codex: 'Codex', local: 'Local history', agy: 'Antigravity', claude: 'Claude Code' };
        return `${window.remaining}% remaining · ${source[quota.source]}${reset}`;
    }

    resetIn(quota: Quota | undefined, key: 'fiveHour' | 'weekly'): string {
        const window = this.freshWindow(quota, key);
        if (!window) return quota?.[key] ? 'Stale' : '';
        if (window.remaining === 100) return 'Ready';
        if (!window.resetsAt) return '';
        const minutes = Math.max(1, Math.ceil((window.resetsAt - Date.now()) / 60000));
        if (minutes < 60) return `${minutes}m`;
        const hours = Math.floor(minutes / 60);
        return hours < 24 ? `${hours}h ${minutes % 60}m` : `${Math.floor(hours / 24)}d ${hours % 24}h`;
    }

    private freshWindow(quota: Quota | undefined, key: 'fiveHour' | 'weekly'): QuotaWindow | undefined {
        if (!quota) return;
        const window = quota[key];
        if (window && this.isFreshWindowObj(quota, window, key)) return window;
    }
}

@Component({
    selector: 'oneai-workbench-tab',
    styles: [`:host { display:flex; flex-direction:column; height:100%; min-height:0 } oneai-projects { flex:1 1 auto; min-height:0 }`],
    template: `<oneai-projects [standalone]="true"></oneai-projects>`,
})
export class WorkbenchTab extends BaseTabComponent {
    constructor(@Inject(Injector) injector: Injector, @Inject(WorkbenchI18n) i18n: WorkbenchI18n) {
        super(injector);
        this.setTitle(i18n.text('AI 工作台', 'AI Workbench'));
    }
}
