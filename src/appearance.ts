import { Inject, Injectable } from '@angular/core';
import { BehaviorSubject, merge } from 'rxjs';
import { ConfigService } from './host';
import type { HostConfig } from './host';

// Palette values from OneAI, adapted to plugin surfaces. See THIRD_PARTY_NOTICES.md.
const colorRoles = [
    'canvas', 'surface', 'panel', 'elevated', 'muted', 'control', 'control-hover', 'hover', 'selected', 'line', 'line-strong',
    'fg', 'fg-muted', 'fg-subtle', 'fg-faint', 'accent', 'primary', 'primary-hover', 'success', 'warning', 'danger', 'violet',
] as const;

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
] as const;

export type AppearanceTheme = typeof palettes[number]['id'] | 'tabby';
export const workbenchSurfaces = ':is(oneai-projects, oneai-status, oneai-overlay, .oneai-tooltip)';
const themeKey = 'tabby-oneai.appearance.theme.v1';
const fontKey = 'tabby-oneai.appearance.font.v1';
const fontSizeKey = 'tabby-oneai.appearance.font-size.v1';
const letterSpacingKey = 'tabby-oneai.appearance.letter-spacing.v1';
export const defaultInterfaceFontSize = 13;
export const interfaceFontSizeRange = { min: 11, max: 24 };
export const defaultMonoLetterSpacing = -0.9;
export const defaultInterfaceLetterSpacing = 0;
export const interfaceLetterSpacingRange = { min: -1.2, max: 1.2, step: 0.1 };
export const systemUiFontStack = '"Noto Sans SC", "Segoe UI Variable", "Segoe UI", "HarmonyOS Sans SC", "Sarasa UI SC", "MiSans", "Microsoft YaHei UI", "PingFang SC", "Noto Sans CJK SC", system-ui, -apple-system, sans-serif';
export const defaultInterfaceFontStack = systemUiFontStack;
export const defaultMonoFontStack = '"Cascadia Code", "Cascadia Mono", "JetBrainsMono Nerd Font", "JetBrains Mono", "Sarasa Mono SC", "Maple Mono NF CN", Consolas, "Courier New", monospace';
const wideMonoFontPattern = /(?:maple\s*mono|sarasa\s*(?:mono|term))/i;

export const paletteStyles = palettes.map(({ id, mode, colors }) => `
    app-root[data-oneai-theme="${id}"] ${workbenchSurfaces} {
        --oneai-scheme:${mode};
        --oneai-icon:${mode === 'dark' ? 'invert(1)' : 'none'};
        ${colorRoles.map((role, index) => `--palette-${role}:${colors[index]};`).join(' ')}
    }
    app-root[data-oneai-theme="${id}"] tab-header { --oneai-tab-running:${colors[colorRoles.indexOf('accent')]}; --oneai-tab-green:${colors[colorRoles.indexOf('success')]}; }`).join('\n');

function storedValue(key: string): string {
    try { return localStorage.getItem(key) ?? ''; }
    catch { return ''; }
}

function customFontSize(size: number): number {
    const { min, max } = interfaceFontSizeRange;
    return Math.max(min, Math.min(max, Math.round(size)));
}

function customLetterSpacing(spacing: number): number {
    const { min, max } = interfaceLetterSpacingRange;
    return Math.round(Math.max(min, Math.min(max, spacing)) * 10) / 10;
}

@Injectable()
export class WorkbenchAppearance {
    private readonly changed = new BehaviorSubject<void>(undefined);
    readonly changed$ = merge(this.changed, this.config.changed$);
    theme: AppearanceTheme = this.initialTheme();
    fontFamily = storedValue(fontKey);
    fontSize = this.initialFontSize();
    private customSpacing = this.initialLetterSpacing();

    constructor(@Inject(ConfigService) private readonly config: HostConfig) {}

    get isAutoLetterSpacing(): boolean {
        return this.customSpacing === undefined;
    }

    isWideMonoActive(): boolean {
        return Boolean(this.fontFamily) && wideMonoFontPattern.test(this.fontFamily);
    }

    get autoLetterSpacing(): number {
        return this.isWideMonoActive() ? defaultMonoLetterSpacing : defaultInterfaceLetterSpacing;
    }

    get letterSpacing(): number {
        return this.customSpacing ?? this.autoLetterSpacing;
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

    setLetterSpacing(spacing: number): void {
        if (!Number.isFinite(spacing)) return;
        const clamped = customLetterSpacing(spacing);
        localStorage.setItem(letterSpacingKey, String(clamped));
        this.customSpacing = clamped;
        this.changed.next();
    }

    resetLetterSpacing(): void {
        localStorage.removeItem(letterSpacingKey);
        this.customSpacing = undefined;
        this.changed.next();
    }

    setTheme(theme: AppearanceTheme): void {
        localStorage.setItem(themeKey, theme);
        this.theme = theme;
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

    private initialLetterSpacing(): number | undefined {
        const raw = storedValue(letterSpacingKey);
        if (!raw) return undefined;
        const numeric = Number(raw);
        return Number.isFinite(numeric) ? customLetterSpacing(numeric) : undefined;
    }
}
