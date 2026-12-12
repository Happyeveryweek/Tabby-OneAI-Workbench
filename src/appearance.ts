import { Inject, Injectable } from '@angular/core';
import { BehaviorSubject, merge } from 'rxjs';
import { ConfigService } from './host';
import type { HostConfig } from './host';

// Palette values from OneAI, adapted to plugin surfaces. See THIRD_PARTY_NOTICES.md.
const colorRoles = [
    'canvas', 'surface', 'panel', 'elevated', 'muted', 'control', 'control-hover', 'hover', 'selected', 'line', 'line-strong',
    'fg', 'fg-muted', 'fg-subtle', 'fg-faint', 'accent', 'primary', 'primary-hover', 'success', 'warning', 'danger', 'violet',
] as const;

export const terminalAnsiKeys = [
    'black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white',
    'brightBlack', 'brightRed', 'brightGreen', 'brightYellow', 'brightBlue', 'brightMagenta', 'brightCyan', 'brightWhite',
    'cursorAccent',
] as const;
export type TerminalAnsiKey = typeof terminalAnsiKeys[number];
export type TerminalAnsiPalette = Partial<Record<TerminalAnsiKey, string>>;

export const palettes = [
    { id: 'catppuccin-mocha', label: 'Catppuccin Mocha', group: 'dark', mode: 'dark',
        colors: ['#181825', '#1e1e2e', '#232334', '#262638', '#222233', '#2d2d42', '#383852', '#2b2b3f', '#343854', '#36384d', '#4c4f69',
            '#cdd6f4', '#bac2de', '#9399b2', '#6c7086', '#7ba2d4', '#5674b8', '#6a88cc', '#7db38a', '#ccb078', '#cc7e8d', '#a694cc'] },
    { id: 'tokyo-night', label: 'Tokyo Night', group: 'dark', mode: 'dark',
        colors: ['#16161e', '#1a1b26', '#1f2335', '#222638', '#1d2030', '#272c42', '#313754', '#24283b', '#2b3554', '#2e344e', '#444d73',
            '#c0caf5', '#a9b1d6', '#828bb8', '#5d658a', '#6e98cc', '#4c6cb5', '#5f80c9', '#77ad84', '#c9a568', '#c97886', '#9d8ec7'] },
    { id: 'dracula', label: 'Dracula', group: 'dark', mode: 'dark',
        colors: ['#242632', '#272936', '#2c2e3b', '#2f3241', '#2b2d3a', '#343746', '#3e4154', '#333545', '#423c58', '#3d4052', '#575273',
            '#f0f0f5', '#c8cad8', '#979bb0', '#73778c', '#749dc9', '#675b96', '#786ca8', '#70ae86', '#c9ac74', '#c97680', '#9f8ec4'] },
    { id: 'nord', label: 'Nord', group: 'dark', mode: 'dark',
        colors: ['#272c36', '#2e3440', '#343b49', '#38404f', '#333a47', '#3f4758', '#4b5569', '#3a4252', '#3c4d63', '#434c5e', '#57637a',
            '#eceff4', '#d8dee9', '#a5b0c2', '#7e889b', '#7ba4bd', '#5a7da6', '#6d90ba', '#84ab83', '#ccb17c', '#c27a82', '#9e88a6'] },
    { id: 'rose-pine', label: 'Rosé Pine', group: 'dark', mode: 'dark',
        colors: ['#151320', '#191724', '#1f1d2e', '#242136', '#1d1b2b', '#2a263e', '#35304d', '#26233a', '#382e47', '#34304a', '#50486c',
            '#e0def4', '#c4c1de', '#908caa', '#6e6a86', '#7fa1bf', '#956a7a', '#a87c8c', '#7caca6', '#cca672', '#c47a8c', '#a693c2'] },
    { id: 'kanagawa-wave', label: 'Kanagawa Wave', group: 'dark', mode: 'dark',
        colors: ['#181820', '#1f1f28', '#252530', '#2a2a37', '#23232e', '#313140', '#3c3c4f', '#2c2c3a', '#363a52', '#39394b', '#54546d',
            '#dcd7ba', '#c8c093', '#9a9684', '#727169', '#7494bd', '#526a99', '#647db0', '#80a678', '#c9ae76', '#c2747d', '#9180ad'] },
    { id: 'catppuccin-latte', label: 'Catppuccin Latte', group: 'light', mode: 'light',
        colors: ['#eff1f5', '#e6e9ef', '#dce0e8', '#f6f8fb', '#e2e6ee', '#e8ebf2', '#dce0ea', '#dde2ec', '#cfd8ea', '#ccd0da', '#bcc0cc',
            '#3c3f56', '#52566e', '#686c84', '#8c8fa1', '#2c63b5', '#2759a8', '#1f4b91', '#347d43', '#a36a1b', '#b83c54', '#7246b3'],
        ansi: {
            black: '#4c4f69', red: '#c4384f', green: '#387e3c', yellow: '#a66d14', blue: '#2960b5', magenta: '#7d49b8', cyan: '#1d7b85', white: '#6c6f85',
            brightBlack: '#7c7f93', brightRed: '#d20f39', brightGreen: '#408f34', brightYellow: '#b87410', brightBlue: '#1e66f5', brightMagenta: '#8839ef', brightCyan: '#179299', brightWhite: '#3c3f56',
            cursorAccent: '#eff1f5',
        } },
    { id: 'solarized-light', label: 'Solarized Light', group: 'light', mode: 'light',
        colors: ['#fdf6e3', '#f5eed9', '#eee8d5', '#fffaf0', '#ece5d0', '#f2ebd7', '#e6dec8', '#e9e2cd', '#dce4d8', '#ddd6c1', '#c9c1aa',
            '#45585f', '#586e75', '#657b83', '#93a1a1', '#2374ad', '#1f699e', '#185887', '#4d8024', '#9e6d08', '#b83c38', '#6264b0'],
        ansi: {
            black: '#073642', red: '#c9332f', green: '#647c08', yellow: '#a17300', blue: '#2678b8', magenta: '#b83372', cyan: '#1f857e', white: '#586e75',
            brightBlack: '#657b83', brightRed: '#cb4b16', brightGreen: '#587d1a', brightYellow: '#8f6700', brightBlue: '#216ea8', brightMagenta: '#6c71c4', brightCyan: '#2aa198', brightWhite: '#3b4d54',
            cursorAccent: '#fdf6e3',
        } },
    { id: 'silver', label: 'Silver', group: 'light', mode: 'light',
        colors: ['#f4f5f7', '#eceef2', '#e4e7ec', '#fbfcfd', '#e6e9ef', '#eef0f4', '#e2e5ec', '#e4e8ef', '#d5e0f0', '#d4d8e0', '#bcc3cf',
            '#242933', '#475060', '#646f82', '#8c96a8', '#2b65a8', '#255896', '#1d487d', '#2f7a4d', '#9e681c', '#b33e4c', '#6b51a3'],
        ansi: {
            black: '#242933', red: '#bd3746', green: '#2c7848', yellow: '#996612', blue: '#2560a8', magenta: '#7c4ba3', cyan: '#1b7a85', white: '#5a6475',
            brightBlack: '#6b7588', brightRed: '#cf2b3e', brightGreen: '#26874a', brightYellow: '#ad710d', brightBlue: '#1f6ad1', brightMagenta: '#8b4ec2', brightCyan: '#168a96', brightWhite: '#242933',
            cursorAccent: '#f4f5f7',
        } },
] as const;

export type AppearanceTheme = typeof palettes[number]['id'] | 'tabby';
export type PluginPalette = typeof palettes[number];
export const workbenchSurfaces = ':is(oneai-projects, oneai-status, oneai-overlay, .oneai-tooltip)';
const themeKey = 'tabby-oneai.appearance.theme.v1';
const pluginThemeKey = 'tabby-oneai.appearance.plugin-theme.v1';
const syncTabbyKey = 'tabby-oneai.appearance.sync-tabby.v1';
const fontKey = 'tabby-oneai.appearance.font.v1';
const fontSizeKey = 'tabby-oneai.appearance.font-size.v1';
export const defaultInterfaceFontSize = 13;
export const interfaceFontSizeRange = { min: 11, max: 20 };
export const defaultMonoLetterSpacing = -0.9;
export const defaultInterfaceLetterSpacing = 0;
export const systemUiFontStack = '"Noto Sans SC", "Segoe UI Variable", "Segoe UI", "HarmonyOS Sans SC", "Sarasa UI SC", "MiSans", "Microsoft YaHei UI", "PingFang SC", "Noto Sans CJK SC", system-ui, -apple-system, sans-serif';
export const defaultInterfaceFontStack = systemUiFontStack;
export const defaultMonoFontStack = '"Cascadia Code", "Cascadia Mono", "JetBrainsMono Nerd Font", "JetBrains Mono", "Sarasa Mono SC", "Maple Mono NF CN", Consolas, "Courier New", monospace';
const wideMonoFontPattern = /(?:maple\s*mono|sarasa\s*(?:mono|term))/i;

const roleIndex = (role: typeof colorRoles[number]) => colorRoles.indexOf(role);

export function paletteById(id: string): PluginPalette | undefined {
    return palettes.find(palette => palette.id === id);
}

export const paletteStyles = palettes.map(({ id, mode, colors }) => `
    app-root[data-oneai-theme="${id}"] ${workbenchSurfaces} {
        color-scheme:${mode};
        --oneai-scheme:${mode};
        --oneai-icon:${mode === 'dark' ? 'invert(1)' : 'none'};
        --oneai-opaque-base:${colors[roleIndex('surface')]};
        ${colorRoles.map((role, index) => `--palette-${role}:${colors[index]};`).join(' ')}
    }
    app-root[data-oneai-theme="${id}"] tab-header { --oneai-tab-running:${colors[roleIndex('accent')]}; --oneai-tab-green:${colors[roleIndex('success')]}; --oneai-tab-confirm:${colors[roleIndex('warning')]}; }`).join('\n');

export const tabbySyncStyles = palettes.map(({ id, mode, colors }) => {
    const canvas = colors[roleIndex('canvas')];
    const surface = colors[roleIndex('surface')];
    const panel = colors[roleIndex('panel')];
    const elevated = colors[roleIndex('elevated')];
    const control = colors[roleIndex('control')];
    const hover = colors[roleIndex('hover')];
    const selected = colors[roleIndex('selected')];
    const line = colors[roleIndex('line')];
    const lineStrong = colors[roleIndex('line-strong')];
    const fg = colors[roleIndex('fg')];
    const fgMuted = colors[roleIndex('fg-muted')];
    const fgSubtle = colors[roleIndex('fg-subtle')];
    const fgFaint = colors[roleIndex('fg-faint')];
    const accent = colors[roleIndex('accent')];
    const primary = colors[roleIndex('primary')];
    const success = colors[roleIndex('success')];
    const warning = colors[roleIndex('warning')];
    const danger = colors[roleIndex('danger')];
    return `
    body[data-oneai-sync-tabby="${id}"],
    body[data-oneai-sync-tabby="${id}"] app-root {
        color-scheme:${mode};
        --body-bg:${canvas};
        --bs-body-bg:${canvas};
        --bs-body-color:${fg};
        --bs-border-color:${line};
        --bs-secondary-bg:${surface};
        --bs-tertiary-bg:${panel};
        --theme-bg:${surface};
        --theme-bg-less:${canvas};
        --theme-bg-less-2:${canvas};
        --theme-bg-more:${panel};
        --theme-bg-more-2:${elevated};
        --theme-fg:${fg};
        --theme-fg-more:${fg};
        --theme-fg-more-2:${fg};
        --theme-fg-less:${fgSubtle};
        --theme-fg-less-2:${fgFaint};
        --theme-primary:${primary};
        --theme-secondary:${control};
        --theme-info:${accent};
        --theme-success:${success};
        --theme-warning:${warning};
        --theme-danger:${danger};
        --oneai-tabbar-bg:${panel};
        --oneai-tabbar-line:${line};
        --oneai-tabbar-fg:${fg};
        --oneai-tabbar-fg-subtle:${fgSubtle};
        --oneai-tabbar-hover:${hover};
        background-color:${canvas}!important;
        color:${fg}!important;
    }
    body[data-oneai-sync-tabby="${id}"] app-root > .window,
    body[data-oneai-sync-tabby="${id}"] app-root > .window > .content {
        background-color:${canvas}!important;
        color:${fg};
    }
    body[data-oneai-sync-tabby="${id}"] app-root .tab-bar {
        background:${panel}!important;
        border-bottom:1px solid ${line}!important;
        color:${fgMuted};
    }
    body[data-oneai-sync-tabby="${id}"] app-root tab-header {
        background:transparent!important;
        color:${fgSubtle}!important;
    }
    body[data-oneai-sync-tabby="${id}"] app-root tab-header:hover {
        background:${hover}!important;
        color:${fg}!important;
    }
    body[data-oneai-sync-tabby="${id}"] app-root tab-header.active {
        background:${surface}!important;
        color:${fg}!important;
    }
    body[data-oneai-sync-tabby="${id}"] app-root .tab-bar .btn-tab-bar,
    body[data-oneai-sync-tabby="${id}"] app-root window-controls button {
        color:${fgSubtle};
    }
    body[data-oneai-sync-tabby="${id}"] app-root .tab-bar .btn-tab-bar:hover,
    body[data-oneai-sync-tabby="${id}"] app-root window-controls button:hover {
        background:${hover};
        color:${fg};
    }
    body[data-oneai-sync-tabby="${id}"] app-root split-tab > .divider,
    body[data-oneai-sync-tabby="${id}"] app-root .divider {
        background-color:${line}!important;
    }
    body[data-oneai-sync-tabby="${id}"] app-root terminal-tab,
    body[data-oneai-sync-tabby="${id}"] app-root .content-tab,
    body[data-oneai-sync-tabby="${id}"] app-root .xterm,
    body[data-oneai-sync-tabby="${id}"] app-root .xterm-viewport,
    body[data-oneai-sync-tabby="${id}"] app-root .xterm-screen {
        background-color:${canvas}!important;
    }
    body[data-oneai-sync-tabby="${id}"] .modal-content,
    body[data-oneai-sync-tabby="${id}"] .dropdown-menu {
        background-color:${surface}!important;
        color:${fg}!important;
        border-color:${lineStrong}!important;
    }
    body[data-oneai-sync-tabby="${id}"] .dropdown-item:hover,
    body[data-oneai-sync-tabby="${id}"] .list-group-item-action:hover {
        background-color:${hover}!important;
        color:${fg}!important;
    }
    body[data-oneai-sync-tabby="${id}"] .list-group-item.active,
    body[data-oneai-sync-tabby="${id}"] .nav-pills .nav-link.active {
        background-color:${selected}!important;
        color:${fg}!important;
    }`;
}).join('\n');

function storedValue(key: string): string {
    try { return localStorage.getItem(key) ?? ''; }
    catch { return ''; }
}

function customFontSize(size: number): number {
    const { min, max } = interfaceFontSizeRange;
    return Math.max(min, Math.min(max, Math.round(size)));
}

@Injectable()
export class WorkbenchAppearance {
    private readonly changed = new BehaviorSubject<void>(undefined);
    readonly changed$ = merge(this.changed, this.config.changed$);
    theme: AppearanceTheme = this.initialTheme();
    pluginTheme: PluginPalette['id'] = this.initialPluginTheme();
    syncTabby: boolean = this.initialSyncTabby();
    fontFamily = storedValue(fontKey);
    fontSize = this.initialFontSize();

    constructor(@Inject(ConfigService) private readonly config: HostConfig) {}

    activeSyncedPalette(): PluginPalette | undefined {
        if (this.theme === 'tabby' || !this.syncTabby) return undefined;
        return paletteById(this.theme);
    }

    paletteColors(palette: PluginPalette): {
        id: PluginPalette['id'];
        canvas: string;
        fg: string;
        fgMuted: string;
        accent: string;
        selected: string;
        mode: 'dark' | 'light';
        ansi?: TerminalAnsiPalette;
    } {
        return {
            id: palette.id,
            canvas: palette.colors[roleIndex('canvas')],
            fg: palette.colors[roleIndex('fg')],
            fgMuted: palette.colors[roleIndex('fg-muted')],
            accent: palette.colors[roleIndex('accent')],
            selected: palette.colors[roleIndex('selected')],
            mode: palette.mode,
            ansi: 'ansi' in palette ? palette.ansi : undefined,
        };
    }

    isWideMonoActive(): boolean {
        return Boolean(this.fontFamily) && wideMonoFontPattern.test(this.fontFamily);
    }

    get letterSpacing(): number {
        return this.isWideMonoActive() ? defaultMonoLetterSpacing : defaultInterfaceLetterSpacing;
    }

    get wordSpacing(): number {
        const spacing = this.letterSpacing;
        if (!this.isWideMonoActive() || spacing >= 0) return 0;
        return Math.max(-3.6, Math.round(spacing * 2.6 * 10) / 10);
    }

    setFontSize(size: number): void {
        if (!Number.isFinite(size)) return;
        const clamped = customFontSize(size);
        localStorage.setItem(fontSizeKey, String(clamped));
        this.fontSize = clamped;
        this.changed.next();
    }

    resetFontSize(): void {
        localStorage.setItem(fontSizeKey, String(defaultInterfaceFontSize));
        this.fontSize = defaultInterfaceFontSize;
        this.changed.next();
    }

    resetTypography(): void {
        localStorage.setItem(fontSizeKey, String(defaultInterfaceFontSize));
        localStorage.setItem(fontKey, '');
        this.fontSize = defaultInterfaceFontSize;
        this.fontFamily = '';
        this.changed.next();
    }

    setTheme(theme: AppearanceTheme): void {
        localStorage.setItem(themeKey, theme);
        this.theme = theme;
        if (theme !== 'tabby') {
            this.pluginTheme = theme;
            localStorage.setItem(pluginThemeKey, theme);
        }
        this.changed.next();
    }

    setThemeSource(source: 'plugin' | 'tabby'): void {
        if (source === 'tabby') {
            this.setTheme('tabby');
        } else {
            this.setTheme(this.pluginTheme);
        }
    }

    setSyncTabby(enabled: boolean): void {
        localStorage.setItem(syncTabbyKey, enabled ? '1' : '0');
        this.syncTabby = enabled;
        this.changed.next();
    }

    setFontFamily(fontFamily: string): void {
        localStorage.setItem(fontKey, fontFamily);
        this.fontFamily = fontFamily;
        this.changed.next();
    }

    private initialTheme(): AppearanceTheme {
        const id = storedValue(themeKey);
        if (!id || id === 'tabby') return 'tabby';
        if (id === 'kiro-dark') return 'dracula';
        return palettes.find(palette => palette.id === id)?.id ?? 'dracula';
    }

    private initialPluginTheme(): PluginPalette['id'] {
        const saved = storedValue(pluginThemeKey);
        if (saved) {
            const matched = palettes.find(palette => palette.id === saved)?.id;
            if (matched) return matched;
        }
        if (this.theme !== 'tabby') return this.theme;
        return 'tokyo-night';
    }

    private initialSyncTabby(): boolean {
        const saved = storedValue(syncTabbyKey);
        if (saved === '0' || saved === 'false') return false;
        if (saved === '1' || saved === 'true') return true;
        return true;
    }

    private initialFontSize(): number {
        const raw = storedValue(fontSizeKey);
        if (!raw) return defaultInterfaceFontSize;
        const numeric = Number(raw);
        if (Number.isFinite(numeric) && numeric > 0) return customFontSize(numeric);
        try {
            const legacy = JSON.parse(raw) as { followTabby?: boolean; custom?: number } | null;
            if (legacy && legacy.followTabby === false && typeof legacy.custom === 'number' && Number.isFinite(legacy.custom)) {
                return customFontSize(legacy.custom);
            }
        } catch { /* Fall back to the independent default font size. */ }
        return defaultInterfaceFontSize;
    }
}
