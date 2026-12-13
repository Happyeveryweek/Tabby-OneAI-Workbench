import { CommonModule } from '@angular/common';
import { ApplicationRef, createComponent, EnvironmentInjector, Inject, Injectable, NgModule, NgZone, OnDestroy } from '@angular/core';
import type { ComponentRef, Type } from '@angular/core';
import type { Subscription } from 'rxjs';
import { Subscription as RxSubscription } from 'rxjs';
import { ConfigProvider, HotkeyProvider, HotkeysService, ToolbarButtonProvider } from './host';
import type { Tab, TerminalScreen } from './host';
import { workbenchHotkeys, WorkbenchHotkeyProvider } from './hotkeys';
import { ProjectsComponent, StatusComponent, WorkbenchNavigation, WorkbenchTab } from './components';
import { WorkspaceService } from './workspace';
import { CodexService } from './codex';
import { CliDirectoriesPanel } from './codex-panel';
import { WorkbenchOverlay } from './workbench-overlay';
import { SessionPanelComponent } from './session-panel';
import { defaultInterfaceFontSize, defaultInterfaceFontStack, defaultMonoFontStack, paletteStyles, systemUiFontStack, tabbySyncStyles, terminalAnsiKeys, WorkbenchAppearance, workbenchSurfaces } from './appearance';
import type { TerminalAnsiPalette } from './appearance';
import { WorkbenchI18n } from './i18n';

const workbenchIconPath = 'M1 2h14v12H1zm1.5 1.5v9h11v-9zM4 5l3 3-3 3-1-1 2-2-2-2zm4 4.5h4V11H8z';

@Injectable()
class WorkbenchLayout implements OnDestroy {
    private sidebar?: ComponentRef<ProjectsComponent>;
    private status?: ComponentRef<StatusComponent>;
    private overlay?: ComponentRef<WorkbenchOverlay>;
    private css?: HTMLStyleElement;
    private hostColors?: HTMLStyleElement;
    private observer?: MutationObserver;
    private observedLayout?: { root: Element; window: Element | null; main: Element | null };
    private headerObserver?: ResizeObserver;
    private tooltip?: HTMLDivElement;
    private cleanupTooltips?: () => void;
    private bindTooltipSurface?: (el: Element) => void;
    private unbindTooltipSurface?: (el: Element) => void;
    private cleanupVisibility?: () => void;
    private alignment?: { window: Element; tabBar?: Element | null; status?: HTMLElement };
    private colorSampleCtx?: CanvasRenderingContext2D | null;
    private lastThemeBg?: string;
    private lastHostColorCss = '';
    private lastHeaderHeight = '';
    private lastHeaderPadTop = '';
    private lastStatusHeight = '';
    private lastHistoryTop = '';
    private lastHistoryBottom = '';
    private lastTabBarChrome = '';
    private ready: Subscription;
    private shortcuts: Subscription;
    private theme?: Subscription;
    private tabsSync?: Subscription;
    private terminalSyncTimer?: ReturnType<typeof setTimeout>;
    private readonly watchedTerminalTabs = new Map<Tab, Subscription>();
    private readonly savedXtermThemes = new WeakMap<TerminalScreen, {
        background?: string;
        foreground?: string;
        cursor?: string;
        selectionBackground?: string;
        ansi: TerminalAnsiPalette;
        appliedBg?: string;
        appliedFg?: string;
        appliedAnsiId?: string;
    }>();

    constructor(
        @Inject(WorkspaceService) private readonly workspace: WorkspaceService,
        @Inject(ApplicationRef) private readonly appRef: ApplicationRef,
        @Inject(EnvironmentInjector) private readonly injector: EnvironmentInjector,
        @Inject(WorkbenchNavigation) navigation: WorkbenchNavigation,
        @Inject(WorkbenchAppearance) private readonly appearance: WorkbenchAppearance,
        @Inject(HotkeysService) hotkeys: { readonly hotkey$: import('rxjs').Observable<string> },
        @Inject(NgZone) private readonly zone: NgZone,
    ) {
        this.ready = workspace.app.ready$.subscribe(() => this.observeLayout());
        this.shortcuts = hotkeys.hotkey$.subscribe(id => {
            const binding = workbenchHotkeys.find(item => item.id === id);
            if (!binding) return;
            this.zone.run(() => {
                if (binding.action === 'sidebar') workspace.collapsed = !workspace.collapsed;
                else navigation.open(binding.action);
            });
        });
    }

    private observeLayout(): void {
        const root = document.querySelector('app-root');
        if (!root || this.observer) return;
        try { this.overlay = this.attach(WorkbenchOverlay, root, null); }
        catch (error) { console.error('[tabby-oneai] overlay mount failed:', error); }
        this.css = document.createElement('style');
        this.css.textContent = `app-root .window:has(>oneai-projects) > .content.main { width:auto; min-width:0 }
            app-root .window > .content.main > oneai-status { flex:none }
            app-root:has(> .window > oneai-projects) .tab-bar button:has(path[d="${workbenchIconPath}"]) { display:none!important; }
            app-root ${workbenchSurfaces} {
                --oneai-opaque-base:light-dark(#f4f7fb,#151d28);
                --oneai-size:var(--oneai-interface-font-size,${defaultInterfaceFontSize}px);
                --oneai-size-small:calc(var(--oneai-size) * 10 / ${defaultInterfaceFontSize});
                --oneai-size-caption:calc(var(--oneai-size) * 11 / ${defaultInterfaceFontSize});
                --oneai-size-meta:calc(var(--oneai-size) * 12 / ${defaultInterfaceFontSize});
                --oneai-size-body:calc(var(--oneai-size) * 13 / ${defaultInterfaceFontSize});
                --oneai-size-heading:calc(var(--oneai-size) * 16 / ${defaultInterfaceFontSize});
                color-scheme:var(--oneai-scheme); font-family:var(--oneai-interface-font,${defaultInterfaceFontStack}); font-size:var(--oneai-size);
                --oneai-mono-font:${defaultMonoFontStack};
                letter-spacing:var(--oneai-interface-letter-spacing,0px);
                word-spacing:var(--oneai-interface-word-spacing,0px);
            }
            app-root ${workbenchSurfaces} :is(button, input, select, textarea, dialog) { letter-spacing:inherit; word-spacing:inherit; }
            app-root ${workbenchSurfaces} :is(code, kbd, .metrics, .sb-tps, .size-stepper-value, .version, .version-badge, .branch, .fused-branch, .runtime-badge, .origin-runtime, .recent-date, .nav-badge, .env-tag, .cli-tag, .removed-time, .kpi-value, time) { letter-spacing:0px; word-spacing:0px; }
            app-root ${workbenchSurfaces} :is(img[alt="Codex"],img.codex-mark) { filter:var(--oneai-icon) }
            app-root tab-header > .index { display:none!important; }
            app-root tab-header > .index + .name { margin-left:0!important; }
            app-root tab-header img[alt="Codex"] { filter:var(--oneai-icon) }
            app-root tab-header profile-icon:not(:has(img.oneai-cli)) { display:none!important; }
            app-root tab-header profile-icon:has(img.oneai-cli) { order:-1; display:inline-flex; align-items:center; align-self:center; flex:none; width:auto!important; max-width:none!important; font-size:inherit; line-height:inherit; margin:1px 7px 0 0!important; }
            app-root tab-header profile-icon .icon:has(img.oneai-cli) { display:inline-flex; align-items:center; gap:6px; width:auto!important; max-width:none!important; min-width:1.08em; height:1.08em; vertical-align:middle; line-height:inherit; margin:0; flex:none; }
            app-root tab-header img.oneai-cli { display:inline-block; width:1.08em; height:1.08em; max-width:none!important; vertical-align:middle; flex:none; }
            @keyframes oneai-tab-matrix-spin {
                0%   { opacity:1; }
                18%  { opacity:.82; }
                38%  { opacity:.44; }
                62%  { opacity:.22; }
                100% { opacity:.22; }
            }
            app-root tab-header .oneai-tab-spinner {
                width:8px; height:11px; display:inline-grid;
                grid-template-columns:repeat(2,2px); grid-template-rows:repeat(4,2px);
                gap:1px 1.5px; align-content:center; justify-content:center; flex:none;
                color:var(--oneai-tab-running,light-dark(#2e6d99,#6ea5ce));
            }
            app-root tab-header .oneai-tab-spinner i {
                display:block; width:2px; height:2px; border-radius:.4px;
                background:currentColor; animation:oneai-tab-matrix-spin .96s steps(8, end) infinite;
            }
            app-root tab-header .oneai-tab-spinner i:nth-child(1) { animation-delay:0s; }
            app-root tab-header .oneai-tab-spinner i:nth-child(2) { animation-delay:-.84s; }
            app-root tab-header .oneai-tab-spinner i:nth-child(4) { animation-delay:-.72s; }
            app-root tab-header .oneai-tab-spinner i:nth-child(6) { animation-delay:-.60s; }
            app-root tab-header .oneai-tab-spinner i:nth-child(8) { animation-delay:-.48s; }
            app-root tab-header .oneai-tab-spinner i:nth-child(7) { animation-delay:-.36s; }
            app-root tab-header .oneai-tab-spinner i:nth-child(5) { animation-delay:-.24s; }
            app-root tab-header .oneai-tab-spinner i:nth-child(3) { animation-delay:-.12s; }
            @keyframes oneai-tab-confirm-pulse {
                0%, 100% { opacity:.52; }
                50% { opacity:1; }
            }
            app-root tab-header .oneai-tab-confirm {
                width:8px; height:11px; display:inline-flex; flex-direction:column;
                align-items:center; justify-content:center; gap:1.5px; flex:none;
                color:var(--oneai-tab-confirm,light-dark(#936925,#c9a265));
                animation:oneai-tab-confirm-pulse 1.8s ease-in-out infinite;
            }
            app-root tab-header .oneai-tab-confirm i {
                display:block; width:2px; background:currentColor; border-radius:1px;
            }
            app-root tab-header .oneai-tab-confirm i:first-child { height:6px; }
            app-root tab-header .oneai-tab-confirm i:last-child { height:2px; border-radius:50%; }
            @media (prefers-reduced-motion: reduce) {
                app-root tab-header .oneai-tab-spinner i,
                app-root tab-header .oneai-tab-confirm { animation:none; opacity:.9; }
            }
            @keyframes oneai-tab-breath-green {
                0%, 100% { opacity:.52; }
                50% { opacity:1; }
            }
            @keyframes oneai-tab-breath-amber {
                0%, 100% { opacity:.5; }
                50% { opacity:1; }
            }
            app-root tab-header:has(img.oneai-cli) > .colorbar:is([style*="102, 153, 196" i], [style*="#6699c4" i]) {
                background:var(--oneai-tab-running,#6699c4)!important; animation:oneai-tab-breath-green 2.6s ease-in-out infinite;
            }
            app-root tab-header:has(img.oneai-cli) > .colorbar:is([style*="184, 148, 88" i], [style*="#b89458" i]) {
                background:var(--oneai-tab-confirm,#b89458)!important; animation:oneai-tab-breath-amber 2.8s ease-in-out infinite;
            }
            html.oneai-window-hidden app-root tab-header > .colorbar,
            html.oneai-window-hidden app-root tab-header .oneai-tab-spinner i,
            html.oneai-window-hidden app-root tab-header .oneai-tab-confirm,
            html.oneai-window-hidden app-root .state-spinner i,
            html.oneai-window-hidden app-root .dot.confirm,
            html.oneai-window-hidden app-root .project.running-project,
            html.oneai-window-hidden app-root .project.confirm-project {
                animation-play-state:paused!important;
            }
            app-root .oneai-tooltip { position:fixed; inset:auto; margin:0; padding:6px 10px; max-width:min(360px,calc(100vw - 24px));
                border-radius:9px; border:1px solid var(--palette-line-strong,var(--palette-line,color-mix(in srgb,currentColor 20%,transparent)));
                color:var(--palette-fg,var(--theme-fg,#e5edf5));
                background-color:var(--oneai-opaque-base,light-dark(#f4f7fb,#151d28));
                background-image:linear-gradient(var(--palette-elevated,var(--palette-surface,var(--theme-bg-more,#18222e))),var(--palette-elevated,var(--palette-surface,var(--theme-bg-more,#18222e))));
                box-shadow:0 12px 30px #0007; font-size:var(--oneai-size-meta); line-height:1.4; pointer-events:none;
                overflow-wrap:anywhere; white-space:pre-wrap; z-index:2147483647; }
            ${paletteStyles}
            ${tabbySyncStyles}`;
        this.hostColors = document.createElement('style');
        document.head.append(this.hostColors, this.css);
        this.theme = this.appearance.changed$.subscribe(this.applyTheme);
        this.tabsSync = this.workspace.app.tabsChanged$.subscribe(() => this.watchAndSyncTerminalThemes());
        this.watchAndSyncTerminalThemes();
        this.zone.runOutsideAngular(() => {
            this.setupTooltips(root);
            if (this.overlay) this.bindTooltipSurface?.(this.overlay.location.nativeElement);
            const syncHiddenClass = () => {
                document.documentElement.classList.toggle('oneai-window-hidden', Boolean(document.hidden));
            };
            syncHiddenClass();
            document.addEventListener('visibilitychange', syncHiddenClass);
            this.cleanupVisibility = () => {
                document.removeEventListener('visibilitychange', syncHiddenClass);
                document.documentElement.classList.remove('oneai-window-hidden');
            };
            this.observer = new MutationObserver(records => {
                if (records.some(record => record.target === document.documentElement)) this.updateHostColors();
                if (records.some(record => record.target !== document.documentElement)) {
                    this.mount(root);
                }
            });
            this.syncLayoutObservers(root, root.querySelector(':scope > .window'), root.querySelector(':scope > .window > .content.main'));
        });
        this.updateHostColors();
        try { this.mount(root); }
        catch (error) { console.error('[tabby-oneai] initial mount failed:', error); }
    }

    private readonly applyTheme = (): void => {
        const root = document.querySelector<HTMLElement>('app-root');
        if (!root) return;
        const theme = this.appearance.theme;
        if (theme === 'tabby') root.removeAttribute('data-oneai-theme');
        else root.setAttribute('data-oneai-theme', theme);
        const synced = this.appearance.activeSyncedPalette();
        if (synced) {
            document.body?.setAttribute('data-oneai-sync-tabby', synced.id);
            root.setAttribute('data-oneai-sync-tabby', synced.id);
        } else {
            document.body?.removeAttribute('data-oneai-sync-tabby');
            root.removeAttribute('data-oneai-sync-tabby');
        }
        const font = this.appearance.fontFamily.replace(/[\x00-\x1f\x7f]/g, '').replace(/["\\]/g, '\\$&');
        if (font) root.style.setProperty('--oneai-interface-font', `"${font}", ${systemUiFontStack}`);
        else root.style.removeProperty('--oneai-interface-font');
        root.style.setProperty('--oneai-interface-font-size', `${this.appearance.fontSize}px`);
        root.style.setProperty('--oneai-interface-letter-spacing', `${this.appearance.letterSpacing}px`);
        root.style.setProperty('--oneai-interface-word-spacing', `${this.appearance.wordSpacing}px`);
        this.syncTerminalThemes();
        this.scheduleTerminalThemeSync();
        this.syncHostTabBarColors();
    };

    private syncHostTabBarColors(): void {
        const root = document.querySelector<HTMLElement>('app-root');
        if (!root) return;
        const synced = Boolean(this.appearance.activeSyncedPalette());
        const tabBar = root.querySelector<HTMLElement>(':scope > .window > .content.main > .tab-bar');
        if (synced || !tabBar) {
            if (this.lastTabBarChrome) {
                root.style.removeProperty('--oneai-tabbar-bg');
                root.style.removeProperty('--oneai-tabbar-line');
                root.style.removeProperty('--oneai-tabbar-fg');
                root.style.removeProperty('--oneai-tabbar-fg-subtle');
                this.lastTabBarChrome = '';
            }
            return;
        }
        const style = getComputedStyle(tabBar);
        const bg = style.backgroundColor && style.backgroundColor !== 'rgba(0, 0, 0, 0)' && style.backgroundColor !== 'transparent'
            ? style.backgroundColor : '';
        const border = style.borderBottomColor && style.borderBottomWidth !== '0px' ? style.borderBottomColor : '';
        const fg = style.color || '';
        const sig = `${bg}|${border}|${fg}`;
        if (sig === this.lastTabBarChrome) return;
        this.lastTabBarChrome = sig;
        if (bg) root.style.setProperty('--oneai-tabbar-bg', bg);
        else root.style.removeProperty('--oneai-tabbar-bg');
        if (border) root.style.setProperty('--oneai-tabbar-line', border);
        else root.style.removeProperty('--oneai-tabbar-line');
        if (fg) root.style.setProperty('--oneai-tabbar-fg', fg);
        else root.style.removeProperty('--oneai-tabbar-fg');
    }

    private isLightColor(color?: string): boolean {
        if (!color) return false;
        const sample = (this.colorSampleCtx ??= document.createElement('canvas').getContext('2d'));
        if (!sample) return false;
        sample.fillStyle = '#000000';
        sample.fillStyle = color;
        sample.fillRect(0, 0, 1, 1);
        const [red, green, blue] = sample.getImageData(0, 0, 1, 1).data;
        return 0.2126 * red + 0.7152 * green + 0.0722 * blue > 140;
    }

    private collectTabs(tabs: readonly Tab[], out: Tab[] = []): Tab[] {
        for (const tab of tabs) {
            const children = tab.getAllTabs?.();
            if (children?.length) {
                for (const child of children) {
                    if (!out.includes(child)) out.push(child);
                }
            } else if (!out.includes(tab)) {
                out.push(tab);
            }
        }
        return out;
    }

    private watchAndSyncTerminalThemes(): void {
        const tabs = this.collectTabs(this.workspace.app.tabs);
        const activeSet = new Set(tabs);
        for (const [tab, sub] of this.watchedTerminalTabs) {
            if (!activeSet.has(tab)) {
                sub.unsubscribe();
                this.watchedTerminalTabs.delete(tab);
            }
        }
        for (const tab of tabs) {
            if (this.watchedTerminalTabs.has(tab)) continue;
            const sub = new RxSubscription();
            if (tab.frontendReady$) sub.add(tab.frontendReady$.subscribe(() => this.scheduleTerminalThemeSync()));
            if (tab.initialized$) sub.add(tab.initialized$.subscribe(() => this.scheduleTerminalThemeSync()));
            if (tab.destroyed$) {
                sub.add(tab.destroyed$.subscribe(() => {
                    sub.unsubscribe();
                    this.watchedTerminalTabs.delete(tab);
                }));
            }
            this.watchedTerminalTabs.set(tab, sub);
        }
        this.syncTerminalThemes();
    }

    private scheduleTerminalThemeSync(): void {
        if (this.terminalSyncTimer) clearTimeout(this.terminalSyncTimer);
        this.terminalSyncTimer = setTimeout(() => {
            this.terminalSyncTimer = undefined;
            this.syncTerminalThemes();
        }, 60);
    }

    private syncTerminalThemes(forceRestore = false): void {
        const synced = forceRestore ? undefined : this.appearance.activeSyncedPalette();
        const colors = synced ? this.appearance.paletteColors(synced) : undefined;
        const tabs = this.collectTabs(this.workspace.app.tabs);
        for (const tab of tabs) {
            const xterm = tab.frontend?.xterm;
            const options = xterm?.options;
            if (!xterm || !options) continue;
            const current = options.theme ?? {};
            if (colors) {
                const captureAnsi = (source: Record<string, string | undefined>): TerminalAnsiPalette => {
                    const map: TerminalAnsiPalette = {};
                    for (const key of terminalAnsiKeys) map[key] = source[key];
                    return map;
                };
                let saved = this.savedXtermThemes.get(xterm);
                if (!saved) {
                    saved = {
                        background: current.background,
                        foreground: current.foreground,
                        cursor: current.cursor,
                        selectionBackground: current.selectionBackground,
                        ansi: captureAnsi(current as Record<string, string | undefined>),
                    };
                    this.savedXtermThemes.set(xterm, saved);
                } else if (current.background && current.background !== saved.appliedBg) {
                    saved.background = current.background;
                    saved.foreground = current.foreground;
                    saved.cursor = current.cursor;
                    saved.selectionBackground = current.selectionBackground;
                    saved.ansi = captureAnsi(current as Record<string, string | undefined>);
                    saved.appliedAnsiId = undefined;
                }
                const polarityChanged = Boolean(saved.background && this.isLightColor(saved.background) !== (colors.mode === 'light'));
                const targetCursor = polarityChanged ? colors.accent : saved.cursor;
                const targetSelection = polarityChanged ? colors.selected : saved.selectionBackground;
                const targetAnsiId = colors.ansi ? colors.id : undefined;
                if (current.background === colors.canvas
                    && current.foreground === colors.fg
                    && current.cursor === targetCursor
                    && current.selectionBackground === targetSelection
                    && saved.appliedAnsiId === targetAnsiId) {
                    saved.appliedBg = colors.canvas;
                    saved.appliedFg = colors.fg;
                    continue;
                }
                const nextTheme: Record<string, any> = { ...current, background: colors.canvas, foreground: colors.fg };
                if (targetCursor !== undefined) nextTheme.cursor = targetCursor;
                if (targetSelection !== undefined) nextTheme.selectionBackground = targetSelection;
                if (colors.ansi) {
                    for (const key of terminalAnsiKeys) {
                        const val = colors.ansi[key];
                        if (val !== undefined) nextTheme[key] = val;
                    }
                } else if (saved.appliedAnsiId) {
                    for (const key of terminalAnsiKeys) {
                        const orig = saved.ansi[key];
                        if (orig !== undefined) nextTheme[key] = orig;
                        else delete nextTheme[key];
                    }
                }
                try { options.theme = nextTheme; } catch { /* Ignore readonly xterm options proxy. */ }
                saved.appliedBg = colors.canvas;
                saved.appliedFg = colors.fg;
                saved.appliedAnsiId = targetAnsiId;
            } else {
                const saved = this.savedXtermThemes.get(xterm);
                if (!saved) continue;
                const restored: Record<string, any> = { ...current };
                if (saved.background !== undefined) restored.background = saved.background;
                else delete restored.background;
                if (saved.foreground !== undefined) restored.foreground = saved.foreground;
                else delete restored.foreground;
                if (saved.cursor !== undefined) restored.cursor = saved.cursor;
                else delete restored.cursor;
                if (saved.selectionBackground !== undefined) restored.selectionBackground = saved.selectionBackground;
                else delete restored.selectionBackground;
                if (saved.appliedAnsiId) {
                    for (const key of terminalAnsiKeys) {
                        const orig = saved.ansi[key];
                        if (orig !== undefined) restored[key] = orig;
                        else delete restored[key];
                    }
                }
                try { options.theme = restored; } catch { /* Ignore readonly xterm options proxy. */ }
                this.savedXtermThemes.delete(xterm);
            }
        }
    }

    private updateHostColors(): void {
        const css = getComputedStyle(document.documentElement);
        const bg = css.getPropertyValue('--theme-bg').trim() || '#18212b';
        if (bg === this.lastThemeBg && this.lastHostColorCss) return;
        this.lastThemeBg = bg;
        const sample = (this.colorSampleCtx ??= document.createElement('canvas').getContext('2d'));
        let scheme = 'dark';
        if (sample) {
            sample.fillStyle = bg;
            sample.fillRect(0, 0, 1, 1);
            const [red, green, blue] = sample.getImageData(0, 0, 1, 1).data;
            if (0.2126 * red + 0.7152 * green + 0.0722 * blue > 140) scheme = 'light';
        }
        const cssText = `app-root :is(${workbenchSurfaces}, tab-header) {
            --oneai-scheme:${scheme}; --oneai-icon:${scheme === 'dark' ? 'invert(1)' : 'none'};
        }`;
        if (cssText !== this.lastHostColorCss) {
            this.lastHostColorCss = cssText;
            if (this.hostColors) this.hostColors.textContent = cssText;
        }
        this.syncHostTabBarColors();
    }

    private syncLayoutObservers(root: Element, window: Element | null, main: Element | null): void {
        if (!this.observer) return;
        if (this.observedLayout?.root === root && this.observedLayout.window === window && this.observedLayout.main === main) return;
        this.observedLayout = { root, window, main };
        this.observer.disconnect();
        this.observer.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });
        this.observer.observe(root, { childList: true });
        if (window) this.observer.observe(window, { childList: true });
        if (main) this.observer.observe(main, { childList: true, attributes: true, attributeFilter: ['class'] });
    }

    private mount(root: Element): void {
        const window = root.querySelector(':scope > .window');
        const main = window?.querySelector(':scope > .content.main') ?? null;
        this.syncLayoutObservers(root, window, main);
        const detachSidebar = Boolean(this.sidebar && this.sidebar.location.nativeElement.parentElement !== window);
        const attachSidebar = Boolean(window && main && (!this.sidebar || detachSidebar));

        const tabsOnTop = main?.matches('.tabs-on-top:not(.tabs-on-left):not(.tabs-on-right)');
        const tabBar = main?.querySelector(':scope > .tab-bar');
        const detachStatus = Boolean(this.status && (!tabsOnTop || !tabBar || this.status.location.nativeElement.parentElement !== main));
        const attachStatus = Boolean(main && tabsOnTop && tabBar && (!this.status || detachStatus));

        if (detachSidebar || attachSidebar || detachStatus || attachStatus) {
            this.zone.run(() => {
                try {
                    if (detachSidebar && this.sidebar) {
                        this.detach(this.sidebar);
                        this.sidebar = undefined;
                    }
                    if (attachSidebar && window) {
                        this.sidebar = this.attach(ProjectsComponent, window, window.firstChild);
                    }
                    if (detachStatus && this.status) {
                        this.detach(this.status);
                        this.status = undefined;
                    }
                    if (attachStatus && main && tabBar) {
                        this.status = this.attach(StatusComponent, main, tabBar.nextSibling);
                    }
                } catch (error) {
                    console.error('[tabby-oneai] layout mount failed:', error);
                }
            });
        }
        const status = this.status?.location.nativeElement as HTMLElement | undefined;
        if (this.alignment?.window !== window || this.alignment?.tabBar !== tabBar || this.alignment?.status !== status) {
            this.headerObserver?.disconnect();
            this.alignment = window ? { window, tabBar, status } : undefined;
            if (window instanceof HTMLElement && tabBar && tabsOnTop) {
                const align = () => {
                    const winRect = window.getBoundingClientRect();
                    const tabRect = tabBar.getBoundingClientRect();
                    const statusRect = status?.getBoundingClientRect();
                    const headerHeight = `${Math.max(32, Math.round(tabRect.bottom - winRect.top))}px`;
                    const headerPadTop = `${Math.max(0, Math.round(tabRect.top - winRect.top))}px`;
                    const statusHeight = `${statusRect && statusRect.height > 0 ? Math.round(statusRect.height) : 36}px`;
                    const historyTop = `${Math.max(32, Math.round((statusRect && statusRect.height > 0 ? statusRect : tabRect).bottom))}px`;
                    const historyBottom = '0px';
                    if (headerHeight !== this.lastHeaderHeight) {
                        this.lastHeaderHeight = headerHeight;
                        window.style.setProperty('--oneai-header-height', headerHeight);
                    }
                    if (headerPadTop !== this.lastHeaderPadTop) {
                        this.lastHeaderPadTop = headerPadTop;
                        window.style.setProperty('--oneai-header-pad-top', headerPadTop);
                    }
                    if (statusHeight !== this.lastStatusHeight) {
                        this.lastStatusHeight = statusHeight;
                        window.style.setProperty('--oneai-status-height', statusHeight);
                    }
                    if (historyTop !== this.lastHistoryTop) {
                        this.lastHistoryTop = historyTop;
                        (root as HTMLElement).style.setProperty('--oneai-history-top', historyTop);
                    }
                    if (historyBottom !== this.lastHistoryBottom) {
                        this.lastHistoryBottom = historyBottom;
                        (root as HTMLElement).style.setProperty('--oneai-history-bottom', historyBottom);
                    }
                    this.syncHostTabBarColors();
                };
                this.zone.runOutsideAngular(() => {
                    this.headerObserver = new ResizeObserver(align);
                    this.headerObserver.observe(tabBar);
                    if (status) this.headerObserver.observe(status);
                });
                align();
            } else {
                if (this.lastHeaderHeight && window instanceof HTMLElement) window.style.removeProperty('--oneai-header-height');
                if (this.lastHeaderPadTop && window instanceof HTMLElement) window.style.removeProperty('--oneai-header-pad-top');
                if (this.lastStatusHeight && window instanceof HTMLElement) window.style.removeProperty('--oneai-status-height');
                if (this.lastHistoryTop) (root as HTMLElement).style.removeProperty('--oneai-history-top');
                if (this.lastHistoryBottom) (root as HTMLElement).style.removeProperty('--oneai-history-bottom');
                this.lastHeaderHeight = '';
                this.lastHeaderPadTop = '';
                this.lastStatusHeight = '';
                this.lastHistoryTop = '';
                this.lastHistoryBottom = '';
            }
        }
    }

    private attach<T>(component: Type<T>, parent: Node, before: Node | null): ComponentRef<T> {
        const ref = createComponent(component, { environmentInjector: this.injector });
        try {
            parent.insertBefore(ref.location.nativeElement, before);
            this.appRef.attachView(ref.hostView);
            ref.changeDetectorRef.detectChanges();
            if (ref.location.nativeElement instanceof Element) {
                this.bindTooltipSurface?.(ref.location.nativeElement);
            }
            return ref;
        } catch (error) {
            this.detach(ref);
            throw error;
        }
    }

    private detach(ref: ComponentRef<unknown>): void {
        if (ref.location.nativeElement instanceof Element) {
            this.unbindTooltipSurface?.(ref.location.nativeElement);
        }
        try { this.appRef.detachView(ref.hostView); } catch {}
        try { ref.location.nativeElement.remove(); } catch {}
        try { ref.destroy(); } catch {}
    }

    ngOnDestroy(): void {
        this.ready.unsubscribe();
        this.shortcuts.unsubscribe();
        this.theme?.unsubscribe();
        this.tabsSync?.unsubscribe();
        if (this.terminalSyncTimer) {
            clearTimeout(this.terminalSyncTimer);
            this.terminalSyncTimer = undefined;
        }
        for (const sub of this.watchedTerminalTabs.values()) sub.unsubscribe();
        this.watchedTerminalTabs.clear();
        this.syncTerminalThemes(true);
        document.body?.removeAttribute('data-oneai-sync-tabby');
        const root = document.querySelector<HTMLElement>('app-root');
        root?.removeAttribute('data-oneai-theme');
        root?.removeAttribute('data-oneai-sync-tabby');
        root?.style.removeProperty('--oneai-interface-font');
        root?.style.removeProperty('--oneai-interface-font-size');
        root?.style.removeProperty('--oneai-interface-letter-spacing');
        root?.style.removeProperty('--oneai-interface-word-spacing');
        root?.style.removeProperty('--oneai-history-top');
        root?.style.removeProperty('--oneai-history-bottom');
        root?.style.removeProperty('--oneai-tabbar-bg');
        root?.style.removeProperty('--oneai-tabbar-line');
        root?.style.removeProperty('--oneai-tabbar-fg');
        root?.style.removeProperty('--oneai-tabbar-fg-subtle');
        this.observer?.disconnect();
        this.observer = undefined;
        this.observedLayout = undefined;
        this.headerObserver?.disconnect();
        this.headerObserver = undefined;
        this.cleanupVisibility?.();
        this.cleanupVisibility = undefined;
        this.cleanupTooltips?.();
        this.cleanupTooltips = undefined;
        this.bindTooltipSurface = undefined;
        this.unbindTooltipSurface = undefined;
        if (this.sidebar) this.detach(this.sidebar);
        if (this.status) this.detach(this.status);
        if (this.overlay) this.detach(this.overlay);
        this.css?.remove();
        this.hostColors?.remove();
        this.colorSampleCtx = undefined;
    }

    private setupTooltips(root: Element): void {
        const tip = document.createElement('div');
        tip.className = 'oneai-tooltip';
        tip.setAttribute('popover', 'manual');
        tip.setAttribute('aria-hidden', 'true');
        root.appendChild(tip);
        this.tooltip = tip;

        const surfaceSelector = 'oneai-projects, oneai-status, oneai-overlay';
        const boundSurfaces = new Set<Element>();
        let activeTarget: HTMLElement | undefined;
        let showTimer: ReturnType<typeof setTimeout> | undefined;
        let dismissArmed = false;

        const disarmDismiss = () => {
            if (!dismissArmed) return;
            dismissArmed = false;
            window.removeEventListener('pointerdown', hide, true);
            window.removeEventListener('scroll', hide, true);
            window.removeEventListener('blur', hide);
            window.removeEventListener('keydown', hide, true);
        };

        const armDismiss = () => {
            if (dismissArmed) return;
            dismissArmed = true;
            window.addEventListener('pointerdown', hide, true);
            window.addEventListener('scroll', hide, true);
            window.addEventListener('blur', hide);
            window.addEventListener('keydown', hide, true);
        };

        const hide = () => {
            if (showTimer) { clearTimeout(showTimer); showTimer = undefined; }
            activeTarget = undefined;
            disarmDismiss();
            try { if (tip.matches(':popover-open')) tip.hidePopover(); } catch {}
        };

        const syncTipText = (el: HTMLElement): string => {
            if (el.hasAttribute('title')) {
                const raw = el.getAttribute('title') ?? '';
                el.setAttribute('data-oneai-tip', raw);
                el.removeAttribute('title');
            }
            return (el.getAttribute('data-oneai-tip') ?? '').trim();
        };

        const suppressAncestorTitles = (start: Element | null) => {
            let cur: Element | null = start;
            while (cur && cur.closest(surfaceSelector)) {
                if (cur instanceof HTMLElement && cur.hasAttribute('title')) syncTipText(cur);
                cur = cur.parentElement;
            }
        };

        const placeTip = (target: HTMLElement) => {
            const rect = target.getBoundingClientRect();
            const width = tip.offsetWidth;
            const height = tip.offsetHeight;
            const left = Math.max(8, Math.min(rect.left + Math.max(0, (rect.width - width) / 2), window.innerWidth - width - 8));
            const below = rect.bottom + 8;
            const top = below + height <= window.innerHeight - 8 ? below : Math.max(8, rect.top - height - 8);
            tip.style.left = `${Math.round(left)}px`;
            tip.style.top = `${Math.round(top)}px`;
        };

        const onMouseOver = (event: MouseEvent) => {
            const raw = event.target instanceof Element ? event.target : null;
            if (!raw) {
                if (activeTarget) hide();
                return;
            }
            suppressAncestorTitles(raw);
            const target = raw.closest<HTMLElement>('[title], [data-oneai-tip]');
            if (!target || !target.closest(surfaceSelector)) {
                if (activeTarget) hide();
                return;
            }
            const text = syncTipText(target);
            if (!text) {
                if (activeTarget) hide();
                return;
            }
            if (target === activeTarget && tip.matches(':popover-open')) {
                if (tip.textContent !== text) {
                    tip.textContent = text;
                    placeTip(target);
                }
                return;
            }
            hide();
            activeTarget = target;
            armDismiss();
            showTimer = setTimeout(() => {
                showTimer = undefined;
                if (!activeTarget || !activeTarget.isConnected || document.hidden) {
                    hide();
                    return;
                }
                const latest = syncTipText(activeTarget);
                if (!latest) {
                    hide();
                    return;
                }
                tip.textContent = latest;
                try { if (!tip.matches(':popover-open')) tip.showPopover(); } catch { hide(); return; }
                placeTip(activeTarget);
            }, 300);
        };

        const onMouseOut = (event: MouseEvent) => {
            if (!activeTarget) return;
            const next = event.relatedTarget instanceof Node ? event.relatedTarget : null;
            if (!next || !activeTarget.contains(next)) hide();
        };

        this.bindTooltipSurface = (el: Element) => {
            if (boundSurfaces.has(el)) return;
            boundSurfaces.add(el);
            el.addEventListener('mouseover', onMouseOver as EventListener, true);
            el.addEventListener('mouseout', onMouseOut as EventListener, true);
        };

        this.unbindTooltipSurface = (el: Element) => {
            if (!boundSurfaces.delete(el)) return;
            el.removeEventListener('mouseover', onMouseOver as EventListener, true);
            el.removeEventListener('mouseout', onMouseOut as EventListener, true);
            if (activeTarget && el.contains(activeTarget)) hide();
        };

        this.cleanupTooltips = () => {
            hide();
            for (const el of [...boundSurfaces]) {
                el.removeEventListener('mouseover', onMouseOver as EventListener, true);
                el.removeEventListener('mouseout', onMouseOut as EventListener, true);
            }
            boundSurfaces.clear();
            tip.remove();
            this.tooltip = undefined;
        };
    }
}

@Injectable()
class WorkbenchButton extends ToolbarButtonProvider {
    constructor(
        @Inject(WorkbenchNavigation) private readonly navigation: WorkbenchNavigation,
        @Inject(WorkbenchI18n) private readonly i18n: WorkbenchI18n,
    ) { super(); }

    provide() {
        return [{
            title: this.i18n.text('AI 工作台', 'AI Workbench'),
            weight: 10,
            icon: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><path d="${workbenchIconPath}" fill-rule="evenodd"/></svg>`,
            click: () => {
                if (!document.querySelector('app-root > .window > oneai-projects')) this.navigation.open('tasks');
            },
        }];
    }
}

@Injectable()
class WorkbenchTabDefaults extends ConfigProvider {
    defaults = {
        terminal: { showTabProfileIcon: true, hideTabIndex: true },
        hotkeys: Object.fromEntries(workbenchHotkeys.map(({ id, defaultKeys }) => [id, [...defaultKeys]])),
    };
}

@NgModule({
    imports: [CommonModule],
    declarations: [ProjectsComponent, StatusComponent, WorkbenchTab, CliDirectoriesPanel, WorkbenchOverlay, SessionPanelComponent],
    providers: [
        CodexService, WorkspaceService, WorkbenchNavigation, WorkbenchAppearance, WorkbenchI18n, WorkbenchLayout,
        { provide: ToolbarButtonProvider, useClass: WorkbenchButton, multi: true },
        { provide: ConfigProvider, useClass: WorkbenchTabDefaults, multi: true },
        { provide: HotkeyProvider, useClass: WorkbenchHotkeyProvider, multi: true },
    ],
})
export default class TabbyOneAiModule {
    constructor(@Inject(WorkbenchLayout) _layout: WorkbenchLayout) {}
}
