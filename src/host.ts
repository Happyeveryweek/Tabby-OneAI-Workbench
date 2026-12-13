import type { Injector, Type } from '@angular/core';
import type { Observable } from 'rxjs';

export interface LocalProfile {
    id: string;
    type: 'local';
    name: string;
    icon?: string;
    color?: string;
    disableDynamicTitle: boolean;
    behaviorOnSessionEnd: 'auto' | 'keep' | 'close';
    options: { command: string; args: string[]; cwd?: string; env?: Record<string, string> };
}

export interface Tab {
    readonly destroyed$: Observable<void>;
    icon: string | null;
    color: string | null;
    readonly title?: string;
    readonly customTitle?: string;
    setTitle(title: string): void;
    readonly profile?: LocalProfile;
    readonly session?: Session | null;
    readonly sessionChanged$?: Observable<Session | null>;
    readonly effectivelyPinned?: boolean;
    readonly output$?: Observable<string>;
    readonly frontend?: {
        readonly title$: Observable<string>;
        readonly input$?: Observable<Buffer | string>;
        readonly xterm?: TerminalScreen;
        supportsBracketedPaste?(): boolean;
        focus?(): void;
    };
    readonly frontendReady$?: Observable<void>;
    readonly initialized$?: Observable<void>;
    readonly recoveryStateChangedHint?: { next(): void };
    frontendIsReady?: boolean;
    savedState?: unknown;
    getRecoveryToken?(options?: { includeState?: boolean }): Promise<Record<string, unknown> | null>;
    sendInput?(data: string): void;
    getAllTabs?(): Tab[];
    getFocusedTab?(): Tab | null;
    focus?(tab: Tab): void;
    canClose?(): Promise<boolean>;
    destroy?(skipDestroyedEvent?: boolean): void;
    readonly focusChanged$?: Observable<Tab>;
}

export interface TerminalLinkHandler {
    allowNonHttpProtocols?: boolean;
    activate(event: MouseEvent, text: string, range?: unknown): void;
    hover?(event: MouseEvent, text: string, range?: unknown): void;
    leave?(event: MouseEvent, text: string, range?: unknown): void;
}

export interface TerminalScreen {
    readonly rows: number;
    readonly element?: HTMLElement;
    readonly options?: {
        linkHandler?: TerminalLinkHandler | null;
        theme?: {
            background?: string;
            foreground?: string;
            cursor?: string;
            selectionBackground?: string;
            [key: string]: unknown;
        };
    };
    readonly buffer: {
        readonly active: {
            readonly type?: 'normal' | 'alternate';
            readonly baseY: number;
            readonly viewportY?: number;
            readonly cursorY: number;
            getLine(index: number): { translateToString(trimRight: boolean): string } | undefined;
        };
    };
    onWriteParsed(listener: () => void): { dispose(): void };
    scrollToBottom?(): void;
    scrollToLine?(line: number): void;
}

interface Session {
    readonly open: boolean;
    readonly closed$: Observable<void>;
    readonly destroyed$: Observable<void>;
}

interface App {
    readonly tabs: Tab[];
    readonly activeTab: Tab | null;
    readonly ready$: Observable<void>;
    readonly tabsChanged$: Observable<void>;
    readonly activeTabChange$: Observable<Tab | null>;
    getParentTab(tab: Tab): Tab | null;
    selectTab(tab: Tab | null): void;
    openNewTabRaw<T extends Tab>(params: { type: Type<T> }): T;
    closeTab?(tab: Tab, checkCanClose?: boolean, ignorePinned?: boolean): Promise<void>;
    closeWindow?(): Promise<void>;
}

interface Profiles {
    openNewTabForProfile(profile: LocalProfile): Promise<Tab | null>;
}

interface Platform {
    pickDirectory(): Promise<string | null>;
    setClipboard(content: { text: string }): void;
    showMessageBox(options: {
        type: 'warning' | 'error';
        message: string;
        detail?: string;
        buttons: string[];
        defaultId?: number;
        cancelId?: number;
    }): Promise<{ response: number }>;
    listFonts(): Promise<string[]>;
    openPath?(path: string): void;
    showItemInFolder?(path: string): void;
}

export interface HostConfig {
    readonly changed$: Observable<void>;
    store: {
        hotkeys: Record<string, unknown>;
        clickableLinks?: { modifier?: string | null };
        terminal: {
            fontFamily: string;
            fontSize: number;
            linePadding: number;
            cursor: string;
            cursorBlink: boolean;
            showTabProfileIcon: boolean;
            hideTabIndex?: boolean;
            colorScheme?: { background?: string; foreground?: string; cursor?: string; selection?: string };
        };
    };
    save(): Promise<void>;
}

// Tabby v1.0.238 resolves these tokens from its installed runtime.
const host = require('tabby-core') as {
    AppService: Type<App>;
    ProfilesService: Type<Profiles>;
    PlatformService: Type<Platform>;
    BaseTabComponent: new (injector: Injector) => Tab;
    ConfigProvider: new () => object;
    ConfigService: Type<HostConfig>;
    HotkeyProvider: new () => object;
    HotkeysService: Type<{ readonly hotkey$: Observable<string>; disable?(): void; enable?(): void }>;
    ToolbarButtonProvider: new () => object;
};

export const { AppService, ProfilesService, PlatformService, BaseTabComponent, ConfigProvider, ConfigService, HotkeyProvider, HotkeysService, ToolbarButtonProvider } = host;
export type { App, Profiles, Platform };
