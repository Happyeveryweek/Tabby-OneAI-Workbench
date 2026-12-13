import { Inject, Injectable, NgZone, OnDestroy } from '@angular/core';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { posix, win32 } from 'node:path';
import { Subscription } from 'rxjs';
import { cliBrand, cliTabIcon, supportedCli } from './cli-icons';
import { AppService, ConfigService, PlatformService, ProfilesService } from './host';
import type { App, HostConfig, Platform, Profiles, Tab, TerminalLinkHandler, TerminalScreen } from './host';
import { checkDirectory, commandFor, detect, detectAvailableCli, gitBranch, gitStatusProbe, localReadPath, profileFor, profilePrefix, projectLocation, readAgyUsage, resolveProjectLocation, shellProfileFor, wslFileUriToWindowsPath } from './commands';
import type { Command, GitStatus, Project } from './commands';
import { CodexService, codexTerminalTitle, codexTitleOption, defaultAccount, equalPath, isCodex, withinProject } from './codex';
import type { CodexActivity, CodexScope, HistoryEntry } from './codex';
import type { Quota, QuotaPool, QuotaWindow, SessionDetails, UsageEntry } from './codex-data';
import { clip, hasStaleActiveCodexWindow, hasStaleCodexWindow, hasUnprintableTitleChars, isAbortMessage, LiveThroughputTracker, localHistory, mergeCodexQuotas, sessionIdPattern } from './codex-data';
import { CliHistory } from './cli-history';
import type { CliSession } from './cli-history';
import { extractMeterSettingsArg, prepareAgyMeter, recoverAgyMeter, watchAgyMeterFile } from './agy-meter';
import { prepareWslClipboard } from './agy-wsl-clipboard';
import { agyQuotaForModel, agyQuotaSignature, hasStaleActiveAgyWindow, hasStaleAgyWindow, parseAgyUsage, preferAgyQuota } from './agy-status';
import type { AgyStatus } from './agy-status';
import { CliDirectories, configurableCli, directoryVariables } from './cli-directories';
import { WorkbenchI18n } from './i18n';

type TaskStatus = 'starting' | 'running' | 'stopped' | 'failed';
type StatusDisplay = TaskStatus | CodexActivity | 'online' | 'dormant';
const statusLabels: Record<StatusDisplay, string> = {
    starting: 'Starting', running: 'Running', working: 'Running', ready: 'Ready', confirm: 'Confirm',
    online: 'Online', dormant: 'Waiting', error: 'Error', stopped: 'Exited', failed: 'Failed',
};
const statusColors: Record<StatusDisplay, string> = {
    starting: '#b89458', running: '#6699c4', working: '#6699c4', ready: '#73ab82', confirm: '#b89458',
    online: '#73ab82', dormant: '#b89458', error: '#c4727c', stopped: '#7b8696', failed: '#c4727c',
};

interface TaskRecord extends Command {
    id: string;
    projectId: string;
    name: string;
    customTitle?: boolean;
    directory?: string;
    codex?: { accountId: string; sessionId?: string; title?: string };
    cliSession?: HistoryEntry['cli'];
    dataDirectory?: string;
    lastActiveAt?: number;
}

export interface Task extends TaskRecord {
    status: TaskStatus;
    dormant?: boolean;
    activity?: CodexActivity;
    unread: boolean;
    error?: string;
    detail?: SessionDetails;
    promptCount?: number;
    refreshing?: boolean;
    refreshMessage?: string;
    startedAt?: number;
    turnStartedAt?: number;
}

export interface DiscoveredProject {
    directory: string;
    name: string;
    distro?: string;
    totalSessions: number;
    updatedAt: number;
    clis: Array<{ executable: string; name: string; icon: string; count: number }>;
    summary: string;
    existingProjectId?: string;
    removedProjectId?: string;
}

export interface ProjectUsageCacheEntry {
    projectId: string;
    touchedAt: number;
    loadedAt: number;
    seq: number;
    limited: boolean;
    sessions: HistoryEntry[];
    rows: Map<string, UsageEntry[]>;
}

export interface ProjectCandidateReport {
    rawPath: string;
    normalizedPath: string;
    distro?: string;
    folderName: string;
    status: 'empty' | 'valid' | 'duplicate' | 'removed' | 'invalid';
    message?: string;
    branch?: string;
    existingProjectId?: string;
    existingProjectName?: string;
    removedProjectId?: string;
    removedProjectName?: string;
    discovered?: DiscoveredProject;
    warningKind?: 'cross-drive' | 'wsl-unc-in-win' | 'wsl-other-distro';
    warningMessage?: string;
    suggestedDistro?: string;
    suggestedPath?: string;
    suggestedLabel?: string;
}

export function isTaskActiveExecution(task: Task): boolean {
    const state = statusDisplay(task);
    return state === 'working' || state === 'confirm' || state === 'starting';
}

export function statusDisplay(task: Task): StatusDisplay {
    if (task.status === 'starting' && task.dormant) return 'dormant';
    return task.status === 'running' ? task.activity ?? 'online' : task.status;
}

export function taskStatusLabel(task: Task): string { return statusLabels[statusDisplay(task)]; }

export function isTrackedAiTask(task: Pick<Task, 'executable' | 'codex' | 'cliSession'>): boolean {
    if (task.codex || task.cliSession) return true;
    const exec = cliBrand(task.executable)?.executable;
    return Boolean(exec && supportedCli.some(item => item.executable === exec));
}

/** Strip terminal escape sequences while keeping printable characters and line breaks. */
export function stripTerminalEscapes(chunk: string): string {
    return chunk
        .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
        .replace(/\x1b[PX^_][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
        .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
        .replace(/\x9b[0-?]*[ -/]*[@-~]/g, '')
        .replace(/\x1b[@-Z\\-_]/g, '');
}

/** Strip terminal escape and control sequences to check for printable output. */
export function hasVisibleTerminalText(chunk: string): boolean {
    const plain = stripTerminalEscapes(chunk).replace(/[\x00-\x1f\x7f]/g, '');
    return /\S/.test(plain);
}

/** Check whether an interactive CLI update prompt currently has "Update now" selected on screen. */
export function screenHasSelectedUpdateNow(screen?: TerminalScreen): boolean {
    if (!screen?.buffer?.active) return false;
    const buffer = screen.buffer.active;
    const bottom = buffer.type === 'alternate' ? screen.rows - 1 : Math.min(screen.rows - 1, buffer.cursorY + 14);
    const lines = Array.from({ length: Math.min(20, bottom + 1) }, (_, offset) =>
        buffer.getLine(buffer.baseY + bottom - offset)?.translateToString(true).trim() ?? '').filter(Boolean);
    if (!lines.length) return false;
    const hasUpdateBanner = lines.some(line =>
        /\b(?:Update\s+available|New\s+version\s+[\w.-]+\s+is\s+available|A\s+new\s+version\s+of\b.*\bis\s+available)\b/i.test(line));
    if (!hasUpdateBanner) return false;
    if (lines.some(line => /^[›>❯●*]\s*(?:\d+[.)]\s*)?(?:Skip|Later|No|Cancel|Ignore|Dismiss)\b/i.test(line))) {
        return false;
    }
    return lines.some(line =>
        /^[›>❯●*]\s*(?:1[.)]\s*)?(?:Update|Upgrade|Install\s+update)(?:\s+now|\s+to\b|\s*\(|$)/i.test(line));
}

export function isCliSelfUpdateCommand(inputLine: string): boolean {
    const trimmed = inputLine.trim();
    return /^(?:\/(?:update|upgrade)|(?:codex|claude|agy|antigravity|opencode|pi|grok|kimi|copilot)\s+(?:update|upgrade|self-update))\s*$/i.test(trimmed);
}

export function isCliReauthCommand(inputLine: string): boolean {
    const trimmed = inputLine.trim();
    return /^\/(?:logout|login|auth|reauth|signin|signout)(?:\s|$)/i.test(trimmed);
}

export function isCliSessionSwitchCommand(inputLine: string): boolean {
    const trimmed = inputLine.trim();
    return /^\/(?:new|clear|resume|switch|conversation)(?:\s|$)/i.test(trimmed);
}

export function isCliExitCommand(inputLine: string): boolean {
    const trimmed = inputLine.trim();
    return /^(?:\/(?:exit|quit|bye)|exit|quit)\s*$/i.test(trimmed);
}

/** Detect xterm/terminal automatic protocol replies so they are not counted as real user input. */
export function isTerminalProtocolReply(data: string): boolean {
    if (!data) return true;
    const stripped = data
        .replace(/\x1b\[[IO]/g, '')
        .replace(/\x1b\[[?>][\d;]*c/g, '')
        .replace(/\x1b\[\d+;\d+R/g, '')
        .replace(/\x1b\[\?\d+u/g, '')
        .replace(/\x1b\[\??\d+;\d+\$y/g, '')
        .replace(/\x1b\]1[012];[^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
        .replace(/\x1bP>[^\x1b]*\x1b\\/g, '');
    return stripped.length === 0;
}

function isUserExitKeystroke(text: string): boolean {
    return text === '\x03'
        || text === '\x04'
        || /^\x1b\[(?:99|100);5(?:[:;][0-9:]*)?u$/.test(text);
}

export function screenHasSelectedReauthCommand(screen?: TerminalScreen): boolean {
    if (!screen?.buffer?.active) return false;
    const buffer = screen.buffer.active;
    const bottom = buffer.type === 'alternate' ? screen.rows - 1 : Math.min(screen.rows - 1, buffer.cursorY + 14);
    for (let offset = 0; offset < Math.min(18, bottom + 1); offset++) {
        const line = buffer.getLine(buffer.baseY + bottom - offset)?.translateToString(true).trim() ?? '';
        if (!line) continue;
        if (/^(?:[│┃▌]\s*)?[>›❯●*]\s*\/(?:logout|login|auth|reauth|signin|signout)(?:\s|$)/i.test(line)) {
            return true;
        }
    }
    return false;
}

export function hasCliSelfUpdateFailure(text: string): boolean {
    const plain = stripTerminalEscapes(text);
    if (/\b(?:(?:Update|Upgrade)\s+ran\s+successfully|Successfully\s+(?:updated|upgraded|installed))\b/i.test(plain)) {
        return false;
    }
    return /\b(?:Update|Upgrade|Install(?:ation)?)\s+failed\b/i.test(plain)
        || /\bcurl:\s*\(\d+\)\s+/i.test(plain)
        || /\bnpm\s+ERR!\b/i.test(plain)
        || /\b(?:EACCES|EPERM|ETIMEDOUT|ECONNREFUSED|ENOTFOUND)\b/.test(plain)
        || /\bPermission\s+denied\b/i.test(plain);
}

/** Decide whether background PTY output should mark an unfocused task as unread. */
export function shouldMarkTaskUnreadOnOutput(
    task: Pick<Task, 'status' | 'activity' | 'unread'> & Partial<Pick<Task, 'executable' | 'codex' | 'cliSession'>>,
    selected: unknown,
    output: string,
    blurredAt?: number,
    now = Date.now(),
): boolean {
    return shouldMarkTaskUnread(task, selected, blurredAt, now) && hasVisibleTerminalText(output);
}

function shouldMarkTaskUnread(
    task: Parameters<typeof shouldMarkTaskUnreadOnOutput>[0],
    selected: unknown,
    blurredAt: number | undefined,
    now: number,
): boolean {
    if (task.status !== 'running' || selected === task || task.unread) return false;
    if (task.activity !== undefined || (task.executable && isTrackedAiTask({ executable: task.executable, codex: task.codex, cliSession: task.cliSession }))) {
        return task.activity === 'working' || task.activity === 'confirm';
    }
    return blurredAt === undefined || now - blurredAt >= 800;
}

function snapshotScreen(screen: TerminalScreen): TerminalScreen {
    const active = screen.buffer.active;
    const lines = new Map<number, ReturnType<typeof active.getLine>>();
    return {
        rows: screen.rows,
        onWriteParsed: listener => screen.onWriteParsed(listener),
        buffer: { active: {
            type: active.type,
            baseY: active.baseY,
            cursorY: active.cursorY,
            getLine(index) {
                if (!lines.has(index)) {
                    const line = active.getLine(index);
                    if (line) {
                        const text = line.translateToString(true);
                        lines.set(index, { translateToString: trim => trim ? text : line.translateToString(false) });
                    } else {
                        lines.set(index, undefined);
                    }
                }
                return lines.get(index);
            },
        } },
    };
}

function pendingOsc(chunk: string, prefix: string, maxLength: number): string {
    const start = chunk.lastIndexOf(prefix);
    if (start >= 0 && chunk.length - start < maxLength) {
        const tail = chunk.slice(start);
        if (!tail.includes('\x07') && !tail.includes('\x1b\\')) return tail;
    }
    for (let size = Math.min(prefix.length - 1, chunk.length); size > 0; size--) {
        if (chunk.endsWith(prefix.slice(0, size))) return chunk.slice(-size);
    }
    return '';
}

const confirmStreamInterruptLine = /(?:^|[\s│┃▌(\[•·▪■▫⬝\u2800-\u28ff])(?:esc|ctrl\+c)\s+(?:(?:again\s+)?to\s+|again\s+to\s+)?interrupt(?:\s|\)|\]|$)|\bsend a message to interrupt\b/i;
const confirmStrongTitleLine = /^[│┃▌┌╭\s]*[△⚠?!●•]*\s*(?:Permission required|Action required|Confirmation required|Approval required|Input required|User input required|Waiting for (?:approval|confirmation|answers?|user input|response)|(?:等待|需要)确认)\b/i;
const confirmPromptText = /\b(?:Do you want to (?:proceed|allow|run|execute|make|apply|create|edit|write|read|delete|remove|modify|use|continue|approve|fetch|open|install)|Would you like to (?:run|execute|make|apply|edit|allow|approve|continue|confirm)|(?:Approve|Allow)\s+(?:this\s+)?(?:command|action|tool|edit|patch|request)|Allow once|Allow always|Always allow|Allow for (?:this )?session|Yes,\s*allow|Yes,\s*proceed|Yes,\s*and\s*(?:don't ask|allow)|Permission required|Waiting for (?:approval|confirmation|answers?|user input)|Question\s+\d+\/\d+|Submit answers?|Type your own answer|Write-in(?:\.\.\.|…))\b|^(?:[│┃▌┌╭]\s*)?Question(?:\s+\d+\/\d+)?(?:\s*:|\s*$)|是否(?:继续|允许|确认|执行)/i;
const confirmOptionLine = /^(?:[│┃▌]\s*)?(?:[›❯>●◉]\s*)?(?:1\.\s*)?(?:Yes(?:,|\b)|Allow\b|Approve\b|Confirm\b|Proceed\b)/i;
const confirmControlsLine = /\b(?:(?:Press\s+)?Enter\s+to\s+(?:confirm|select|submit|approve|allow|continue)|Enter\s+(?:confirm|submit|select|allow|approve)|Esc(?:ape)?\s+to\s+(?:cancel|dismiss|reject|deny|go\s+back|skip)|Esc(?:ape)?\s+(?:dismiss|cancel|skip|reject|deny)|Space\s+(?:to\s+)?(?:toggle|select)|Tab\s+to\s+(?:amend|switch|navigate))\b|(?:↑\/↓|↑↓)|(?:^|\s)(?:\[y\/n\]|\(y\/n\)|\[Y\/n\]|\[y\/N\])(?:\s|$)|按\s*Enter\s*确认/i;
const confirmRejectText = /\b(?:Deny|Reject|Cancel|No(?:,|\b)|Don't allow|Esc(?:ape)?\s+to\s+(?:cancel|dismiss|reject|deny|skip)|Esc(?:ape)?\s+(?:dismiss|cancel|skip|reject|deny)|Enter\s+to\s+(?:confirm|select|submit|approve|allow)|Enter\s+(?:confirm|submit|select|allow|approve)|\[y\/n\]|\(y\/n\)|\[Y\/n\]|\[y\/N\])\b/i;
const idleHardPromptBarLine = /\?\s*for shortcuts\b|\bAsk Codex to do anything\b|\bctrl\+p\s+commands\b|^(?:[│┃▌›>]\s*)?Ask anything(?:…|\.\.\.|,\s*\/\s*for commands)|\bType @ to mention\b/i;
const idleModeFooterLine = /\b(?:accept[- ]edits|acceptEdits|auto-edit)\s*·/i;

function screenBottomRow(screen: TerminalScreen): number {
    const buffer = screen.buffer.active;
    if (buffer.type === 'alternate') return screen.rows - 1;
    for (let row = screen.rows - 1; row >= 0; row--) {
        if (buffer.getLine(buffer.baseY + row)?.translateToString(true).trim()) {
            return row;
        }
    }
    return Math.min(screen.rows - 1, Math.max(0, buffer.cursorY));
}

export function hasConfirmPromptLines(lines: readonly string[]): boolean {
    const nonEmpty = lines.map(line => line.trim()).filter(Boolean);
    if (!nonEmpty.length) return false;
    const bottomFooter = nonEmpty.slice(0, 4);
    if (bottomFooter.some(line => confirmStreamInterruptLine.test(line))) return false;
    const windowLines = nonEmpty.slice(0, 18);
    if (windowLines.some(line => confirmStrongTitleLine.test(line))) return true;
    if (bottomFooter.some(line => idleHardPromptBarLine.test(line))) return false;
    const footerHasControls = bottomFooter.some(line => confirmControlsLine.test(line));
    if (!footerHasControls && bottomFooter.some(line => idleModeFooterLine.test(line))) return false;
    const controlLines = nonEmpty.slice(0, 8);
    const hasControls = footerHasControls || controlLines.some(line => confirmControlsLine.test(line));
    const hasPrompt = windowLines.some(line => confirmPromptText.test(line))
        || (windowLines.some(line => confirmOptionLine.test(line)) && windowLines.some(line => /\b(?:Deny|Reject|No(?:,|\b)|Don't allow|Cancel)\b/i.test(line)));
    if (hasPrompt && hasControls) return true;
    const hasInlinePair = controlLines.some(line =>
        line.length <= 72
        && !/[.。!?]$/.test(line)
        && /\b(?:Allow once|Allow always|Always allow|Yes,\s*allow|Yes,\s*proceed|Approve)\b/i.test(line)
        && confirmRejectText.test(line));
    return hasInlinePair;
}

export function hasScreenConfirmPrompt(screen?: TerminalScreen): boolean {
    if (!screen?.buffer?.active) return false;
    const buffer = screen.buffer.active;
    const bottom = screenBottomRow(screen);
    const lines = Array.from({ length: Math.min(20, bottom + 1) }, (_, offset) =>
        buffer.getLine(buffer.baseY + bottom - offset)?.translateToString(true).trim() ?? '');
    return hasConfirmPromptLines(lines);
}

export function codexScreenIsConfirm(screen?: TerminalScreen): boolean {
    return hasScreenConfirmPrompt(screen);
}

export const codexScreenIsWaiting = codexScreenIsConfirm;

const queuedWorkingPromptLine = /\bPress\s+up\s+to\s+edit\s+queued\s+messages\b|\(alt\+m\s+to\s+send\s+immediately\)/i;
const activeBrailleSpinnerLine = /^[\u2800-\u28ff]\s+\S/;
const backgroundTerminalWaitingLine = /\bWaiting\s+for\s+background\s+terminal\b/i;

function hasActiveWorkingLineAbove(lineAt: (row: number) => string, upperRow: number, workingIndicator: RegExp): boolean {
    let checked = 0;
    for (let r = upperRow - 1; r >= Math.max(0, upperRow - 8) && checked < 5; r--) {
        const text = lineAt(r);
        if (!text) continue;
        checked++;
        if (workingIndicator.test(text) || activeBrailleSpinnerLine.test(text) || queuedWorkingPromptLine.test(text)) {
            return true;
        }
    }
    return false;
}

export function hasScreenInterrupt(screen?: TerminalScreen): boolean {
    if (!screen?.buffer?.active || hasScreenConfirmPrompt(screen)) return false;
    const buffer = screen.buffer.active;
    const bottom = screenBottomRow(screen);
    for (let offset = 0; offset < Math.min(18, bottom + 1); offset++) {
        const line = buffer.getLine(buffer.baseY + bottom - offset)?.translateToString(true).trim() ?? '';
        if (!line) continue;
        if (/(?:^|[\s│┃▌(\[•·▪■▫⬝\u2800-\u28ff])(?:esc|ctrl\+c)\s+(?:(?:again\s+)?to\s+|again\s+to\s+)?(?:interrupt|cancel|stop)(?:\s|\)|\]|$)/i.test(line)
            || /\bsend a message to interrupt\b/i.test(line)
            || /\b(?:Working|Thinking)\s*\([^)]*\besc\b/i.test(line)
            || queuedWorkingPromptLine.test(line)
            || backgroundTerminalWaitingLine.test(line)
            || (offset < 10 && activeBrailleSpinnerLine.test(line))) {
            return true;
        }
    }
    return false;
}

function hasStreamingInterrupt(screen?: TerminalScreen): boolean {
    if (!screen?.buffer?.active) return false;
    const buffer = screen.buffer.active;
    const bottom = screenBottomRow(screen);
    for (let offset = 0; offset < Math.min(16, bottom + 1); offset++) {
        const line = buffer.getLine(buffer.baseY + bottom - offset)?.translateToString(true).trim() ?? '';
        if (!line) continue;
        if (/(?:^|[\s│┃▌(\[•·▪■▫⬝\u2800-\u28ff])(?:esc|ctrl\+c)\s+(?:(?:again\s+)?to\s+)?interrupt(?:\s|\)|\]|$)/i.test(line)
            || /\bsend a message to interrupt\b/i.test(line)
            || /\b(?:Working|Thinking)\s*\([^)]*\besc\b/i.test(line)) {
            return true;
        }
    }
    return false;
}

export function hasScreenAuthPrompt(screen?: TerminalScreen): boolean {
    if (!screen?.buffer?.active || hasStreamingInterrupt(screen) || hasActiveFooterTasks(screen)) return false;
    const buffer = screen.buffer.active;
    const bottom = screenBottomRow(screen);
    const lines: string[] = [];
    for (let offset = 0; offset < Math.min(28, bottom + 1) && lines.length < 24; offset++) {
        const line = buffer.getLine(buffer.baseY + bottom - offset)?.translateToString(true).trim() ?? '';
        if (line) lines.push(line);
    }
    if (!lines.length) return false;
    const joined = lines.join('\n');
    const explicitAuthWaiting = /\bWaiting for (?:authentication|authorization|login|sign[- ]?in|browser|OAuth|callback)\b/i.test(joined)
        || /\b(?:Opening|Open\s+(?:this\s+|the\s+following\s+)?(?:URL|link)\s+in|Complete\s+(?:sign[- ]?in|login|auth(?:entication)?)\s+in)\s+(?:your\s+)?browser\b/i.test(joined)
        || /\b(?:Enter|Paste|Copy)\s+(?:the\s+|your\s+)?(?:authorization|verification|one-time|device|login)\s+code\b/i.test(joined);
    if (explicitAuthWaiting) return true;
    const tail = lines.slice(0, 6).join('\n');
    if (/\?\s*for shortcuts\b|\b(?:accept-edits|acceptEdits|auto-edit|plan|default)\s*·|\bAsk Codex to do anything\b|\bType @ to mention\b|\[Dashboard\]|\bctrl\+p\s+commands\b|^(?:[│┃▌›>]\s*)?Ask anything(?:…|\.\.\.|,\s*\/\s*for commands)/im.test(tail)) {
        return false;
    }
    return /\b(?:Sign in|Log in|Login)\s+(?:with|to|using)\s+(?:Google|Antigravity|GitHub|ChatGPT|OpenAI|Anthropic|Claude|xAI|Grok|Kimi|your\s+account|browser|API|continue|get\s+started)\b/i.test(joined)
        || /\bAuthenticate\s+to\s+(?:continue|get\s+started|use)\b/i.test(joined)
        || /\b(?:Select|Choose)\s+(?:a\s+|your\s+)?(?:login|auth(?:entication)?|sign[- ]?in)\s+(?:method|option|provider)\b/i.test(joined)
        || /\b(?:Authentication|Login|Sign[- ]?in)\s+required\b|\bNot\s+(?:logged|signed)\s+in\b|\bPlease\s+(?:log|sign)\s+in\b/i.test(joined)
        || /\b(?:Enter|Paste|Provide)\s+(?:your\s+)?API\s*key\b/i.test(joined)
        || (/\bPress\s+Enter\s+to\s+(?:open|sign\s+in|log\s+in|authenticate)\b/i.test(joined) && /\b(?:auth|login|sign[- ]?in|oauth|browser|account)\b/i.test(joined))
        || (/\bhttps?:\/\/\S+(?:oauth|login|auth|device|authorize|accounts\.google|github\.com\/login)\S*/i.test(joined) && /\b(?:code|browser|authenticate|authorize|sign\s+in|log\s+in|open|visit|paste|cancel)\b/i.test(joined));
}

export function codexScreenIsIdle(screen?: TerminalScreen): boolean {
    if (!screen?.buffer?.active || hasScreenInterrupt(screen)) return false;
    const buffer = screen.buffer.active;
    const bottom = screenBottomRow(screen);
    const lines = Array.from({ length: Math.min(16, bottom + 1) }, (_, offset) =>
        buffer.getLine(buffer.baseY + bottom - offset)?.translateToString(true).trim() ?? '').filter(Boolean);
    return lines.some(line =>
        /^(?:[│┃▌›>❯]\s*)?Ask Codex to do anything\b/i.test(line)
        || (/\bContext\s+\d+(?:\.\d+)?%\s+used\b/i.test(line) && /\b(?:Starting|Ready)\b/i.test(line)));
}

const terminalErrorLine = /^(?:[│┃▌⎿✖✗×!●•]\s*)*(?:Error|API\s*Error|APIError|Provider\s*Error|ProviderError|Retry\s*Error|RetryError|Authentication\s*Error|Permission\s*Error|Rate\s*limit\s*exceeded|Quota\s*exceeded|Request\s*failed|Retry\s*failed|Stream\s*disconnected|Exceeded\s*retry\s*limit|Fatal\s*error|Unhandled\s*error)\b[:：]?/i;
const terminalFatalExitLine = /^(?:thread\s+'[^']*'\s+)?panicked\s+at\b|^(?:TypeError|SyntaxError|ReferenceError|RangeError|EvalError|URIError|AggregateError|RuntimeError|ModuleNotFoundError|ImportError|OSError|ConnectionError|TimeoutError)\s*:|\b(?:account|config|thread|session|auth)\/[a-zA-Z0-9_/-]+\s+failed:|\b(?:command not found|not recognized as the name of a cmdlet|Permission denied|Segmentation fault|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EACCES|EPERM|ENOENT)\b/i;

function isErrorOutputLine(text: string): boolean {
    if (!text || isAbortMessage(text)) return false;
    return terminalErrorLine.test(text)
        || /"status"\s*:\s*"(?:UNAVAILABLE|RESOURCE_EXHAUSTED|INTERNAL|PERMISSION_DENIED|UNAUTHENTICATED)"/i.test(text)
        || /"code"\s*:\s*(?:4\d\d|5\d\d)\b.*"status"\s*:/i.test(text);
}

/** Extract a concise fatal error message from trailing terminal output or screen buffer on unexpected exit. */
export function extractTerminalExitError(rawOutput: string, screen?: TerminalScreen): string | undefined {
    const segmented = rawOutput
        .replace(/\x1b\[\d*(?:;\d*)*[HfJ]/g, '\n')
        .replace(/\x1b\[\?(?:1049|2004|1004|2026)[lh]/g, '\n')
        .replace(/\x1b\[<\d*u/g, '\n')
        .replace(/\r/g, '\n');
    const plain = stripTerminalEscapes(segmented);
    const provider = plain.match(/account\/gatewayOAuth\/read failed:[\s\S]*?model provider\s+["“]([\w.-]+)["”][\s\S]*?no longer configured/i)?.[1];
    if (provider) {
        return `当前账号缺少模型提供方 ${provider}。请用原配置恢复，或在会话历史中只读查看。`;
    }
    const candidates: string[] = [];
    const outputLines = plain.split('\n').map(line => line.trim()).filter(Boolean);
    for (let i = outputLines.length - 1; i >= Math.max(0, outputLines.length - 16); i--) {
        candidates.push(outputLines[i]);
    }
    if (screen?.buffer?.active) {
        const buffer = screen.buffer.active;
        const bottom = buffer.type === 'alternate' ? screen.rows - 1 : Math.min(screen.rows - 1, buffer.cursorY + 12);
        for (let offset = 0; offset < Math.min(16, bottom + 1); offset++) {
            const line = buffer.getLine(buffer.baseY + bottom - offset)?.translateToString(true).trim() ?? '';
            if (line) candidates.push(line);
        }
    }
    for (const line of candidates) {
        if (isAbortMessage(line)) return undefined;
        if (isErrorOutputLine(line) || terminalFatalExitLine.test(line)) {
            const cleaned = line.replace(/\s+/g, ' ').trim();
            return cleaned.length > 180 ? `${cleaned.slice(0, 179)}…` : cleaned;
        }
    }
    return undefined;
}

function hasTrailingError(lines: readonly string[], limit = 6): boolean {
    let checked = 0;
    for (const raw of lines) {
        const text = raw.trim();
        if (!text) continue;
        checked++;
        if (isAbortMessage(text)) return false;
        if (isErrorOutputLine(text)) return true;
        if (checked >= limit) break;
    }
    return false;
}

function hasRecentErrorAbove(lineAt: (row: number) => string, upperRow: number): boolean {
    let checked = 0;
    for (let r = upperRow - 1; r >= Math.max(0, upperRow - 10) && checked < 4; r--) {
        const text = lineAt(r);
        if (!text) continue;
        checked++;
        if (isAbortMessage(text)) return false;
        if (isErrorOutputLine(text)) return true;
    }
    return false;
}

export function hasScreenAbort(screen?: TerminalScreen): boolean {
    if (!screen?.buffer?.active) return false;
    const buffer = screen.buffer.active;
    const bottom = buffer.type === 'alternate' ? screen.rows - 1 : Math.min(screen.rows - 1, buffer.cursorY + 12);
    let checked = 0;
    for (let offset = 0; offset < Math.min(16, bottom + 1) && checked < 10; offset++) {
        const text = buffer.getLine(buffer.baseY + bottom - offset)?.translateToString(true).trim() ?? '';
        if (!text) continue;
        checked++;
        if (isAbortMessage(text)) return true;
        if (isErrorOutputLine(text)) return false;
    }
    return false;
}

export function codexScreenHasError(screen?: TerminalScreen): boolean {
    if (!screen?.buffer?.active) return false;
    const buffer = screen.buffer.active;
    const bottom = buffer.type === 'alternate' ? screen.rows - 1 : Math.min(screen.rows - 1, buffer.cursorY + 12);
    const lines = Array.from({ length: Math.min(14, bottom + 1) }, (_, offset) =>
        buffer.getLine(buffer.baseY + bottom - offset)?.translateToString(true).trim() ?? '');
    return hasTrailingError(lines, 6);
}

export function terminalEditorActivity(screen: TerminalScreen): CodexActivity | undefined {
    const buffer = screen.buffer.active;
    const lineAt = (row: number) => buffer.getLine(buffer.baseY + row)?.translateToString(true).trim() ?? '';
    const border = /^[╭╰┌└]?[─━═]{12,}[╮╯┐┘]?$/;
    const workingBorder = /^[─━═]+\s+(?:[\u2800-\u28ff●•·*▪■▫⬝◦]\s*)?(?:Working|Thinking|Compacting|Auto-compacting|Retrying|Summarizing)\b/i;
    const workingIndicator = /^(?:[\u2800-\u28ff●•·*▪■▫⬝◦]\s*)?(?:Working|Thinking|Compacting|Auto-compacting|Retrying|Summarizing)\b/i;
    const recentBottom = screenBottomRow(screen);
    const recentRows = Array.from({ length: Math.min(20, recentBottom + 1) }, (_, offset) => lineAt(recentBottom - offset));
    if (hasScreenAuthPrompt(screen) || hasConfirmPromptLines(recentRows)) {
        return 'confirm';
    }
    if (recentRows.slice(0, 16).some(line =>
        /(?:^|[\s│┃▌(\[•·▪■▫⬝\u2800-\u28ff])(?:esc|ctrl\+c)\s+(?:(?:again\s+)?to\s+|again\s+to\s+)?(?:interrupt|cancel|stop)(?:\s|\)|\]|$)/i.test(line)
        || queuedWorkingPromptLine.test(line))) {
        return 'working';
    }
    if (hasActiveFooterTasks(screen)) {
        return 'working';
    }
    let lower = -1;
    const startRow = Math.max(screen.rows - 1, Math.min(screen.rows - 1, buffer.cursorY + 12));
    const endRow = Math.max(0, Math.min(buffer.cursorY - 32, screen.rows - 36));
    // Find the live editor at the bottom of the buffer even when the user scrolls up.
    for (let row = startRow; row >= endRow; row--) {
        const line = lineAt(row);
        if (lower < 0) {
            if (border.test(line)) lower = row;
        } else if (lower - row <= 12 && workingBorder.test(line)) {
            return 'working';
        } else if (border.test(line)) {
            if (lower - row <= 12 && hasActiveWorkingLineAbove(lineAt, row, workingIndicator)) return 'working';
            return hasRecentErrorAbove(lineAt, row) ? 'error' : 'ready';
        }
    }
    // Fallback for borderless shaded input boxes (e.g. '>' prompt above '? for shortcuts' or mode footer).
    if (recentRows.some(line => /\?\s*for shortcuts\b|\b(?:accept-edits|acceptEdits|auto-edit|plan|default)\s*·/i.test(line))) {
        for (let row = recentBottom; row >= Math.max(0, recentBottom - 18); row--) {
            const line = lineAt(row);
            if (/^(?:[│┃▌]\s*)?[>›❯](?:\s|$)/.test(line)) {
                if (row > 0 && hasActiveWorkingLineAbove(lineAt, row, workingIndicator)) return 'working';
                return hasRecentErrorAbove(lineAt, row) ? 'error' : 'ready';
            }
        }
    }
}

export function hasActiveFooterTasks(screen?: TerminalScreen): boolean {
    if (!screen?.buffer?.active) return false;
    const buffer = screen.buffer.active;
    const lineAt = (row: number) => buffer.getLine(buffer.baseY + row)?.translateToString(true).trim() ?? '';
    const border = /^[╭╰┌└]?[─━═]{12,}[╮╯┐┘]?$/;
    const bottom = screen.rows - 1;
    const footerRows: string[] = [];
    let hasPromptOrBorderAbove = false;
    for (let row = bottom; row >= Math.max(0, bottom - 22); row--) {
        const line = lineAt(row);
        if (!line) continue;
        if (/^(?:[│┃▌]\s*)?[>›❯](?:\s|$)/.test(line) || border.test(line)) {
            hasPromptOrBorderAbove = true;
            break;
        }
        footerRows.push(line);
        if (footerRows.length >= 16) break;
    }
    if (!hasPromptOrBorderAbove) return false;
    return footerRows.some(line =>
        /(?:·|\s|^)[1-9]\d*\s+(?:tasks?|task\(s\)|subagents?|subagent\(s\)|agents?|agent\(s\)|background\s+tasks?|local\s+agents?)(?:\s|$|·)/i.test(line)
        || (/·\s*\/(?:tasks|subagents|agents)\b/i.test(line) && /\b[1-9]\d*\b/.test(line))
        || /^[\u2800-\u28ff●•·*▪■▫⬝◦]\s+(?:(?:Agent|Subagent|Task|Background\s+task)\s*\(|(?:\[\d{2}:\d{2}:\d{2}\]\s+)?.*\s+(?:running|in progress|working|thinking)\s*$|.*·\s*(?:\d+h\s*)?(?:\d+m\s*)?\d+s\s*$)/i.test(line));
}

export function grokActivity(screen: TerminalScreen): CodexActivity | undefined {
    const buffer = screen.buffer.active;
    const bottom = buffer.type === 'alternate' ? screen.rows - 1 : Math.min(screen.rows - 1, buffer.cursorY + 14);
    const lines = Array.from({ length: Math.min(20, bottom + 1) }, (_, offset) =>
        buffer.getLine(buffer.baseY + bottom - offset)?.translateToString(true).trim() ?? '');
    if (hasScreenAuthPrompt(screen) || hasConfirmPromptLines(lines)
        || lines.some(line => /(?:Allow|Approve|Reject|Deny)\b.*(?:\[y\/n\]|\(y\/n\)|enter to confirm)/i.test(line)
            || /Permission required|Waiting for approval|Waiting for answers/i.test(line))) return 'confirm';
    if (lines.some(line => /(?:^|[\s│┃▌(\[•·▪■▫⬝\u2800-\u28ff])(?:esc|ctrl\+c)\s+(?:to\s+)?(?:interrupt|cancel|stop)(?:\s|\)|\]|$)/i.test(line)
        || /\bsend a message to interrupt\b/i.test(line))) return 'working';
    if (lines.some(line => /\bGrok\s+\d+(?:\.\d+)?\b.*(?:always-approve|auto|plan|default|acceptEdits)/i.test(line)
        || /\[Dashboard\]/i.test(line)
        || /\bWorked for\s+\d/i.test(line))) {
        return hasTrailingError(lines, 6) || lines.some(line => /^Turn failed\b/i.test(line)) ? 'error' : 'ready';
    }
    if (lines.slice(0, 6).some(line => /^[\u2800-\u28ff]\s*(?:Thinking|Working|Running|Executing|Responding|Generating|Searching|Reading|Editing|Retrying)\b/i.test(line))) {
        return 'working';
    }
}

export function copilotActivity(screen: TerminalScreen): CodexActivity | undefined {
    const buffer = screen.buffer.active;
    const bottom = buffer.type === 'alternate' ? screen.rows - 1 : Math.min(screen.rows - 1, buffer.cursorY + 14);
    const lines = Array.from({ length: Math.min(20, bottom + 1) }, (_, offset) =>
        buffer.getLine(buffer.baseY + bottom - offset)?.translateToString(true).trim() ?? '');
    if (hasScreenAuthPrompt(screen) || hasConfirmPromptLines(lines) || lines.some(line => /(?:Allow|Approve|Reject|Deny|Yes,\s*and\s*allow|Permission required|for the rest of session)\b/i.test(line)
        && /(?:Once|Always|Deny|Reject|\[y\/n\]|\(y\/n\)|enter to confirm)/i.test(lines.join(' ')))) return 'confirm';
    if (lines.some(line => /(?:^|[\s│┃▌(\[•·▪■▫⬝\u2800-\u28ff])(?:esc|ctrl\+c)\s+(?:to\s+)?(?:cancel|interrupt|stop)(?:\s|\)|\]|$)/i.test(line))) return 'working';
    if (lines.some(line => /Type @ to mention|shift\+tab\b.*\bmode|\?\s*for shortcuts/i.test(line))) {
        return hasTrailingError(lines, 6) ? 'error' : 'ready';
    }
    if (lines.slice(0, 6).some(line => /^[\u2800-\u28ff]\s*(?:Thinking|Working|Running|Executing|Generating|Searching|Reading|Editing|Compacting|Retrying)\b/i.test(line))) {
        return 'working';
    }
    return terminalEditorActivity(screen);
}

export function parseProgressOsc(chunk: string): CodexActivity | undefined {
    const regex = /\x1b\]9;4;(\d+)(?:;([^\x07\x1b]*))?(?:\x07|\x1b\\)/g;
    let match: RegExpExecArray | null;
    let last: CodexActivity | undefined;
    while ((match = regex.exec(chunk)) !== null) {
        const state = match[1];
        if (state === '1') last = 'working';
        else if (state === '2') last = 'error';
        else if (state === '3' || state === '4') last = 'confirm';
        else if (state === '0' && last !== 'error') last = 'ready';
    }
    return last;
}

export function grokTerminalTitle(text: string): CodexActivity | undefined {
    const value = text.trim();
    if (!value) return undefined;
    if (/\bAction required\b/i.test(value) || /^\[!\]/.test(value)) return 'confirm';
    if (/^[\u2800-\u28ff]/.test(value)) return 'working';
    return undefined;
}

export function parseProgramStatusOsc(chunk: string): CodexActivity | undefined {
    const regex = /\x1b\]7501;([^\x07\x1b]*)(?:\x07|\x1b\\)/g;
    let match: RegExpExecArray | null;
    let last: CodexActivity | undefined;
    while ((match = regex.exec(chunk)) !== null) {
        const body = match[1];
        if (!body || body.startsWith('?')) continue;
        const state = body.split(':').find(part => part.startsWith('state='))?.slice(6);
        if (state === 'working') last = 'working';
        else if (state === 'blocked') last = 'confirm';
        else if (state === 'error') last = 'error';
        else if ((state === 'idle' || state === 'done') && last !== 'error') last = 'ready';
    }
    return last;
}

function parseCompactNumber(raw: string, unit?: string): number {
    const val = parseFloat(raw);
    if (!Number.isFinite(val)) return 0;
    const u = (unit ?? '').toLowerCase();
    return Math.round(val * (u === 'm' ? 1_000_000 : u === 'k' ? 1_000 : 1));
}

export interface TurnErrorGuard {
    turnStartedAt: number;
    clearedLedgerUpdatedAt?: number;
}

/** Guard real-time turn state against stale local ledger errors from prior turns. */
export function resolveLedgerHasError(
    ledgerHasError: boolean | undefined,
    ledgerUpdatedAt: number | undefined,
    guard: TurnErrorGuard | undefined,
    currentActivity: CodexActivity | undefined,
    screenHasAbort = false,
): boolean {
    if (!ledgerHasError || screenHasAbort) return false;
    if (currentActivity === 'working') return false;
    if (guard) {
        if (ledgerUpdatedAt === undefined) return false;
        if (guard.clearedLedgerUpdatedAt !== undefined && ledgerUpdatedAt <= guard.clearedLedgerUpdatedAt) {
            return false;
        }
        if (ledgerUpdatedAt < guard.turnStartedAt - 1000) {
            return false;
        }
    }
    return true;
}

export const promptGateSettleMs = 650;

export function hasScreenStartupLoading(screen?: TerminalScreen): boolean {
    if (!screen?.buffer?.active) return false;
    const buffer = screen.buffer.active;
    const bottom = screenBottomRow(screen);
    const lines = Array.from({ length: Math.min(16, bottom + 1) }, (_, offset) =>
        buffer.getLine(buffer.baseY + bottom - offset)?.translateToString(true).trim() ?? '').filter(Boolean);
    if (!lines.length) return true;
    if (lines.some(line => /\bContext\s+\d+(?:\.\d+)?%\s+used\b/i.test(line) && /\bStarting\b/i.test(line))) {
        return true;
    }
    const hasReadyPrompt = lines.some(line =>
        /^(?:[│┃▌›>❯]\s*)?Ask Codex to do anything\b/i.test(line)
        || /\?\s*for shortcuts\b/i.test(line)
        || /(?:^|\s)ctrl\+p\s+commands(?:\s|$)/i.test(line));
    if (hasReadyPrompt) return false;
    return lines.some(line =>
        /^(?:[\u2800-\u28ff●•·*▪■▫⬝◦]\s*)?(?:Starting|Initializing|Booting|Loading\s+(?:session|conversation|history|workspace|plugins|MCP|tools)|Restoring\s+(?:session|conversation|history)|Connecting\s+to\b)/i.test(line));
}

export function isPromptGateReady(input: {
    now: number;
    lastVisibleOutputAt?: number;
    oscState?: CodexActivity;
    screenStarting?: boolean;
    settleMs?: number;
}): boolean {
    if (input.screenStarting) return false;
    if (input.oscState === 'working' || input.oscState === 'confirm') return false;
    const settleMs = input.settleMs ?? promptGateSettleMs;
    if (input.lastVisibleOutputAt !== undefined && input.now - input.lastVisibleOutputAt < settleMs) {
        return false;
    }
    return true;
}

export function piFooterDetails(screen: TerminalScreen): SessionDetails | undefined {
    const buffer = screen.buffer.active;
    const lineAt = (row: number) => buffer.getLine(buffer.baseY + row)?.translateToString(true).trim() ?? '';
    const startRow = Math.max(screen.rows - 1, Math.min(screen.rows - 1, buffer.cursorY + 12));
    const endRow = Math.max(0, startRow - 12);
    const ctxRegex = /(\d+(?:\.\d+)?)%\/(\d+(?:\.\d+)?)([kKmM])\b(?:\s*\(auto\))?/;
    for (let row = startRow; row >= endRow; row--) {
        const line = lineAt(row);
        const match = ctxRegex.exec(line);
        if (!match) continue;
        const percent = parseFloat(match[1]);
        const window = parseCompactNumber(match[2], match[3]);
        const contextTokens = window > 0 ? Math.round((percent / 100) * window) : undefined;
        const detail: SessionDetails = {
            context: { percent, window: window || undefined, tokens: contextTokens },
        };
        const left = line.slice(0, match.index);
        let total = 0;
        const tokenMatches = left.matchAll(/[↑↓RW]([\d.]+)([kKmM])?\b/g);
        for (const tm of tokenMatches) total += parseCompactNumber(tm[1], tm[2]);
        if (total > 0) detail.tokens = total;

        const right = line.slice(match.index + match[0].length).trim();
        if (right) {
            const withoutProvider = right.replace(/^\([^)]+\)\s*/, '').trim();
            const parts = withoutProvider.split(/\s*•\s*/);
            const modelCandidate = parts[0]?.trim();
            if (modelCandidate && /^[a-zA-Z0-9][\w./:-]*$/.test(modelCandidate)) {
                detail.model = modelCandidate;
            }
            const effortRaw = parts[1]?.replace(/^thinking\s+/i, '').trim().toLowerCase();
            if (effortRaw) {
                detail.effort = effortRaw === 'off' ? undefined : effortRaw;
            }
        }
        return detail;
    }
}

export function openCodeActivity(screen: TerminalScreen): CodexActivity | undefined {
    const buffer = screen.buffer.active;
    const bottom = buffer.type === 'alternate' ? screen.rows - 1 : Math.min(screen.rows - 1, buffer.cursorY + 12);
    const lines = Array.from({ length: Math.min(20, bottom + 1) }, (_, offset) =>
        buffer.getLine(buffer.baseY + bottom - offset)?.translateToString(true).trim() ?? '');
    const footer = lines.slice(0, 6);
    if (hasConfirmPromptLines(lines)
        || lines.some(line => /^[│┃▌\s]*[△⚠]\s*Permission required\b/i.test(line))
        || (lines.some(line => /\bPermission required\b/i.test(line)) && lines.some(line => /\b(?:Allow once|Allow always|Reject)\b/i.test(line)))) {
        return 'confirm';
    }
    if (footer.some(line => /(?:^|[\s│┃▌▪■▫⬝⬞◼◻◾◽•●·◦○◉◌⋯…\u2800-\u28ff]|\[⋯\]\s*)esc\s+(?:(?:again to\s+)?interrupt|stop)(?:\s|$)/i.test(line))) {
        return 'working';
    }
    if (lines.some(line => /^(?:[│┃▌›>]\s*)?Ask anything(?:…|\.\.\.|,\s*\/\s*for commands)/i.test(line)
        || /(?:^|\s)ctrl\+p\s+commands(?:\s|$)/i.test(line))) {
        return hasTrailingError(lines, 8) ? 'error' : 'ready';
    }
}

const projectsKey = 'tabby-oneai.projects.v1';
const tasksKey = 'tabby-oneai.tasks.v1';
const cliCacheKey = 'tabby-oneai.cli-detection.v1';
const legacyHiddenCliKey = 'tabby-oneai.hidden-cli.v1';
const sidebarSnapshotKey = 'tabby-oneai.sidebar-snapshot.v1';
const sidebarSnapshotMaxAgeMs = 7 * 86_400_000;
const cliExecutables = supportedCli.map(cli => cli.executable);
const cliSignature = cliExecutables.join(',') + ':v3';
const recentLimit = 5;

function hiddenCliStorageKey(distro: string | undefined): string {
    const environment = distro ? `wsl:${distro.toLowerCase()}` : 'windows';
    return `tabby-oneai.hidden-cli.v2:${environment}`;
}

function loadHiddenCli(key: string): ReadonlySet<string> | undefined {
    try {
        const stored: unknown = JSON.parse(localStorage.getItem(key) ?? 'null');
        if (Array.isArray(stored)) return new Set(cliExecutables.filter(executable => stored.includes(executable)));
    } catch { /* Invalid or unavailable settings fall back to defaults. */ }
    return undefined;
}

interface CliCacheEntry { id: string; signature: string; available: string[]; }
type ProjectRecord = Project & { removed?: boolean; addedAt?: number; pinned?: boolean };
export interface RemovedSession {
    id: string;
    deleted?: false;
    title: string;
    projectId: string;
    projectName?: string;
    distro?: string;
    executable?: string;
    removedAt: number;
    taskId?: string;
    sessionKey?: string;
    entry?: HistoryEntry;
}
type RemovedSessionRecord = RemovedSession | (Pick<RemovedSession, 'id' | 'taskId' | 'sessionKey'> & { deleted: true });
const removedSessionsKey = 'tabby-oneai.removed-sessions.v1';
const sessionTitlesKey = 'tabby-oneai.session-titles.v1';
const historyId = (distro: string | undefined, account: string, session: string, executable = 'codex') =>
    `${(distro ?? 'windows').toLowerCase()}|${account}|${executable}|${session.toLowerCase()}`;

function codexInteractiveArgs(sessionId?: string): string[] {
    // Inline mode gives Tabby's native selection ownership of mouse drags.
    return ['-c', codexTitleOption, ...(sessionId ? ['resume', sessionId] : []), '--no-alt-screen'];
}

function loadSessionTitles(): Map<string, string> {
    const map = new Map<string, string>();
    try {
        const raw: unknown = JSON.parse(localStorage.getItem(sessionTitlesKey) ?? '{}');
        if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
            for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
                if (typeof key === 'string' && typeof value === 'string' && value.trim()) map.set(key, value.trim());
            }
        }
    } catch { /* Ignore corrupted local storage. */ }
    return map;
}

function load<T extends { id: string }>(key: string): T[] {
    try {
        const data: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
        return Array.isArray(data) ? data.filter(item => typeof item?.id === 'string') : [];
    } catch {
        return [];
    }
}

function save<T extends { id: string }>(key: string, item: T): void {
    localStorage.setItem(key, JSON.stringify([...load<T>(key).filter(entry => entry.id !== item.id), item]));
}

function pruneStoredTasks(records: TaskRecord[]): TaskRecord[] {
    const counts = new Map<string, number>();
    const kept: TaskRecord[] = [];
    const sorted = [...records].sort((a, b) => (b.lastActiveAt ?? 0) - (a.lastActiveAt ?? 0));
    for (const item of sorted) {
        const hasHistoryLink = Boolean(item.cliSession?.id || item.codex?.sessionId);
        if (!hasHistoryLink) {
            if (!isTrackedAiTask(item)) kept.push(item);
            continue;
        }
        const count = (counts.get(item.projectId) ?? 0) + 1;
        counts.set(item.projectId, count);
        if (count <= 12) kept.push(item);
    }
    if (kept.length !== records.length) {
        try { localStorage.setItem(tasksKey, JSON.stringify(kept)); } catch { /* Ignore storage quota errors. */ }
    }
    return kept;
}

export interface RestoredSessionInfo {
    args: string[];
    sessionId?: string;
    codexHome?: string;
    dataDirectory?: string;
}

const restoredCliIdPattern = /^[a-z0-9][a-z0-9_-]{5,100}$/i;

function parsePowerShellQuotedTokens(script: string): string[] {
    const tokens: string[] = [];
    const regex = /'((?:[^']|'')*)'/g;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(script)) !== null) {
        tokens.push(match[1].replace(/''/g, "'"));
    }
    return tokens;
}

export function extractRestoredSessionInfo(
    executable: string,
    options?: { args?: string[]; env?: Record<string, string> },
): RestoredSessionInfo {
    const rawArgs = Array.isArray(options?.args) ? options!.args : [];
    const envMap: Record<string, string> = { ...(options?.env ?? {}) };
    let tokens: string[] = [];
    const encIdx = rawArgs.findIndex(item => item.toLowerCase() === '-encodedcommand');
    if (encIdx >= 0 && typeof rawArgs[encIdx + 1] === 'string') {
        try {
            const script = Buffer.from(rawArgs[encIdx + 1], 'base64').toString('utf16le');
            tokens = parsePowerShellQuotedTokens(script);
        } catch { /* Ignore malformed encoded command. */ }
    } else {
        const sepIdx = rawArgs.indexOf('--');
        tokens = sepIdx >= 0 ? rawArgs.slice(sepIdx + 1) : [...rawArgs];
        const envIdx = tokens.indexOf('env');
        if (envIdx === 0 || envIdx === 1) {
            let cursor = envIdx + 1;
            while (cursor < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[cursor])) {
                const eq = tokens[cursor].indexOf('=');
                envMap[tokens[cursor].slice(0, eq)] = tokens[cursor].slice(eq + 1);
                cursor++;
            }
            tokens = tokens.slice(cursor);
        }
    }
    const brandExec = isCodex(executable) ? 'codex' : (cliBrand(executable)?.executable ?? executable);
    const cli = configurableCli(executable);
    const dataDirectory = cli ? (envMap[directoryVariables[cli]] || (cli === 'kimi' ? envMap.KIMI_SHARE_DIR : undefined)) : undefined;
    const codexHome = envMap.CODEX_HOME || undefined;

    if (brandExec === 'codex') {
        for (let i = 0; i < tokens.length - 1; i++) {
            if (tokens[i] === 'resume' && sessionIdPattern.test(tokens[i + 1])) {
                return { args: [], sessionId: tokens[i + 1], codexHome, dataDirectory };
            }
        }
        return { args: [], codexHome, dataDirectory };
    }

    const flagFor = (exec: string): string | undefined =>
        exec === 'agy' ? '--conversation'
            : (exec === 'claude' || exec === 'grok' || exec === 'copilot') ? '--resume'
            : (exec === 'opencode' || exec === 'kimi' || exec === 'pi') ? '--session'
            : undefined;
    const flag = flagFor(brandExec);
    if (flag) {
        for (let i = 0; i < tokens.length; i++) {
            const token = tokens[i];
            let value: string | undefined;
            if (token === flag && i + 1 < tokens.length) value = tokens[i + 1];
            else if (token.startsWith(flag + '=')) value = token.slice(flag.length + 1);
            if (!value) continue;
            if (brandExec === 'pi') {
                const uuid = value.match(/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})(?=\.jsonl$)/i)?.[1];
                return { args: [flag, value], sessionId: uuid, codexHome, dataDirectory };
            }
            if (restoredCliIdPattern.test(value)) {
                return { args: [flag, value], sessionId: value, codexHome, dataDirectory };
            }
        }
    }
    return { args: [], codexHome, dataDirectory };
}

const unsafeTerminalControlChars = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/;

export type BackfillRejectReason = 'no-session' | 'not-ready' | 'bracketed-unsupported' | 'control-chars' | 'empty';

export function hasUnsafeTerminalControlChars(text: string): boolean {
    return unsafeTerminalControlChars.test(text);
}

const sessionOpenTimeoutMessage = 'Tabby 未报告终端已启动。请检查终端输出。';

function quotaWindowEqual(a?: QuotaWindow, b?: QuotaWindow): boolean {
    if (a === b) return true;
    if (!a || !b) return false;
    return a.remaining === b.remaining && a.resetsAt === b.resetsAt;
}

function quotaPoolEqual(a: QuotaPool, b: QuotaPool): boolean {
    return a.id === b.id
        && a.label === b.label
        && Boolean(a.active) === Boolean(b.active)
        && quotaWindowEqual(a.fiveHour, b.fiveHour)
        && quotaWindowEqual(a.weekly, b.weekly);
}

function quotaEqual(a?: Quota, b?: Quota): boolean {
    if (a === b) return true;
    if (!a || !b) return false;
    if (a.source !== b.source
        || a.activePool !== b.activePool
        || a.updatedAt !== b.updatedAt
        || a.account?.email !== b.account?.email
        || a.account?.plan !== b.account?.plan
        || a.account?.workspace !== b.account?.workspace
        || a.account?.creditsBalance !== b.account?.creditsBalance
        || !quotaWindowEqual(a.fiveHour, b.fiveHour)
        || !quotaWindowEqual(a.weekly, b.weekly)) {
        return false;
    }
    const ap = a.pools ?? [];
    const bp = b.pools ?? [];
    if (ap.length !== bp.length) return false;
    for (let i = 0; i < ap.length; i++) {
        if (!quotaPoolEqual(ap[i], bp[i])) return false;
    }
    return true;
}

export function sessionDetailEqual(a?: SessionDetails, b?: SessionDetails): boolean {
    if (a === b) return true;
    if (!a || !b) return false;
    if (a.title !== b.title
        || a.summary !== b.summary
        || a.model !== b.model
        || a.effort !== b.effort
        || a.tokens !== b.tokens
        || a.promptCount !== b.promptCount
        || Boolean(a.hasError) !== Boolean(b.hasError)
        || a.updatedAt !== b.updatedAt) {
        return false;
    }
    if (a.context?.tokens !== b.context?.tokens
        || a.context?.window !== b.context?.window
        || a.context?.percent !== b.context?.percent) {
        return false;
    }
    if (a.liveUsage?.inputTokens !== b.liveUsage?.inputTokens
        || a.liveUsage?.cachedInputTokens !== b.liveUsage?.cachedInputTokens
        || a.liveUsage?.cacheCreationTokens !== b.liveUsage?.cacheCreationTokens
        || a.liveUsage?.outputTokens !== b.liveUsage?.outputTokens
        || a.liveUsage?.reasoningOutputTokens !== b.liveUsage?.reasoningOutputTokens
        || a.liveUsage?.totalTokens !== b.liveUsage?.totalTokens
        || a.liveUsage?.costUsd !== b.liveUsage?.costUsd
        || a.liveUsage?.apiDurationMs !== b.liveUsage?.apiDurationMs) {
        return false;
    }
    if (a.throughput?.tps !== b.throughput?.tps
        || a.throughput?.mode !== b.throughput?.mode
        || a.throughput?.updatedAt !== b.throughput?.updatedAt) {
        return false;
    }
    return quotaEqual(a.quota, b.quota);
}

interface SidebarProjectSnapshot {
    git?: GitStatus;
    hasMore?: string[];
    recent: HistoryEntry[];
}

interface SidebarSnapshot {
    version: 1;
    savedAt: number;
    projects: Record<string, SidebarProjectSnapshot>;
}

function gitStatusEqual(a?: GitStatus, b?: GitStatus): boolean {
    if (a === b) return true;
    if (!a || !b) return false;
    return a.branch === b.branch
        && a.changed === b.changed
        && a.added === b.added
        && a.deleted === b.deleted
        && a.ahead === b.ahead
        && a.behind === b.behind;
}

function stringSetEqual(a?: Set<string>, b?: Set<string>): boolean {
    const as = a?.size ?? 0;
    const bs = b?.size ?? 0;
    if (as !== bs) return false;
    if (!a || !b) return true;
    for (const item of a) if (!b.has(item)) return false;
    return true;
}

function historySummaryEqual(a?: HistoryEntry[], b?: HistoryEntry[]): boolean {
    if (a === b) return true;
    if (!a || !b || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
        if (a[i].id !== b[i].id
            || a[i].title !== b[i].title
            || a[i].updatedAt !== b[i].updatedAt
            || a[i].cli?.executable !== b[i].cli?.executable
            || a[i].scope.key !== b[i].scope.key) {
            return false;
        }
    }
    return true;
}

function sanitizeSnapshotEntry(entry: HistoryEntry): HistoryEntry {
    return {
        id: entry.id,
        cwd: entry.cwd,
        title: entry.title,
        hasTitle: entry.hasTitle,
        updatedAt: entry.updatedAt,
        file: entry.file,
        model: entry.model,
        effort: entry.effort,
        scope: {
            id: entry.scope.id,
            key: entry.scope.key,
            name: entry.scope.name,
            directory: entry.scope.directory,
            home: entry.scope.home,
            distro: entry.scope.distro,
        },
        ...(entry.cli ? {
            cli: {
                id: entry.cli.id,
                cwd: entry.cli.cwd,
                title: entry.cli.title,
                updatedAt: entry.cli.updatedAt,
                executable: entry.cli.executable,
                args: entry.cli.args,
                distro: entry.cli.distro,
                promptFile: entry.cli.promptFile,
                wireFile: entry.cli.wireFile,
                stateFile: entry.cli.stateFile,
                dataDirectory: entry.cli.dataDirectory,
                directoryId: entry.cli.directoryId,
            },
        } : {}),
    };
}

@Injectable()
export class WorkspaceService implements OnDestroy {
    private projectRecords = load<ProjectRecord>(projectsKey).map(project => ({ ...project, ...projectLocation(project.directory, project.distro) }));
    projects = this.projectRecords.filter(project => !project.removed);
    private removedSessionRecords = load<RemovedSessionRecord>(removedSessionsKey);
    removedSessions = this.removedSessionRecords.filter(record => !record.deleted);
    private sessionTitles = loadSessionTitles();
    tasks: Task[] = pruneStoredTasks(load<TaskRecord>(tasksKey)).filter(task => !this.isTaskDeleted(task)).map(task => ({
        ...task, codex: task.codex ?? (isCodex(task.executable) && !task.args.length ? { accountId: defaultAccount } : undefined),
        status: 'stopped', unread: false,
    }));
    readonly branches = new Map<string, string>();
    readonly gitStates = new Map<string, GitStatus>();
    readonly folded = new Set<string>();
    readonly unfolded = new Set<string>();
    collapsed = false;
    selected: Task | null = null;
    treeVersion = 0;

    private readonly subscriptions = new Subscription();
    private focusSubscription?: Subscription;
    private closeConfirm?: (tasks: Task[], wholeWindow: boolean) => Promise<boolean>;
    private closePrompt?: { target: Tab | App; panes: readonly Tab[]; result: Promise<boolean> };
    private closingWindow = false;
    private readonly closingTabs = new Set<Tab>();
    private nextDetailTask = 0;
    private startingTask?: Task;
    private readonly bindings = new Map<string, { pane: Tab; events: Subscription }>();
    private readonly blurredAt = new Map<string, number>();
    private readonly turnArmed = new Set<string>();
    private readonly turnErrorGuards = new Map<string, TurnErrorGuard>();
    private readonly lastVisibleOutputAt = new Map<string, number>();
    private readonly oscProgramState = new Map<string, CodexActivity>();
    private readonly newSessionExcludedKeys = new Map<string, Set<string>>();
    private readonly agyLiveSessionIds = new Map<string, string>();
    private readonly agyReauthSessions = new Map<string, { sessionId: string; sawAuthPrompt: boolean; triggeredAt: number; settleTimer?: ReturnType<typeof setTimeout> }>();
    private readonly authWaitingTasks = new Set<string>();
    private readonly authRetriedAt = new Map<string, number>();
    private readonly restartingTasks = new Set<string>();
    private readonly updatingTasks = new Map<string, { startedAt: number; output: string; restarting?: boolean }>();
    private readonly titleIds = new Map<string, string>();
    private readonly claudeTranscripts = new Map<string, string>();
    private readonly agyMeterActivities = new Map<string, CodexActivity>();
    private readonly agyMeterFiles = new Map<string, string>();
    private readonly agyMeterLastPushAt = new Map<string, number>();
    private readonly agyMeterQuotaSig = new Map<string, string>();
    private readonly liveThroughput = new LiveThroughputTracker();
    private readonly sharedAgyQuota = new Map<string, Quota>();
    private readonly agyUsageInFlight = new Map<string, Promise<Quota | undefined>>();
    private readonly agyAutoRefreshState = new Map<string, { at: number; failures: number }>();
    private readonly codexAutoRefreshState = new Map<string, { at: number; failures: number }>();
    private readonly paneScrollState = new Map<string, { atBottom: boolean; line: number }>();
    private readonly pendingInitialScroll = new Set<string>();
    private restoreScrollCleanup?: () => void;
    private readonly piLiveDetail = new Map<string, SessionDetails>();
    private readonly detailPending = new Set<string>();
    private readonly detailForceQueued = new Map<string, { syncSession: boolean }>();
    private readonly detailTime = new Map<string, number>();
    private readonly pendingVisibleDetails = new Map<string, { syncSession: boolean }>();
    private visibilityFlushTimer?: ReturnType<typeof setTimeout>;
    private staggerHistoryTimer?: ReturnType<typeof setTimeout>;
    private startupRevalidateTimer?: ReturnType<typeof setTimeout>;
    private sidebarSnapshotTimer?: ReturnType<typeof setTimeout>;
    private sidebarHydrated = false;
    private readonly gitRefreshedAt = new Map<string, number>();
    private readonly gitInFlight = new Map<string, Promise<void>>();
    private readonly gitRetryTimers = new Map<string, ReturnType<typeof setTimeout>>();
    private readonly gitRetryAttempts = new Map<string, number>();
    private readonly gitRetryNeeded = new Set<string>();
    private gitActiveProbes = 0;
    private readonly gitProbeQueue: (() => void)[] = [];
    private readonly projectHistory = new Map<string, HistoryEntry[]>();
    private readonly allProjectHistory = new Map<string, HistoryEntry[]>();
    private readonly pendingHistory = new Map<string, Map<number, Promise<HistoryEntry[]>>>();
    private readonly historyScan = new Map<string, symbol>();
    private readonly historyLoads = new Map<string, symbol>();
    private readonly historyLimits = new Map<string, number>();
    private readonly historyHasMore = new Map<string, Set<string>>();
    private readonly projectUsageCache = new Map<string, ProjectUsageCacheEntry>();
    private usageCacheSeq = 0;
    private usagePreloadTimer?: ReturnType<typeof setTimeout>;
    private usagePreloadToken = 0;
    private static readonly usagePreloadLimit = 500;
    private static readonly maxCachedUsageProjects = 2;
    private static readonly usageCacheIdleTtlMs = 15 * 60_000;
    private static readonly usagePreloadFreshMs = 2 * 60_000;
    private readonly cliCache = new Map(load<CliCacheEntry>(cliCacheKey)
        .filter(item => item.signature === cliSignature && Array.isArray(item.available))
        .map(item => [item.id, item.available]));
    private readonly legacyHiddenCli = loadHiddenCli(legacyHiddenCliKey) ?? new Set<string>();
    private readonly hiddenCliByEnvironment = new Map<string, ReadonlySet<string>>();
    private readonly cliProbes = new Map<string, Promise<string[]>>();
    readonly cliDirectories = new CliDirectories();
    private readonly cliHistory = new CliHistory(this.cliDirectories);

    constructor(
        @Inject(AppService) readonly app: App,
        @Inject(ProfilesService) private readonly profiles: Profiles,
        @Inject(PlatformService) readonly platform: Platform,
        @Inject(CodexService) readonly codex: CodexService,
        @Inject(NgZone) private readonly zone: NgZone,
        @Inject(WorkbenchI18n) private readonly i18n: WorkbenchI18n,
        @Inject(ConfigService) private readonly hostConfig?: HostConfig,
    ) {
        this.hydrateSidebarSnapshot();
        this.subscriptions.add(this.app.activeTabChange$.subscribe(() => this.watchFocus()));
        this.subscriptions.add(this.app.ready$.subscribe(() => {
            this.connectRestoredTasks();
            this.watchFocus();
            for (const distro of new Set([undefined, ...this.projects.map(project => project.distro)])) this.preloadCli(distro);
            const revalidate = () => {
                for (const project of this.projects) void this.refreshBranch(project);
                this.refreshRecentHistory();
            };
            if (this.sidebarHydrated) {
                this.zone.runOutsideAngular(() => {
                    this.startupRevalidateTimer = setTimeout(() => {
                        this.startupRevalidateTimer = undefined;
                        revalidate();
                    }, 800);
                });
            } else {
                revalidate();
            }
        }));
        this.subscriptions.add(this.app.tabsChanged$.subscribe(() => this.connectRestoredTasks()));
        this.connectRestoredTasks();
        this.zone.runOutsideAngular(() => {
            const timer = setInterval(() => {
                this.refreshRunningDetails();
                this.pruneProjectUsageCache();
            }, 10_000);
            this.subscriptions.add(() => clearInterval(timer));
            if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
                const onBeforeUnload = () => this.flushSidebarSnapshot();
                window.addEventListener('beforeunload', onBeforeUnload);
                this.subscriptions.add(() => window.removeEventListener('beforeunload', onBeforeUnload));
            }
            if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
                const onVisibility = () => {
                    if (document.hidden) return;
                    if (this.visibilityFlushTimer) clearTimeout(this.visibilityFlushTimer);
                    this.visibilityFlushTimer = setTimeout(() => {
                        this.visibilityFlushTimer = undefined;
                        if (this.isWindowHidden()) return;
                        this.flushPendingVisibleDetails();
                        if (this.selected) {
                            void this.maybeAutoRefreshAgyQuota(this.selected);
                            void this.maybeAutoRefreshCodexQuota(this.selected);
                        }
                        const activeProject = this.selected ? this.projectFor(this.selected) : undefined;
                        if (activeProject) void this.refreshProjectGit(activeProject, 15_000);
                        for (const retryId of [...this.gitRetryNeeded]) {
                            const proj = this.projects.find(item => item.id === retryId);
                            if (proj) void this.refreshProjectGit(proj, 5_000);
                        }
                    }, 200);
                };
                document.addEventListener('visibilitychange', onVisibility);
                this.subscriptions.add(() => document.removeEventListener('visibilitychange', onVisibility));
            }
        });
        const origCloseTab = this.app.closeTab;
        if (origCloseTab) {
            this.app.closeTab = async (tab, checkCanClose, ignorePinned) => {
                if (this.closingWindow || this.closingTabs.has(tab)) return;
                const panes = tab.getAllTabs?.() ?? [tab];
                const active = this.activeRunningTasks(panes);
                if (!checkCanClose || !active.length) return origCloseTab.call(this.app, tab, checkCanClose, ignorePinned);
                if (!this.app.tabs.includes(tab) || (tab.effectivelyPinned && !ignorePinned)) return;
                this.closingTabs.add(tab);
                try {
                    const approved = new Set(active.map(task => this.bindings.get(task.id)?.pane));
                    if (!await this.confirmClosingTasks(tab, panes, active)) return;
                    if (!this.samePanes(panes, tab.getAllTabs?.() ?? [tab])) return;
                    for (const pane of panes) {
                        if (!approved.has(pane) && pane.canClose && !await pane.canClose()) return;
                    }
                    if (this.samePanes(panes, tab.getAllTabs?.() ?? [tab])) {
                        await this.withBoundedRecovery([tab], () => origCloseTab.call(this.app, tab, false, ignorePinned));
                    }
                } finally {
                    this.closingTabs.delete(tab);
                }
            };
            this.subscriptions.add(() => { this.app.closeTab = origCloseTab; });
        }
        const origCloseWindow = this.app.closeWindow;
        if (origCloseWindow) {
            this.app.closeWindow = async () => {
                if (this.closingWindow || this.closingTabs.size) return;
                const tabs = [...this.app.tabs];
                const panes = tabs.flatMap(tab => tab.getAllTabs?.() ?? [tab]);
                const active = this.activeRunningTasks(panes);
                if (!active.length) return origCloseWindow.call(this.app);
                this.closingWindow = true;
                const matches = () => this.samePanes(tabs, this.app.tabs)
                    && this.samePanes(panes, this.app.tabs.flatMap(tab => tab.getAllTabs?.() ?? [tab]));
                const closeCheck = async () => matches();
                const checks = tabs.map(tab => ({ tab, canClose: tab.canClose }));
                try {
                    if (!await this.confirmClosingTasks(this.app, panes, active) || !matches()) return;
                    for (const { tab } of checks) tab.canClose = closeCheck;
                    await this.withBoundedRecovery(tabs, () => origCloseWindow.call(this.app));
                } finally {
                    for (const { tab, canClose } of checks) {
                        if (tab.canClose === closeCheck) tab.canClose = canClose;
                    }
                    this.closingWindow = false;
                }
            };
            this.subscriptions.add(() => { this.app.closeWindow = origCloseWindow; });
        }
    }

    private isWindowHidden(): boolean {
        return typeof document !== 'undefined' && Boolean(document.hidden);
    }

    private detailIntervalFor(task: Task, foreground: boolean): number {
        const active = task.activity === 'working' || task.activity === 'confirm';
        if (foreground) {
            if (active && cliBrand(task.executable)?.executable === 'agy') {
                const lastPush = this.agyMeterLastPushAt.get(task.id) ?? 0;
                if (Date.now() - lastPush < 15_000) return 30_000;
            }
            return active ? 10_000 : 25_000;
        }
        return active ? 30_000 : 60_000;
    }

    private flushPendingVisibleDetails(): void {
        if (this.isWindowHidden()) return;
        const queued = new Map<string, { task: Task; syncSession: boolean }>();
        for (const [id, intent] of this.pendingVisibleDetails) {
            const task = this.tasks.find(item => item.id === id && item.status === 'running');
            if (task) queued.set(id, { task, syncSession: intent.syncSession });
        }
        this.pendingVisibleDetails.clear();
        if (this.selected?.status === 'running') {
            const existing = queued.get(this.selected.id);
            queued.set(this.selected.id, { task: this.selected, syncSession: Boolean(existing?.syncSession) });
        }
        const items = [...queued.values()];
        if (!items.length) return;
        const runWorker = async () => {
            while (items.length) {
                if (this.isWindowHidden()) {
                    for (const remaining of items) {
                        const prev = this.pendingVisibleDetails.get(remaining.task.id);
                        this.pendingVisibleDetails.set(remaining.task.id, { syncSession: Boolean(prev?.syncSession || remaining.syncSession) });
                    }
                    items.length = 0;
                    return;
                }
                const next = items.shift();
                if (next && next.task.status === 'running') {
                    await this.updateDetails(next.task, true, next.syncSession);
                }
            }
        };
        const workers = Math.min(2, items.length);
        for (let i = 0; i < workers; i++) void runWorker();
    }

    private refreshRunningDetails(): void {
        if (this.isWindowHidden()) return;
        for (const task of this.tasks) {
            if (task.status === 'running' && (task.activity === 'working' || task.activity === 'confirm')) {
                this.reconcileStaleActivity(task);
            }
        }
        const now = Date.now();
        const foreground = this.selected?.status === 'running' ? this.selected : undefined;
        if (foreground && now - (this.detailTime.get(foreground.id) ?? 0) >= this.detailIntervalFor(foreground, true)) {
            void this.updateDetails(foreground);
        }
        if (foreground && cliBrand(foreground.executable)?.executable === 'agy') {
            void this.maybeAutoRefreshAgyQuota(foreground);
        }
        if (foreground?.codex) {
            void this.maybeAutoRefreshCodexQuota(foreground);
        }
        const background = this.tasks.filter(task => task.status === 'running' && task !== foreground);
        const count = Math.min(background.length, 3);
        if (!count) return;
        this.nextDetailTask %= background.length;
        for (let i = 0; i < count; i++) {
            const candidate = background[(this.nextDetailTask + i) % background.length];
            if (now - (this.detailTime.get(candidate.id) ?? 0) >= this.detailIntervalFor(candidate, false)) {
                void this.updateDetails(candidate);
            }
        }
        this.nextDetailTask = (this.nextDetailTask + count) % background.length;
    }

    registerCloseConfirm(handler?: (tasks: Task[], wholeWindow: boolean) => Promise<boolean>): void {
        this.closeConfirm = handler;
    }

    private activeRunningTasks(panes: readonly Tab[]): Task[] {
        return this.tasks.filter(task => {
            const pane = this.bindings.get(task.id)?.pane;
            if (!pane || !panes.includes(pane)) return false;
            this.reconcileStaleActivity(task);
            return isTaskActiveExecution(task);
        });
    }

    private reconcileStaleActivity(task: Task): void {
        if (task.status !== 'running' || this.restartingTasks.has(task.id) || this.updatingTasks.has(task.id)) return;
        const pane = this.bindings.get(task.id)?.pane;
        if (!pane) return;
        if (pane.session && !pane.session.open) {
            this.zone.run(() => this.setTaskStatus(task, 'stopped'));
            return;
        }
        if (task.activity !== 'working' && task.activity !== 'confirm') return;
        const screen = pane.frontend?.xterm;
        if (!screen) return;
        if (!this.updatingTasks.has(task.id) && hasScreenAuthPrompt(screen)) {
            this.authWaitingTasks.add(task.id);
            if (task.activity !== 'confirm') this.zone.run(() => this.setActivity(task, 'confirm'));
            return;
        }
        const exec = cliBrand(task.executable)?.executable ?? task.cliSession?.executable;
        if (exec === 'agy') {
            if (this.activeAgyReauth(task.id)) return;
            const meterActivity = this.agyMeterActivities.get(task.id);
            const lastPush = this.agyMeterLastPushAt.get(task.id) ?? 0;
            const meterFresh = Date.now() - lastPush < 6_000;
            if (meterFresh && meterActivity === 'working' && !hasScreenConfirmPrompt(screen)) return;
        }
        const live = this.resolveTaskActivity(task, pane, this.liveBackfillActivity(task, screen));
        if (!live || live === task.activity) return;
        if (exec === 'agy') {
            this.agyMeterActivities.set(task.id, live);
        }
        this.zone.run(() => this.setActivity(task, live));
    }

    private samePanes(first: readonly Tab[], second: readonly Tab[]): boolean {
        return first.length === second.length && first.every(pane => second.includes(pane));
    }

    private confirmClosingTasks(target: Tab | App, panes: readonly Tab[], tasks: Task[]): Promise<boolean> {
        const pending = this.closePrompt;
        if (pending) {
            return pending.target === target && this.samePanes(pending.panes, panes) ? pending.result : Promise.resolve(false);
        }
        const handler = this.closeConfirm;
        if (!handler) return Promise.resolve(false);
        const result = Promise.resolve().then(() => handler(tasks, target === this.app))
            .catch(() => false)
            .finally(() => { this.closePrompt = undefined; });
        this.closePrompt = { target, panes, result };
        return result;
    }

    private async withBoundedRecovery(tabs: readonly Tab[], close: () => Promise<void>): Promise<void> {
        const restore: (() => void)[] = [];
        for (const tab of tabs) {
            const original = tab.getRecoveryToken;
            if (!original) continue;
            const bounded: typeof original = async options => {
                let timer: ReturnType<typeof setTimeout> | undefined;
                try {
                    return await Promise.race([
                        Promise.resolve().then(() => original.call(tab, options)),
                        new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 1500); }),
                    ]);
                } catch {
                    return null;
                } finally {
                    if (timer) clearTimeout(timer);
                }
            };
            tab.getRecoveryToken = bounded;
            restore.push(() => { if (tab.getRecoveryToken === bounded) tab.getRecoveryToken = original; });
        }
        try {
            await close();
        } finally {
            restore.forEach(undo => undo());
        }
    }

    projectFor(task: Task): Project | undefined {
        return this.projectRecords.find(project => project.id === task.projectId);
    }

    isPinned(project: Project): boolean {
        return Boolean(this.projectRecords.find(item => item.id === project.id)?.pinned);
    }

    togglePin(project: Project): void {
        const record = this.projectRecords.find(item => item.id === project.id);
        if (!record) return;
        record.pinned = !record.pinned;
        save<ProjectRecord>(projectsKey, record);
        this.projects = this.projectRecords.filter(item => !item.removed);
        this.treeVersion++;
    }

    projectUpdatedAt(project: Project): number {
        const record = this.projectRecords.find(item => item.id === project.id);
        let latest = record?.addedAt ?? 0;
        for (const task of this.tasksFor(project)) {
            latest = Math.max(latest, this.sessionUpdatedAt(project, task));
        }
        for (const entry of this.projectHistory.get(project.id) ?? []) {
            if (!this.isHistoryRemoved(entry)) latest = Math.max(latest, entry.updatedAt);
        }
        return latest;
    }

    tasksFor(project: Project): Task[] {
        return this.tasks.filter(task => task.projectId === project.id && !this.isTaskRemoved(task));
    }

    private hiddenCliFor(key: string): ReadonlySet<string> {
        let hidden = this.hiddenCliByEnvironment.get(key);
        if (!hidden) {
            hidden = loadHiddenCli(key) ?? this.legacyHiddenCli;
            this.hiddenCliByEnvironment.set(key, hidden);
        }
        return hidden;
    }

    isCliVisible(executable: string, distro: string | undefined): boolean {
        return !this.hiddenCliFor(hiddenCliStorageKey(distro)).has(executable);
    }

    setCliVisible(executable: string, visible: boolean, distro: string | undefined): void {
        if (!cliExecutables.includes(executable)) return;
        const key = hiddenCliStorageKey(distro);
        const current = this.hiddenCliFor(key);
        if (current.has(executable) === !visible) return;
        const hidden = new Set(current);
        if (visible) hidden.delete(executable);
        else hidden.add(executable);
        localStorage.setItem(key, JSON.stringify([...hidden]));
        this.hiddenCliByEnvironment.set(key, hidden);
        this.treeVersion++;
    }

    cachedCli(distro?: string): readonly string[] | undefined {
        return this.cliCache.get(distro ? `wsl:${distro}` : 'windows');
    }

    private preloadCli(distro?: string): void { void this.availableCli(distro).catch(() => {}); }

    async availableCli(distro?: string, refresh = false): Promise<readonly string[]> {
        const id = distro ? `wsl:${distro}` : 'windows';
        const cached = this.cliCache.get(id);
        if (cached && !refresh) return cached;
        const pending = this.cliProbes.get(id);
        if (pending) return pending;
        const probe = detectAvailableCli(distro, cliExecutables).then(available => {
            this.cliCache.set(id, available);
            try { save<CliCacheEntry>(cliCacheKey, { id, signature: cliSignature, available }); }
            catch { /* The in-memory result is still usable. */ }
            return available;
        }).finally(() => this.cliProbes.delete(id));
        this.cliProbes.set(id, probe);
        return probe;
    }

    recentFor(project: Project): HistoryEntry[] | undefined {
        const sessions = this.projectHistory.get(project.id);
        if (!sessions) return;
        const tasks = this.tasksFor(project);
        const attached = new Set(tasks.map(task => this.taskSessionKey(task)));
        return sessions.filter(entry => !this.isHistoryRemoved(entry) && !attached.has(this.entryKey(entry)));
    }

    hasMoreHistory(project: Project, executable: string): boolean {
        return Boolean(this.historyHasMore.get(project.id)?.has(executable));
    }

    loadMoreHistory(project: Project, count: number): void {
        this.historyLimits.set(project.id, Math.max(count, this.historyLimits.get(project.id) ?? recentLimit));
        void this.loadRecentHistory(project);
    }

    sessionUpdatedAt(project: Project, task: Task): number {
        const key = this.taskSessionKey(task);
        const current = Math.max(task.lastActiveAt ?? 0, task.detail?.updatedAt ?? 0);
        if (!key) return current;
        const history = this.projectHistory.get(project.id)?.find(entry => this.entryKey(entry) === key);
        return Math.max(current, history?.updatedAt ?? 0);
    }

    refreshRecentHistory(): void {
        if (this.staggerHistoryTimer) {
            clearTimeout(this.staggerHistoryTimer);
            this.staggerHistoryTimer = undefined;
        }
        const sorted = [...this.projects].sort((left, right) => {
            const lp = this.isPinned(left) ? 1 : 0;
            const rp = this.isPinned(right) ? 1 : 0;
            if (lp !== rp) return rp - lp;
            return this.projectUpdatedAt(right) - this.projectUpdatedAt(left);
        });
        const immediate: Project[] = [];
        const deferred: Project[] = [];
        for (let i = 0; i < sorted.length; i++) {
            const project = sorted[i];
            if (i < 3 || this.isPinned(project) || this.tasksFor(project).some(task => task.status === 'running' || task.status === 'starting')) {
                immediate.push(project);
            } else {
                deferred.push(project);
            }
        }
        for (const project of immediate) void this.loadRecentHistory(project);
        if (!deferred.length) return;
        this.zone.runOutsideAngular(() => {
            this.staggerHistoryTimer = setTimeout(() => {
                this.staggerHistoryTimer = undefined;
                const queue = [...deferred];
                const runWorker = async () => {
                    while (queue.length) {
                        const next = queue.shift();
                        if (next && this.projects.includes(next)) {
                            await this.loadRecentHistory(next);
                        }
                    }
                };
                const workers = Math.min(2, queue.length);
                for (let i = 0; i < workers; i++) void runWorker();
            }, 500);
        });
    }

    clearHistoryCache(distro?: string): void {
        this.cliHistory.clearCache();
        this.codex.clearHistoryCache(distro);
        this.cliDirectories.reload(distro);
        this.usagePreloadToken++;
        for (const project of this.projects) {
            if (project.distro !== distro) continue;
            this.pendingHistory.delete(project.id);
            this.historyScan.delete(project.id);
            this.projectUsageCache.delete(project.id);
        }
    }

    usageEntryKey(entry: HistoryEntry): string {
        return `${entry.scope.key}|${entry.id}`;
    }

    getCachedProjectUsage(projectId: string): ProjectUsageCacheEntry | undefined {
        this.pruneProjectUsageCache();
        const cached = this.projectUsageCache.get(projectId);
        if (cached) {
            cached.touchedAt = Date.now();
            cached.seq = ++this.usageCacheSeq;
        }
        return cached;
    }

    putCachedProjectUsage(projectId: string, sessions: HistoryEntry[], rows: Map<string, UsageEntry[]>, limited: boolean): void {
        const now = Date.now();
        this.projectUsageCache.set(projectId, {
            projectId,
            touchedAt: now,
            loadedAt: now,
            seq: ++this.usageCacheSeq,
            limited,
            sessions,
            rows,
        });
        this.pruneProjectUsageCache(now);
    }

    pruneProjectUsageCache(now = Date.now()): void {
        const activeProjectId = this.selected?.projectId;
        const validIds = new Set(this.projects.map(item => item.id));
        for (const [id, entry] of this.projectUsageCache.entries()) {
            if (!validIds.has(id)) {
                this.projectUsageCache.delete(id);
                continue;
            }
            if (id !== activeProjectId && now - entry.touchedAt > WorkspaceService.usageCacheIdleTtlMs) {
                this.projectUsageCache.delete(id);
            }
        }
        if (this.projectUsageCache.size <= WorkspaceService.maxCachedUsageProjects) return;
        const sorted = [...this.projectUsageCache.values()].sort((a, b) => {
            const aActive = a.projectId === activeProjectId ? 1 : 0;
            const bActive = b.projectId === activeProjectId ? 1 : 0;
            if (aActive !== bActive) return bActive - aActive;
            if (b.touchedAt !== a.touchedAt) return b.touchedAt - a.touchedAt;
            return b.seq - a.seq;
        });
        for (const stale of sorted.slice(WorkspaceService.maxCachedUsageProjects)) {
            this.projectUsageCache.delete(stale.projectId);
        }
    }

    private scheduleUsagePreload(project: Project): void {
        if (this.usagePreloadTimer) {
            clearTimeout(this.usagePreloadTimer);
            this.usagePreloadTimer = undefined;
        }
        const existing = this.projectUsageCache.get(project.id);
        const now = Date.now();
        if (existing) {
            existing.touchedAt = now;
            if (now - existing.loadedAt < WorkspaceService.usagePreloadFreshMs && existing.rows.size >= existing.sessions.length) {
                return;
            }
        }
        const token = ++this.usagePreloadToken;
        this.zone.runOutsideAngular(() => {
            this.usagePreloadTimer = setTimeout(() => {
                this.usagePreloadTimer = undefined;
                void this.preloadProjectUsage(project, token);
            }, 3500);
        });
    }

    private async preloadProjectUsage(project: Project, token: number): Promise<void> {
        if (token !== this.usagePreloadToken || this.isWindowHidden()) return;
        if (!this.projects.some(item => item.id === project.id)) return;
        try {
            const limit = WorkspaceService.usagePreloadLimit;
            const fetched = (await this.projectSessions(project, limit + 1 + this.removedSessionRecords.length))
                .filter(item => !this.isHistoryRemoved(item));
            if (token !== this.usagePreloadToken || this.isWindowHidden()) return;
            const limited = fetched.length > limit;
            const covered = fetched.slice(0, limit);
            const prev = this.projectUsageCache.get(project.id);
            const rows = new Map<string, UsageEntry[]>();
            for (const item of covered) {
                const key = this.usageEntryKey(item);
                const prevEntries = prev?.rows.get(key);
                if (prevEntries && prev && item.updatedAt <= prev.loadedAt) {
                    rows.set(key, prevEntries);
                }
            }
            const pending = covered.filter(item => !rows.has(this.usageEntryKey(item)));
            for (let start = 0; start < pending.length; start += 4) {
                if (token !== this.usagePreloadToken || this.isWindowHidden()) return;
                const batch = pending.slice(start, start + 4);
                const loaded = await Promise.all(batch.map(async item => ({
                    key: this.usageEntryKey(item),
                    entries: await this.sessionUsage(item).catch(() => [] as UsageEntry[]),
                })));
                if (token !== this.usagePreloadToken) return;
                for (const row of loaded) rows.set(row.key, row.entries);
                this.putCachedProjectUsage(project.id, covered, new Map(rows), limited);
                if (start + 4 < pending.length) {
                    await new Promise(resolve => setTimeout(resolve, 35));
                }
            }
            if (token === this.usagePreloadToken) {
                this.putCachedProjectUsage(project.id, covered, rows, limited);
            }
        } catch { /* Background usage preload is best-effort. */ }
    }

    async refreshProjectHistory(project: Project): Promise<void> {
        this.clearHistoryCache(project.distro);
        await Promise.all([
            this.loadRecentHistory(project),
            this.refreshBranch(project),
            this.availableCli(project.distro, true).catch(() => undefined),
        ]);
    }

    syncProjectSidebar(project: Project): void {
        void this.loadRecentHistory(project);
        void this.refreshBranch(project);
    }

    async refreshRuntimeHistory(distro?: string): Promise<void> {
        this.clearHistoryCache(distro);
        await Promise.all(this.projects.filter(project => project.distro === distro).map(project => this.loadRecentHistory(project)));
    }

    private async loadRecentHistory(project: Project): Promise<void> {
        const load = Symbol();
        this.historyLoads.set(project.id, load);
        try {
            const limit = this.historyLimits.get(project.id) ?? recentLimit;
            const entries = await this.projectSessions(project, limit + this.tasksFor(project).length + this.removedSessionRecords.length + 1);
            if (this.historyLoads.get(project.id) !== load) return;
            const counts = new Map<string, number>();
            const hasMore = new Set<string>();
            const shown = entries.filter(entry => {
                if (this.isHistoryRemoved(entry)) return false;
                const bound = this.historyTask(entry, project.id);
                if (bound) {
                    const prevTitle = bound.cliSession?.title ?? bound.codex?.title;
                    const canAutoRename = !bound.customTitle && (this.isDefaultTaskName(bound)
                        || (Boolean(prevTitle) && bound.name === prevTitle)
                        || hasUnprintableTitleChars(bound.name));
                    if (entry.title && entry.title !== bound.name && !this.isDefaultNameFor(bound.executable, entry.title) && canAutoRename) {
                        this.zone.run(() => {
                            bound.name = entry.title;
                            if (bound.cliSession) bound.cliSession.title = entry.title;
                            if (bound.codex) bound.codex.title = entry.title;
                            this.bindings.get(bound.id)?.pane.setTitle?.(`${bound.name} · ${project.name}`);
                            this.saveTask(bound);
                            void this.syncLivePaneProfile(bound, project);
                        });
                    }
                    return true;
                }
                const key = entry.cli?.executable ?? 'codex';
                const count = (counts.get(key) ?? 0) + 1;
                counts.set(key, count);
                if (count > limit) hasMore.add(key);
                return count <= limit;
            });
            const prevHistory = this.projectHistory.get(project.id);
            const prevMore = this.historyHasMore.get(project.id);
            const changed = !historySummaryEqual(prevHistory, shown) || !stringSetEqual(prevMore, hasMore);
            if (changed) {
                this.zone.run(() => {
                    this.historyHasMore.set(project.id, hasMore);
                    this.projectHistory.set(project.id, shown);
                    this.treeVersion++;
                });
                this.scheduleSidebarSnapshotSave();
            }
        } catch {
            if (this.historyLoads.get(project.id) === load && !this.projectHistory.has(project.id)) this.zone.run(() => {
                this.projectHistory.set(project.id, []);
                this.treeVersion++;
            });
        } finally {
            if (this.historyLoads.get(project.id) === load) this.historyLoads.delete(project.id);
        }
    }

    cachedProjectSessions(project: Project): HistoryEntry[] {
        return (this.allProjectHistory.get(project.id) ?? this.projectHistory.get(project.id) ?? [])
            .filter(entry => !this.isHistoryRemoved(entry));
    }

    projectSessions(project: Project, limit: number, refresh = false): Promise<HistoryEntry[]> {
        if (refresh) {
            this.clearHistoryCache(project.distro);
        } else {
            const existing = this.pendingHistory.get(project.id)?.get(limit);
            if (existing) return existing;
        }
        const pending = this.pendingHistory.get(project.id) ?? new Map<number, Promise<HistoryEntry[]>>();
        this.pendingHistory.set(project.id, pending);
        const scan = Symbol();
        this.historyScan.set(project.id, scan);
        const result = this.scanProjectSessions(project, limit).then(entries => {
            if (this.historyScan.get(project.id) === scan) this.allProjectHistory.set(project.id, entries);
            return entries;
        }).finally(() => {
            if (pending.get(limit) === result) pending.delete(limit);
            if (this.pendingHistory.get(project.id) === pending && !pending.size) this.pendingHistory.delete(project.id);
        });
        pending.set(limit, result);
        return result;
    }

    private async scanProjectSessions(project: Project, limit: number): Promise<HistoryEntry[]> {
        const [sessions, windows] = await Promise.all([
            this.cliHistory.list(project, limit, executable => this.availableCli(project.distro).then(items => items.includes(executable))),
            this.codex.scopes([project.distro]).then(scopes => Promise.all(scopes.filter(scope => scope.distro === project.distro)
                .map(scope => this.codex.history(scope, project.directory, limit, true)))),
        ]);
        const cli = sessions.map(session => ({
            id: session.id, cwd: session.cwd, title: session.title, updatedAt: session.updatedAt, cli: session,
            scope: this.cliScope(project, session),
        }));
        return [...windows.flat(), ...cli]
            .filter(entry => this.historyProject(entry)?.id === project.id)
            .map(entry => {
                const custom = this.sessionTitles.get(this.entryKey(entry));
                return custom && custom !== entry.title ? { ...entry, title: custom } : entry;
            })
            .sort((a, b) => b.updatedAt - a.updatedAt);
    }

    async entryFor(task: Task): Promise<HistoryEntry | undefined> {
        const project = this.projectFor(task);
        if (!project) return undefined;
        await this.updateDetails(task, true, true, true);
        if (task.cliSession) return {
            ...task.cliSession, title: task.name, cli: task.cliSession,
            scope: this.cliScope(project, task.cliSession),
        };
        if (task.codex?.sessionId) return this.codex.scope(project.distro, task.codex.accountId).then(scope => ({
            id: task.codex!.sessionId!, cwd: task.directory ?? project.directory, title: task.name, updatedAt: Date.now(), scope,
        }));
        return undefined;
    }

    private cliScope(project: Project, session: NonNullable<HistoryEntry['cli']>): CodexScope {
        const id = session.directoryId ?? defaultAccount;
        return { key: `${project.distro ?? 'windows'}|${session.executable}|${id}`, name: session.executable, id,
            directory: session.dataDirectory ?? '', home: '', distro: project.distro };
    }

    async sessionPrompts(entry: HistoryEntry) {
        return entry.cli ? this.cliHistory.prompts({ id: '', name: entry.title, directory: entry.cwd, distro: entry.scope.distro }, entry.cli)
            : this.codex.prompts(entry);
    }

    async sessionUsage(entry: HistoryEntry) {
        return entry.cli ? this.cliHistory.usage(entry.cli) : this.codex.sessionUsage(entry);
    }

    async runtimeHome(distro?: string): Promise<string> {
        if (!distro) return homedir();
        try {
            const homes = await this.cliDirectories.homes(distro);
            const base = homes.grok || homes.agy;
            if (base && posix.isAbsolute(base)) {
                const parent = posix.dirname(base);
                if (parent && parent !== '/') return parent;
            }
        } catch { /* Fall back to /home when distro home probe is unavailable. */ }
        return '/home';
    }

    async discoverProjects(distro?: string): Promise<DiscoveredProject[]> {
        const keyOf = (dir: string) => distro ? dir : dir.toLowerCase();
        const normalizeDir = (value: string): string => {
            const raw = value.trim();
            if (!raw) return '';
            if (distro) {
                if (!posix.isAbsolute(raw)) return '';
                const norm = posix.normalize(raw.replace(/\\/g, '/')).replace(/\/+$/, '');
                return !norm || norm === '/' ? '' : norm;
            }
            if (!/^[a-zA-Z]:[\\/]/.test(raw)) return '';
            const norm = win32.normalize(raw.replace(/\//g, '\\'));
            if (/^[a-zA-Z]:\\$/.test(norm)) return '';
            return norm.replace(/\\+$/, '');
        };

        const merged = new Map<string, { directory: string; updatedAt: number; counts: Map<string, number> }>();
        const add = (rawDir: string, cli: string, count: number, updatedAt: number) => {
            const directory = normalizeDir(rawDir);
            if (!directory || count <= 0) return;
            const key = keyOf(directory);
            let bucket = merged.get(key);
            if (!bucket) {
                bucket = { directory, updatedAt, counts: new Map() };
                merged.set(key, bucket);
            } else {
                bucket.updatedAt = Math.max(bucket.updatedAt, updatedAt);
            }
            bucket.counts.set(cli, (bucket.counts.get(cli) ?? 0) + count);
        };

        const [cliFound, codexScopes] = await Promise.all([
            this.cliHistory.discoverWorkspaces(distro).catch(() => []),
            this.codex.scopes([distro]).catch(() => [] as CodexScope[]),
        ]);
        for (const item of cliFound) {
            add(item.directory, item.cli, item.count, item.updatedAt);
        }

        const matchingScopes = codexScopes.filter(scope => scope.distro?.toLowerCase() === distro?.toLowerCase());
        const codexLists = await Promise.all(matchingScopes.map(scope => localHistory(scope.home, 150).catch(() => [])));
        const seenCodexIds = new Set<string>();
        for (const list of codexLists) {
            for (const session of list) {
                const dedup = session.id.toLowerCase();
                if (seenCodexIds.has(dedup)) continue;
                seenCodexIds.add(dedup);
                add(session.cwd, 'codex', 1, session.updatedAt);
            }
        }

        const results: DiscoveredProject[] = [];
        for (const bucket of merged.values()) {
            const clis = [...bucket.counts.entries()]
                .sort((a, b) => b[1] - a[1])
                .map(([executable, count]) => {
                    const brand = cliBrand(executable);
                    return {
                        executable,
                        name: brand?.name ?? executable,
                        icon: brand?.source ?? '',
                        count,
                    };
                });
            const totalSessions = clis.reduce((sum, item) => sum + item.count, 0);
            const active = this.projects.find(item => item.distro?.toLowerCase() === distro?.toLowerCase() && equalPath(item.directory, bucket.directory, distro));
            const removed = active ? undefined : this.projectRecords.find(item => item.removed && item.distro?.toLowerCase() === distro?.toLowerCase() && equalPath(item.directory, bucket.directory, distro));
            const name = (distro ? posix : win32).basename(bucket.directory) || bucket.directory;
            results.push({
                directory: bucket.directory,
                name,
                distro,
                totalSessions,
                updatedAt: bucket.updatedAt,
                clis,
                summary: clis.map(item => `${item.name} ${item.count}`).join(' · '),
                existingProjectId: active?.id,
                removedProjectId: removed?.id,
            });
        }
        return results
            .sort((a, b) => {
                const aAdded = a.existingProjectId ? 1 : 0;
                const bAdded = b.existingProjectId ? 1 : 0;
                if (aAdded !== bAdded) return aAdded - bAdded;
                if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt;
                return b.totalSessions - a.totalSessions;
            })
            .slice(0, 100);
    }

    async inspectProjectCandidate(rawPath: string, distro?: string, discovered?: DiscoveredProject[]): Promise<ProjectCandidateReport> {
        const cleaned = rawPath.trim().replace(/^(['"])(.*)\1$/, '$2').trim();
        if (!cleaned) {
            return { rawPath, normalizedPath: '', distro, folderName: '', status: 'empty' };
        }
        const normalizePosix = (value: string) => {
            const norm = posix.normalize((value || '/').replace(/\\/g, '/'));
            return norm.length > 1 ? norm.replace(/\/+$/, '') : norm;
        };
        const normalizeWin = (value: string) => {
            const norm = win32.normalize(value.replace(/\//g, '\\'));
            if (/^[a-zA-Z]:\\$/.test(norm) || /^\\\\[^\\]+\\[^\\]+\\?$/.test(norm)) return norm;
            return norm.replace(/\\+$/, '');
        };

        const wslShare = cleaned.match(/^(?:\\\\|\/\/)(?:wsl\.localhost|wsl\$)[\\/]([^\\/]+)(.*)$/i);
        let normalizedPath = '';
        let warningKind: ProjectCandidateReport['warningKind'];
        let warningMessage: string | undefined;
        let suggestedDistro: string | undefined;
        let suggestedPath: string | undefined;
        let suggestedLabel: string | undefined;

        if (wslShare) {
            const uncDistro = wslShare[1];
            const linuxPath = normalizePosix(wslShare[2] || '/');
            if (!distro) {
                return {
                    rawPath,
                    normalizedPath: cleaned,
                    distro,
                    folderName: posix.basename(linuxPath) || linuxPath,
                    status: 'invalid',
                    message: this.i18n.text(`当前处于 PowerShell 7 环境，而该路径属于 WSL · ${uncDistro}。`, `PowerShell 7 is selected, but this path belongs to WSL · ${uncDistro}.`),
                    warningKind: 'wsl-unc-in-win',
                    warningMessage: this.i18n.text(`检测到 WSL · ${uncDistro} 映射路径，不会静默偷换环境，请确认是否切到 WSL。`, `Detected a WSL · ${uncDistro} UNC path. Switch explicitly to WSL instead of silently changing environments.`),
                    suggestedDistro: uncDistro,
                    suggestedPath: linuxPath,
                    suggestedLabel: `WSL · ${uncDistro}`,
                };
            }
            if (uncDistro.toLowerCase() !== distro.toLowerCase()) {
                return {
                    rawPath,
                    normalizedPath: cleaned,
                    distro,
                    folderName: posix.basename(linuxPath) || linuxPath,
                    status: 'invalid',
                    message: this.i18n.text(`该路径属于 WSL · ${uncDistro}，与当前选中的 ${distro} 不一致。`, `This path belongs to WSL · ${uncDistro}, not ${distro}.`),
                    warningKind: 'wsl-other-distro',
                    warningMessage: this.i18n.text(`检测到另一发行版 WSL · ${uncDistro} 的映射路径，点击右侧一键切换。`, `Detected path from another WSL distro (${uncDistro}). Switch to it with one click.`),
                    suggestedDistro: uncDistro,
                    suggestedPath: linuxPath,
                    suggestedLabel: `WSL · ${uncDistro}`,
                };
            }
            normalizedPath = linuxPath;
        } else if (distro) {
            const winDrive = cleaned.match(/^([a-zA-Z]):(?:[\\/](.*))?$/);
            const mntDrive = cleaned.match(/^\/mnt\/([a-zA-Z])(?:\/(.*))?$/);
            if (winDrive || mntDrive) {
                const drive = (winDrive ? winDrive[1] : mntDrive![1]).toLowerCase();
                const rest = (winDrive ? (winDrive[2] ?? '') : (mntDrive![2] ?? '')).replace(/\\/g, '/').replace(/^\/+/, '');
                normalizedPath = normalizePosix(`/mnt/${drive}${rest ? `/${rest}` : ''}`);
                suggestedDistro = '';
                suggestedPath = normalizeWin(`${drive.toUpperCase()}:\\${rest.replace(/\//g, '\\')}`);
                suggestedLabel = 'PowerShell 7';
                warningKind = 'cross-drive';
                warningMessage = this.i18n.text(
                    '检测到 Windows 跨盘路径，WSL 2 访问 /mnt/ I/O 较慢且易丢文件监听，建议改用 PowerShell 7。',
                    'Windows cross-drive path detected. WSL 2 /mnt/ I/O is slow and drops file watchers; PowerShell 7 is recommended.',
                );
            } else {
                normalizedPath = normalizePosix(cleaned);
                if (!posix.isAbsolute(normalizedPath)) {
                    return {
                        rawPath,
                        normalizedPath,
                        distro,
                        folderName: '',
                        status: 'invalid',
                        message: this.i18n.text('WSL 环境请输入以 / 开头的 Linux 绝对路径（如 /home/user/project）。', 'Enter a Linux absolute path starting with / for WSL (e.g. /home/user/project).'),
                    };
                }
            }
        } else {
            if (cleaned.startsWith('/') && !cleaned.startsWith('//')) {
                return {
                    rawPath,
                    normalizedPath: cleaned,
                    distro,
                    folderName: posix.basename(cleaned) || cleaned,
                    status: 'invalid',
                    message: this.i18n.text('PowerShell 7 环境请输入盘符绝对路径（如 E:\\Project\\MyApp），或先切换到 WSL 环境。', 'Enter a Windows drive path (e.g. E:\\Project\\MyApp) for PowerShell 7, or switch to WSL.'),
                };
            }
            normalizedPath = normalizeWin(cleaned);
            if (!/^[a-zA-Z]:\\/.test(normalizedPath) && !/^\\\\[^\\]+\\[^\\]+/.test(normalizedPath)) {
                return {
                    rawPath,
                    normalizedPath,
                    distro,
                    folderName: '',
                    status: 'invalid',
                    message: this.i18n.text('请输入有效的 Windows 绝对路径（如 E:\\Project\\MyApp）。', 'Enter a valid Windows absolute path (e.g. E:\\Project\\MyApp).'),
                };
            }
        }

        const folderName = (distro ? posix : win32).basename(normalizedPath) || normalizedPath;
        const matchedDiscovered = discovered?.find(item => item.distro?.toLowerCase() === distro?.toLowerCase() && equalPath(item.directory, normalizedPath, distro));
        const active = this.projects.find(item => item.distro?.toLowerCase() === distro?.toLowerCase() && equalPath(item.directory, normalizedPath, distro));
        if (active) {
            return {
                rawPath,
                normalizedPath,
                distro,
                folderName: active.name,
                status: 'duplicate',
                branch: this.branches.get(active.id),
                existingProjectId: active.id,
                existingProjectName: active.name,
                discovered: matchedDiscovered,
                warningKind,
                warningMessage,
                suggestedDistro,
                suggestedPath,
                suggestedLabel,
            };
        }

        const probe: Project = { id: '', name: folderName, directory: normalizedPath, distro };
        try {
            await checkDirectory(probe);
        } catch (err) {
            return {
                rawPath,
                normalizedPath,
                distro,
                folderName,
                status: 'invalid',
                message: err instanceof Error ? err.message.split('\n')[0] : this.i18n.text('目录不存在或无法访问。', 'Directory does not exist or cannot be accessed.'),
                discovered: matchedDiscovered,
                warningKind,
                warningMessage,
                suggestedDistro,
                suggestedPath,
                suggestedLabel,
            };
        }

        const branch = await gitBranch(probe).catch(() => undefined);
        const removed = this.projectRecords.find(item => item.removed && item.distro?.toLowerCase() === distro?.toLowerCase() && equalPath(item.directory, normalizedPath, distro));
        if (removed) {
            return {
                rawPath,
                normalizedPath,
                distro,
                folderName: removed.name,
                status: 'removed',
                branch,
                removedProjectId: removed.id,
                removedProjectName: removed.name,
                discovered: matchedDiscovered,
                warningKind,
                warningMessage,
                suggestedDistro,
                suggestedPath,
                suggestedLabel,
            };
        }

        return {
            rawPath,
            normalizedPath,
            distro,
            folderName,
            status: 'valid',
            branch,
            discovered: matchedDiscovered,
            warningKind,
            warningMessage,
            suggestedDistro,
            suggestedPath,
            suggestedLabel,
        };
    }

    async addFolder(directory: string, distro?: string, customName?: string): Promise<Project> {
        ({ directory, distro } = await resolveProjectLocation(directory, distro));
        const trimmedName = (customName ?? '').trim().slice(0, 60);
        const name = trimmedName || (distro ? posix : win32).basename(directory) || directory;
        const project: ProjectRecord = { id: randomUUID(), name, directory, distro, addedAt: Date.now() };
        await checkDirectory(project);
        const existing = this.projectRecords.find(item => item.distro?.toLowerCase() === distro?.toLowerCase() && equalPath(item.directory, directory, distro));
        if (existing) {
            existing.addedAt = Date.now();
            if (trimmedName && existing.name !== trimmedName) {
                existing.name = trimmedName;
                save(projectsKey, existing);
            }
            this.folded.delete(existing.id);
            this.unfolded.add(existing.id);
            this.restoreProject(existing.id);
            return existing;
        }
        save(projectsKey, project);
        this.projectRecords.push(project);
        this.restoreProject(project.id);
        return project;
    }

    async openProjectFolder(project: Project): Promise<void> {
        await checkDirectory(project);
        const target = project.distro ? await localReadPath(project.directory, project.distro) : project.directory;
        if (!this.platform.openPath) throw new Error(this.i18n.text('当前 Tabby 环境不支持打开系统文件夹。', 'Opening folders is not supported in this Tabby environment.'));
        this.platform.openPath(target);
    }

    async openProjectShell(project: Project): Promise<void> {
        await checkDirectory(project);
        const pane = await this.profiles.openNewTabForProfile(shellProfileFor(project));
        if (!pane) throw new Error(this.i18n.text('Tabby 未能创建本地终端。', 'Tabby failed to create a local terminal.'));
        if (project.distro) this.attachWslLinkHandler(pane, project.distro);
    }

    removeProject(project: Project): void {
        const record: ProjectRecord = { ...project, removed: true };
        save(projectsKey, record);
        this.projectRecords = this.projectRecords.map(item => item.id === project.id ? record : item);
        this.projects = this.projectRecords.filter(item => !item.removed);
        this.historyLoads.delete(project.id);
        this.projectHistory.delete(project.id);
        this.allProjectHistory.delete(project.id);
        this.pendingHistory.delete(project.id);
        this.historyScan.delete(project.id);
        this.historyHasMore.delete(project.id);
        this.projectUsageCache.delete(project.id);
        this.gitStates.delete(project.id);
        this.branches.delete(project.id);
        this.clearGitRetry(project.id);
        if (this.selected?.projectId === project.id) this.selectTask(null);
        this.treeVersion++;
        this.scheduleSidebarSnapshotSave();
    }

    private restoreProject(id: string): void {
        const record = this.projectRecords.find(project => project.id === id);
        if (!record) return;
        if (record.removed) {
            save<ProjectRecord>(projectsKey, { ...record, removed: false });
            record.removed = false;
        }
        this.projects = this.projectRecords.filter(item => !item.removed);
        this.treeVersion++;
        void this.refreshBranch(record);
        void this.loadRecentHistory(record);
        this.preloadCli(record.distro);
    }

    isHistoryRemoved(entry: HistoryEntry): boolean {
        return this.isSessionKeyRemoved(this.entryKey(entry));
    }

    private isSessionKeyRemoved(key: string): boolean {
        return this.removedSessionRecords.some(item => item.sessionKey === key);
    }

    private isSessionKeyDeleted(key: string): boolean {
        return this.removedSessionRecords.some(item => item.deleted && item.sessionKey === key);
    }

    private storeRemovedSessionRecords(records: RemovedSessionRecord[]): void {
        localStorage.setItem(removedSessionsKey, JSON.stringify(records));
        this.removedSessionRecords = records;
        this.removedSessions = records.filter(record => !record.deleted);
    }

    private entryKey(entry: HistoryEntry): string {
        return historyId(entry.scope.distro, entry.scope.id, entry.id, entry.cli?.executable);
    }

    private taskSessionKey(task: TaskRecord): string | undefined {
        const distro = this.projectById(task.projectId)?.distro;
        if (task.cliSession) return historyId(distro, task.cliSession.directoryId ?? defaultAccount, task.cliSession.id, task.cliSession.executable);
        return task.codex?.sessionId ? historyId(distro, task.codex.accountId, task.codex.sessionId) : undefined;
    }

    private isTaskRemoved(task: Task): boolean {
        const key = this.taskSessionKey(task);
        return this.removedSessionRecords.some(item => item.taskId === task.id || (key && item.sessionKey === key));
    }

    private isTaskDeleted(task: TaskRecord): boolean {
        const key = this.taskSessionKey(task);
        return this.removedSessionRecords.some(item => item.deleted && (item.taskId === task.id || (key && item.sessionKey === key)));
    }

    projectById(id: string): Project | undefined {
        return this.projectRecords.find(project => project.id === id);
    }

    removedSessionCli(record: RemovedSession): string {
        const raw = record.executable
            ?? record.entry?.cli?.executable
            ?? (record.taskId ? this.tasks.find(t => t.id === record.taskId)?.executable : undefined)
            ?? record.sessionKey?.split('|')[2]
            ?? 'codex';
        return cliBrand(raw)?.executable ?? raw;
    }

    private persistSessionTitle(key: string | undefined, title?: string): void {
        if (!key) return;
        const normalized = title?.trim();
        if (normalized && this.isSessionKeyDeleted(key)) return;
        if (normalized) this.sessionTitles.set(key, normalized);
        else this.sessionTitles.delete(key);
        localStorage.setItem(sessionTitlesKey, JSON.stringify(Object.fromEntries(this.sessionTitles)));
    }

    private updateCachedHistoryTitle(projectId: string, sessionKey: string, title: string): void {
        const patch = (entries?: HistoryEntry[]) => {
            if (!entries) return;
            for (const item of entries) {
                if (this.entryKey(item) === sessionKey) item.title = title;
            }
        };
        patch(this.projectHistory.get(projectId));
        patch(this.allProjectHistory.get(projectId));
    }

    hasCustomSessionTitle(item: Task | HistoryEntry): boolean {
        if ('scope' in item) return this.sessionTitles.has(this.entryKey(item));
        const key = this.taskSessionKey(item);
        return Boolean(item.customTitle || (key && this.sessionTitles.has(key)));
    }

    renameSession(project: Project, item: Task | HistoryEntry, rawName: string): boolean {
        const next = rawName.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 120);
        if (!next) return false;
        if ('projectId' in item) {
            item.name = next;
            item.customTitle = true;
            const key = this.taskSessionKey(item);
            if (key) {
                this.persistSessionTitle(key, next);
                this.updateCachedHistoryTitle(project.id, key, next);
            }
            this.bindings.get(item.id)?.pane.setTitle?.(`${item.name} · ${project.name}`);
            this.saveTask(item);
            void this.syncLivePaneProfile(item, project);
            return true;
        }
        const key = this.entryKey(item);
        this.persistSessionTitle(key, next);
        item.title = next;
        this.updateCachedHistoryTitle(project.id, key, next);
        const bound = this.historyTask(item, project.id);
        if (bound) {
            bound.name = next;
            bound.customTitle = true;
            this.bindings.get(bound.id)?.pane.setTitle?.(`${bound.name} · ${project.name}`);
            this.saveTask(bound);
            void this.syncLivePaneProfile(bound, project);
        } else {
            this.treeVersion++;
        }
        return true;
    }

    resetSessionTitle(project: Project, item: Task | HistoryEntry): void {
        if ('projectId' in item) {
            const previous = item.name;
            const key = this.taskSessionKey(item);
            this.persistSessionTitle(key, undefined);
            item.customTitle = undefined;
            const candidates = [item.cliSession?.title, item.detail?.title, item.codex?.title, cliBrand(item.executable)?.name, item.executable];
            const fallback = candidates.find(val => val && val !== previous) || cliBrand(item.executable)?.name || item.executable;
            item.name = fallback;
            if (key) this.updateCachedHistoryTitle(project.id, key, fallback);
            this.bindings.get(item.id)?.pane.setTitle?.(`${item.name} · ${project.name}`);
            this.saveTask(item);
            void this.syncLivePaneProfile(item, project);
            void this.updateDetails(item, true, false, true);
            void this.loadRecentHistory(project);
            return;
        }
        const key = this.entryKey(item);
        this.persistSessionTitle(key, undefined);
        const fallback = item.cli?.title || cliBrand(item.cli?.executable ?? 'codex')?.name || item.title;
        if (item.cli?.title) {
            item.title = item.cli.title;
            this.updateCachedHistoryTitle(project.id, key, item.cli.title);
        }
        const bound = this.historyTask(item, project.id);
        if (bound) {
            bound.customTitle = undefined;
            bound.name = bound.cliSession?.title || bound.codex?.title || fallback;
            this.bindings.get(bound.id)?.pane.setTitle?.(`${bound.name} · ${project.name}`);
            this.saveTask(bound);
            void this.syncLivePaneProfile(bound, project);
        } else {
            this.treeVersion++;
        }
        void this.refreshProjectHistory(project);
    }

    removeSession(project: Project, item: Task | HistoryEntry): void {
        const task = 'projectId' in item ? item : undefined;
        const entry = 'scope' in item ? item : undefined;
        const sessionKey = entry ? this.entryKey(entry) : task ? this.taskSessionKey(task) : undefined;
        const rawExec = task ? task.executable : (entry?.cli?.executable ?? 'codex');
        const executable = cliBrand(rawExec)?.executable ?? rawExec;
        const record: RemovedSession = {
            id: randomUUID(),
            title: 'name' in item ? item.name : item.title,
            projectId: project.id,
            projectName: project.name,
            distro: project.distro,
            executable,
            removedAt: Date.now(),
            taskId: task?.id,
            sessionKey,
            entry,
        };
        this.storeRemovedSessionRecords([...load<RemovedSessionRecord>(removedSessionsKey), record]);
        if (task && this.selected === task) this.selectTask(null);
        this.treeVersion++;
        void this.loadRecentHistory(project);
    }

    restoreRemovedSession(record: RemovedSession): void {
        this.restoreRemovedSessions([record]);
    }

    restoreRemovedSessions(records: RemovedSession[]): void {
        if (!records.length) return;
        const ids = new Set(records.map(r => r.id));
        const stored = load<RemovedSessionRecord>(removedSessionsKey);
        const restorable = stored.filter((record): record is RemovedSession => !record.deleted && ids.has(record.id));
        if (!restorable.length) return;
        const affectedProjects = new Set<Project>();
        for (const record of restorable) {
            if (!this.projects.some(project => project.id === record.projectId)) this.restoreProject(record.projectId);
            const project = this.projects.find(item => item.id === record.projectId);
            if (project) {
                affectedProjects.add(project);
                if (record.entry && !this.historyTask(record.entry, project.id)) this.recordHistory(project, record.entry);
            }
        }
        this.storeRemovedSessionRecords(stored.filter(item => item.deleted || !ids.has(item.id)));
        this.treeVersion++;
        for (const project of affectedProjects) void this.loadRecentHistory(project);
    }

    deleteRemovedSessions(records: readonly RemovedSession[]): void {
        const ids = new Set(records.map(record => record.id));
        const stored = load<RemovedSessionRecord>(removedSessionsKey);
        if (!stored.some(record => !record.deleted && ids.has(record.id))) return;
        this.storeRemovedSessionRecords(stored.flatMap((record): RemovedSessionRecord[] => {
            if (record.deleted || !ids.has(record.id)) return [record];
            const task = this.tasks.find(item => item.id === record.taskId);
            const sessionKey = record.sessionKey ?? (record.entry ? this.entryKey(record.entry) : task && this.taskSessionKey(task));
            // Keep only the identifiers needed to prevent rediscovery from the CLI's history.
            return record.taskId || sessionKey ? [{ id: record.id, deleted: true, taskId: record.taskId, sessionKey }] : [];
        }));
        this.tasks = this.tasks.filter(task => this.bindings.has(task.id) || this.startingTask === task || !this.isTaskDeleted(task));
        this.treeVersion++;
        this.scheduleSidebarSnapshotSave();
        const savedTasks = load<TaskRecord>(tasksKey);
        const retainedTasks = savedTasks.filter(task => !this.isTaskDeleted(task));
        if (retainedTasks.length < savedTasks.length) localStorage.setItem(tasksKey, JSON.stringify(retainedTasks));
        const titles = loadSessionTitles();
        let titlesChanged = false;
        for (const record of this.removedSessionRecords) {
            if (record.deleted && record.sessionKey) {
                this.sessionTitles.delete(record.sessionKey);
                if (titles.delete(record.sessionKey)) titlesChanged = true;
            }
        }
        if (titlesChanged) localStorage.setItem(sessionTitlesKey, JSON.stringify(Object.fromEntries(titles)));
    }

    historyProject(entry: HistoryEntry): Project | undefined {
        const exact = this.projects.find(project => project.distro === entry.scope.distro && equalPath(project.directory, entry.cwd, project.distro));
        return exact ?? this.projects.filter(project => project.distro === entry.scope.distro && withinProject(entry.cwd, project.directory, project.distro))
            .sort((a, b) => b.directory.length - a.directory.length)[0];
    }

    historyTask(entry: HistoryEntry, projectId = this.historyProject(entry)?.id): Task | undefined {
        if (!projectId) return;
        const key = this.entryKey(entry);
        return this.tasks.find(task => task.projectId === projectId && this.taskSessionKey(task) === key);
    }

    async createTask(project: Project, name: string, command: Command, codex?: TaskRecord['codex'], directory?: string): Promise<void> {
        const cli = configurableCli(command.executable);
        const dataDirectory = cli ? this.cliDirectories.preferred(cli, project.distro)?.directory : undefined;
        const now = Date.now();
        await this.start(this.newTask({
            id: randomUUID(), projectId: project.id, name, ...command, codex, directory, dataDirectory,
            lastActiveAt: now,
        }));
    }

    private newTask(record: TaskRecord): Task {
        save(tasksKey, record);
        const task: Task = { ...record, status: 'stopped', unread: false };
        this.tasks.push(task);
        this.treeVersion++;
        return task;
    }

    private recordHistory(project: Project, entry: HistoryEntry): Task {
        const cli = entry.cli;
        const directory = equalPath(entry.cwd, project.directory, project.distro) ? undefined : entry.cwd;
        const custom = this.sessionTitles.get(this.entryKey(entry));
        const name = custom ?? entry.title;
        return this.newTask({ id: randomUUID(), projectId: project.id, name, customTitle: custom ? true : undefined, executable: cli?.executable ?? 'codex',
            args: cli?.args ?? [], cliSession: cli, directory, lastActiveAt: entry.updatedAt,
            codex: cli ? undefined : { accountId: entry.scope.id, sessionId: entry.id, title: entry.title } });
    }

    async start(task: Task): Promise<void> {
        if (task.status === 'starting' || task.status === 'running') return;
        const parent = this.projectFor(task);
        if (!parent) return;
        const project = task.directory ? { ...parent, directory: task.directory } : parent;
        const previousPane = this.bindings.get(task.id)?.pane;
        this.release(task);
        if (previousPane && !previousPane.session?.open) {
            try { previousPane.destroy?.(); } catch { /* Ignore already-destroyed tab panes. */ }
        }
        const isBrandNewSession = !task.cliSession && !task.codex?.sessionId && !task.args.length;
        let newSessionExcluded: Set<string> | undefined;
        if (isBrandNewSession) {
            newSessionExcluded = new Set<string>();
            for (const other of this.tasksFor(parent)) {
                const key = this.taskSessionKey(other);
                if (key) newSessionExcluded.add(key);
            }
            for (const entry of [...(this.projectHistory.get(parent.id) ?? []), ...(this.allProjectHistory.get(parent.id) ?? [])]) {
                newSessionExcluded.add(this.entryKey(entry));
            }
            task.startedAt = Date.now();
            task.lastActiveAt = task.startedAt;
        }
        this.setTaskStatus(task, 'starting');
        task.error = undefined;
        this.startingTask = task;
        this.selectTask(task);
        let meter: Awaited<ReturnType<typeof prepareAgyMeter>>;
        try {
            await checkDirectory(project);
            if (!await detect(project, task.executable)) throw new Error(this.i18n.text(`当前环境未找到 ${task.executable}。`, `${task.executable} was not found in the current environment.`));
            const cli = configurableCli(task.executable);
            const brandExec = cliBrand(task.executable)?.executable;
            const dataDirectory = task.cliSession?.dataDirectory ?? task.dataDirectory;
            const baseEnv = cli && dataDirectory ? { [directoryVariables[cli]]: dataDirectory,
                ...(cli === 'kimi' ? { KIMI_SHARE_DIR: dataDirectory } : {}) } : undefined;
            const env = brandExec === 'pi' ? { ...baseEnv, PI_PROGRAM_STATUS: '1' } : baseEnv;
            let command: Command = env
                ? { executable: task.executable, args: isBrandNewSession ? [] : [...task.args], env }
                : { executable: task.executable, args: isBrandNewSession ? [] : [...task.args] };
            if (task.codex) {
                const scope = await this.codex.scope(project.distro, task.codex.accountId);
                command = {
                    executable: task.executable, codexHome: scope.directory,
                    args: codexInteractiveArgs(isBrandNewSession ? undefined : task.codex.sessionId),
                };
            } else if (cliBrand(task.executable)?.executable === 'agy' || cli === 'claude') {
                task.detail = undefined;
                meter = await prepareAgyMeter(project, command, cli === 'claude' ? 'claude' : 'agy', task.id).catch(() => undefined);
                if (meter) command = meter.command;
            }
            command = await prepareWslClipboard(project, command, brandExec);
            const pane = await this.profiles.openNewTabForProfile(profileFor(
                task.id, `${task.name} · ${project.name}`, project, command, statusColors.starting,
                isTrackedAiTask(task) ? 'keep' : 'close',
            ));
            if (!pane) throw new Error(this.i18n.text('Tabby 未能创建本地终端。', 'Tabby failed to create a local terminal.'));
            const now = Date.now();
            task.startedAt = now;
            task.lastActiveAt = now;
            try { this.saveTask(task); } catch { /* The terminal session has already started. */ }
            this.bind(task, pane);
            if (newSessionExcluded) this.newSessionExcludedKeys.set(task.id, newSessionExcluded);
            if (meter) {
                const link = meter;
                const events = this.bindings.get(task.id)!.events;
                this.agyMeterFiles.set(task.id, link.resultFile);
                this.attachAgyMeter(task, pane, project, dataDirectory, link.subscribe, events, link.dispose);
            }
            this.select(task);
        } catch (error) {
            meter?.dispose();
            this.setTaskStatus(task, 'failed');
            task.error = error instanceof Error ? error.message.split('\n')[0] : this.i18n.text('启动失败。', 'Failed to start.');
        } finally {
            if (this.startingTask === task) this.startingTask = undefined;
        }
    }

    async restoreHistory(entry: HistoryEntry): Promise<void> {
        if (this.isSessionKeyDeleted(this.entryKey(entry))) {
            throw new Error(this.i18n.text('这条工作台会话记录已删除。', 'This workbench session record was deleted.'));
        }
        let project = this.historyProject(entry);
        const matching = this.historyTask(entry, project?.id);
        if (matching) {
            if (matching.status === 'stopped' || matching.status === 'failed') await this.start(matching);
            else this.select(matching);
            if (matching.status === 'failed') throw new Error(matching.error);
            return;
        }
        if (!project) {
            await this.addFolder(entry.cwd, entry.scope.distro);
            project = this.historyProject(entry);
        }
        if (!project) throw new Error(this.i18n.text('无法定位会话对应的项目目录。', 'Could not locate the project directory for this session.'));
        const restored = this.recordHistory(project, entry);
        await this.start(restored);
        if (restored.status === 'failed') throw new Error(restored.error);
    }

    private fetchLiveAgyQuota(task: Task, project: Project): Promise<Quota | undefined> {
        const key = this.authRuntimeKey(task) ?? `${project.distro?.toLowerCase() ?? 'windows'}:agy`;
        const inflight = this.agyUsageInFlight.get(key);
        if (inflight) return inflight;
        const execName = task.executable?.trim() || 'agy';
        const request = readAgyUsage(project, execName)
            .then(output => parseAgyUsage(output, Date.now(), task.detail?.model))
            .catch(() => undefined)
            .finally(() => {
                if (this.agyUsageInFlight.get(key) === request) {
                    this.agyUsageInFlight.delete(key);
                }
            });
        this.agyUsageInFlight.set(key, request);
        return request;
    }

    private syncTaskSharedAgyQuota(task: Task): void {
        const sharedKey = this.authRuntimeKey(task);
        const shared = sharedKey ? this.sharedAgyQuota.get(sharedKey) : undefined;
        if (!shared) return;
        const now = Date.now();
        const preferred = preferAgyQuota(task.detail?.quota, shared, now);
        if (!preferred || preferred === task.detail?.quota) return;
        const nextQuota = agyQuotaForModel(preferred, task.detail?.model);
        this.zone.run(() => {
            task.detail = {
                ...task.detail,
                quota: nextQuota,
            };
        });
    }

    private async maybeAutoRefreshAgyQuota(task: Task | null | undefined): Promise<void> {
        if (!task || this.isWindowHidden()) return;
        if (cliBrand(task.executable)?.executable !== 'agy') return;
        if (this.authWaitingTasks.has(task.id) || this.activeAgyReauth(task.id)) return;
        this.syncTaskSharedAgyQuota(task);
        const now = Date.now();
        const hasQuota = Boolean(task.detail?.quota);
        const needsMissingRefresh = !hasQuota && task.status === 'running' && Boolean(task.startedAt && now - task.startedAt >= 15_000);
        if (hasQuota ? !hasStaleActiveAgyWindow(task.detail?.quota, now) : !needsMissingRefresh) return;
        const project = this.projectFor(task);
        if (!project) return;
        const key = this.authRuntimeKey(task) ?? `${project.distro?.toLowerCase() ?? 'windows'}:agy`;
        const hasInflight = this.agyUsageInFlight.has(key);
        if (!hasInflight) {
            const prev = this.agyAutoRefreshState.get(key);
            const backoff = prev ? Math.min(15 * 60_000, 60_000 * Math.pow(2, prev.failures)) : 0;
            if (prev && now - prev.at < backoff) return;
            this.agyAutoRefreshState.set(key, { at: now, failures: (prev?.failures ?? 0) + 1 });
        }
        const markedRefreshing = !task.refreshing;
        if (markedRefreshing) {
            this.zone.run(() => { task.refreshing = true; });
        }
        try {
            const live = await this.fetchLiveAgyQuota(task, project);
            if (!live) return;
            const shared = this.sharedAgyQuota.get(key);
            const baseline = preferAgyQuota(task.detail?.quota, shared, Date.now());
            const merged = preferAgyQuota(baseline, live, Date.now(), { preferCandidateOnTie: true }) ?? live;
            const activeQuota = agyQuotaForModel(merged, task.detail?.model);
            if (!hasStaleActiveAgyWindow(activeQuota)) {
                this.agyAutoRefreshState.set(key, { at: Date.now(), failures: 0 });
            }
            this.zone.run(() => {
                task.detail = {
                    ...task.detail,
                    quota: activeQuota,
                };
                this.broadcastAgyQuota(task, merged, true);
            });
        } finally {
            if (markedRefreshing) {
                this.zone.run(() => { task.refreshing = false; });
            }
        }
    }

    private codexScopeKey(task: Task, project?: Project): string | undefined {
        if (!task.codex) return undefined;
        const owner = project ?? this.projectFor(task);
        if (!owner) return undefined;
        return `${owner.distro ?? 'windows'}|${task.codex.accountId || defaultAccount}`;
    }

    private syncTaskSharedCodexQuota(task: Task): void {
        const scopeKey = this.codexScopeKey(task);
        if (!scopeKey) return;
        const shared = this.codex.cachedQuota(scopeKey);
        if (!shared) return;
        const merged = mergeCodexQuotas(task.detail?.quota, shared);
        if (!merged) return;
        const nextDetail: SessionDetails = { ...task.detail, quota: merged };
        if (sessionDetailEqual(task.detail, nextDetail)) return;
        this.zone.run(() => {
            task.detail = nextDetail;
        });
    }

    private broadcastCodexQuota(scopeKey: string, freshQuota: Quota): void {
        const now = Date.now();
        if (!hasStaleCodexWindow(freshQuota, now)) {
            this.codexAutoRefreshState.delete(scopeKey);
        }
        for (const other of this.tasks) {
            if (!other.codex || (other.status !== 'running' && !other.dormant)) continue;
            if (this.codexScopeKey(other) !== scopeKey) continue;
            const merged = mergeCodexQuotas(other.detail?.quota, freshQuota);
            if (!merged) continue;
            const nextDetail: SessionDetails = { ...other.detail, quota: merged };
            if (sessionDetailEqual(other.detail, nextDetail)) continue;
            other.detail = nextDetail;
        }
    }

    private async maybeAutoRefreshCodexQuota(task: Task | null | undefined): Promise<void> {
        if (!task || !task.codex || this.isWindowHidden()) return;
        if (this.authWaitingTasks.has(task.id)) return;
        const project = this.projectFor(task);
        if (!project) return;
        const scopeKey = this.codexScopeKey(task, project);
        if (!scopeKey) return;
        this.syncTaskSharedCodexQuota(task);
        const now = Date.now();
        const hasQuota = Boolean(task.detail?.quota);
        const needsMissingRefresh = !hasQuota && task.status === 'running' && Boolean(task.startedAt && now - task.startedAt >= 15_000);
        if (hasQuota && !hasStaleActiveCodexWindow(task.detail?.quota, now)) {
            this.codexAutoRefreshState.delete(scopeKey);
            return;
        }
        if (!hasQuota && !needsMissingRefresh) return;
        const hasInflight = this.codex.hasPendingRefresh(scopeKey);
        if (!hasInflight) {
            const prev = this.codexAutoRefreshState.get(scopeKey);
            const backoff = prev ? Math.min(10 * 60_000, 30_000 * Math.pow(2, Math.max(0, prev.failures - 1))) : 0;
            if (prev && now - prev.at < backoff) return;
            this.codexAutoRefreshState.set(scopeKey, { at: now, failures: (prev?.failures ?? 0) + 1 });
        }
        const markedRefreshing = !task.refreshing;
        if (markedRefreshing) {
            this.zone.run(() => { task.refreshing = true; });
        }
        try {
            const scope = await this.codex.scope(project.distro, task.codex.accountId);
            const result = await this.codex.refresh(scope, task.codex.sessionId);
            if (!result.ok || !result.quota) return;
            const quota = result.quota;
            if (!hasStaleActiveCodexWindow(quota)) {
                this.codexAutoRefreshState.delete(scope.key);
            }
            this.zone.run(() => {
                const merged = mergeCodexQuotas(task.detail?.quota, quota) ?? quota;
                task.detail = { ...task.detail, quota: merged };
                this.broadcastCodexQuota(scope.key, merged);
            });
        } catch { /* Account or runtime may be temporarily unavailable. */ }
        finally {
            if (markedRefreshing) {
                this.zone.run(() => { task.refreshing = false; });
            }
        }
    }

    async refreshQuota(task: Task): Promise<void> {
        const project = this.projectFor(task);
        if (!project || task.refreshing) return;
        const brandExec = cliBrand(task.executable)?.executable;
        if (!task.codex && brandExec !== 'agy') return;
        this.zone.run(() => {
            task.refreshing = true;
            task.refreshMessage = undefined;
        });
        try {
            if (task.codex) {
                const scope = await this.codex.scope(project.distro, task.codex.accountId);
                const result = await this.codex.refresh(scope, task.codex.sessionId);
                this.zone.run(() => {
                    if (result.ok && result.quota) {
                        const merged = mergeCodexQuotas(task.detail?.quota, result.quota) ?? result.quota;
                        task.detail = { ...task.detail, quota: merged };
                        this.broadcastCodexQuota(scope.key, merged);
                        task.refreshMessage = this.i18n.text('额度已刷新', 'Quota refreshed');
                    } else if (result.reason === 'timeout') {
                        task.refreshMessage = this.i18n.text('Codex 额度请求超时，请检查代理或稍后重试', 'Codex quota request timed out');
                    } else if (result.reason === 'network') {
                        task.refreshMessage = this.i18n.text('Codex 额度网络请求失败，请检查代理后重试', 'Codex quota network request failed');
                    } else {
                        task.refreshMessage = this.i18n.text('Codex 当前未返回额度', 'Codex did not return quota data');
                    }
                });
                await this.updateDetails(task, true, false, true);
                return;
            }
            const sharedKey = this.authRuntimeKey(task);
            const live = await this.fetchLiveAgyQuota(task, project);
            if (live) {
                const now = Date.now();
                const shared = sharedKey ? this.sharedAgyQuota.get(sharedKey) : undefined;
                const baseline = preferAgyQuota(task.detail?.quota, shared, now);
                const merged = preferAgyQuota(baseline, live, now, { preferCandidateOnTie: true }) ?? live;
                if (sharedKey && !hasStaleAgyWindow(merged, now)) {
                    this.agyAutoRefreshState.set(sharedKey, { at: now, failures: 0 });
                }
                this.zone.run(() => {
                    task.detail = {
                        ...task.detail,
                        quota: agyQuotaForModel(merged, task.detail?.model),
                    };
                    this.broadcastAgyQuota(task, merged, true);
                    task.refreshMessage = this.i18n.text('已刷新实时额度', 'Live quota refreshed');
                });
                await this.updateDetails(task, true, false, true);
                return;
            }
            const beforeSig = agyQuotaSignature(task.detail?.quota);
            const beforeUpdated = task.detail?.quota?.updatedAt ?? 0;
            const meterFile = this.agyMeterFiles.get(task.id);
            if (meterFile) {
                try {
                    const { readFile } = await import('node:fs/promises');
                    const parsed = JSON.parse(await readFile(meterFile, 'utf8')) as AgyStatus;
                    if (parsed?.detail) {
                        const now = Date.now();
                        this.zone.run(() => {
                            const mergedQuota = preferAgyQuota(task.detail?.quota, parsed.detail.quota, now);
                            task.detail = {
                                ...task.detail,
                                ...parsed.detail,
                                quota: mergedQuota ? agyQuotaForModel(mergedQuota, parsed.detail.model ?? task.detail?.model) : undefined,
                                liveUsage: parsed.detail.liveUsage ?? task.detail?.liveUsage,
                                tokens: task.detail?.tokens ?? parsed.detail.tokens,
                            };
                            if (parsed.detail.quota && !hasStaleAgyWindow(parsed.detail.quota, now)) {
                                this.broadcastAgyQuota(task, parsed.detail.quota);
                            }
                        });
                    }
                } catch { /* Keep current meter snapshot if temporarily unreadable. */ }
            }
            this.syncTaskSharedAgyQuota(task);
            await this.updateDetails(task, true, false, true);
            const now = Date.now();
            const afterQuota = task.detail?.quota;
            const updatedLocally = Boolean(
                afterQuota
                && !hasStaleAgyWindow(afterQuota, now)
                && (agyQuotaSignature(afterQuota) !== beforeSig || afterQuota.updatedAt > beforeUpdated),
            );
            this.zone.run(() => {
                task.refreshMessage = updatedLocally
                    ? this.i18n.text('已同步本地最新快照', 'Synced latest local snapshot')
                    : this.i18n.text('无法从 Antigravity 获取最新额度', 'Unable to fetch live Antigravity quota');
            });
        } catch {
            this.zone.run(() => {
                task.refreshMessage = this.i18n.text('无法读取当前账号额度', 'Unable to read current account quota');
            });
        } finally {
            this.zone.run(() => { task.refreshing = false; });
        }
    }

    private focusedBackfillTarget(): { task: Task; pane: Tab } | undefined {
        const activeTab = this.app?.activeTab;
        if (!activeTab) return undefined;
        let focusedPane: Tab | null | undefined;
        if (typeof activeTab.getFocusedTab === 'function') {
            // Strict split-focus check: never guess or fall back to pane [0] when split focus is unknown.
            focusedPane = activeTab.getFocusedTab();
        } else if (typeof activeTab.getAllTabs === 'function') {
            const panes = activeTab.getAllTabs();
            focusedPane = panes.length === 1 ? panes[0] : undefined;
        } else {
            focusedPane = activeTab;
        }
        if (!focusedPane) return undefined;
        const entry = [...this.bindings.entries()].find(([, bound]) => bound.pane === focusedPane);
        if (!entry) return undefined;
        const task = this.tasks.find(item => item.id === entry[0]);
        if (!task || !isTrackedAiTask(task)) return undefined;
        const pane = entry[1].pane;
        if (!pane.session?.open || !pane.sendInput) return undefined;
        return { task, pane };
    }

    private liveBackfillActivity(task: Task, screen: TerminalScreen): CodexActivity | undefined {
        const snap = snapshotScreen(screen);
        if (hasScreenAuthPrompt(snap) || hasScreenConfirmPrompt(snap)) return 'confirm';
        if (hasScreenInterrupt(snap) || hasActiveFooterTasks(snap)) return 'working';
        if (task.codex) {
            if (codexScreenIsConfirm(snap)) return 'confirm';
            if (codexScreenIsIdle(snap)) {
                return !hasScreenAbort(snap) && (task.error || this.hasEffectiveLedgerError(task, snap, task.detail?.hasError, task.detail?.updatedAt, 'ready') || codexScreenHasError(snap)) ? 'error' : 'ready';
            }
            return undefined;
        }
        if (!this.updatingTasks.has(task.id) && hasScreenAuthPrompt(screen)) {
            this.authWaitingTasks.add(task.id);
            if (task.activity !== 'confirm') this.zone.run(() => this.setActivity(task, 'confirm'));
            return;
        }
        const exec = cliBrand(task.executable)?.executable ?? task.cliSession?.executable;
        if (exec === 'grok') return grokActivity(snap);
        if (exec === 'copilot') return copilotActivity(snap);
        if (exec === 'opencode') return openCodeActivity(snap);
        if (exec === 'pi' || exec === 'agy' || exec === 'claude' || exec === 'kimi') return terminalEditorActivity(snap);
        return undefined;
    }

    private backfillAvailability(): { ok: true; task: Task; pane: Tab } | { ok: false; reason: 'no-session' | 'not-ready' | 'bracketed-unsupported' } {
        const live = this.focusedBackfillTarget();
        if (!live) return { ok: false, reason: 'no-session' };
        const { task, pane } = live;
        const state = statusDisplay(task);
        if (task.status !== 'running'
            || (state !== 'ready' && state !== 'error')
            || this.updatingTasks.has(task.id)
            || this.restartingTasks.has(task.id)
            || this.authWaitingTasks.has(task.id)) {
            return { ok: false, reason: 'not-ready' };
        }
        const screen = pane.frontend?.xterm;
        if (!screen) return { ok: false, reason: 'not-ready' };
        const liveActivity = this.liveBackfillActivity(task, screen);
        if (liveActivity !== 'ready' && liveActivity !== 'error') {
            return { ok: false, reason: 'not-ready' };
        }
        if (!isPromptGateReady({
            now: Date.now(),
            lastVisibleOutputAt: this.lastVisibleOutputAt.get(task.id),
            oscState: this.oscProgramState.get(task.id),
            screenStarting: hasScreenStartupLoading(screen),
        })) {
            return { ok: false, reason: 'not-ready' };
        }
        if (typeof pane.frontend?.supportsBracketedPaste !== 'function' || !pane.frontend.supportsBracketedPaste()) {
            return { ok: false, reason: 'bracketed-unsupported' };
        }
        return { ok: true, task, pane };
    }

    backfillStatus(): { ok: boolean; reason?: 'no-session' | 'not-ready' | 'bracketed-unsupported' } {
        const check = this.backfillAvailability();
        return check.ok ? { ok: true } : { ok: false, reason: check.reason };
    }

    canBackfillPrompt(): boolean {
        return this.backfillAvailability().ok;
    }

    backfillPrompt(text: string): { ok: boolean; reason?: BackfillRejectReason } {
        const cleaned = text.replace(/(?:\r\n|\r|\n)+$/, '');
        if (!cleaned) return { ok: false, reason: 'empty' };
        if (hasUnsafeTerminalControlChars(cleaned)) return { ok: false, reason: 'control-chars' };
        const check = this.backfillAvailability();
        if (!check.ok) return { ok: false, reason: check.reason };
        const { task, pane } = check;
        if (this.focusedBackfillTarget()?.pane !== pane || this.bindings.get(task.id)?.pane !== pane || !pane.session?.open || !pane.sendInput) {
            return { ok: false, reason: 'no-session' };
        }
        const normalized = cleaned.replace(/\r\n/g, '\r').replace(/\n/g, '\r');
        pane.sendInput(`\x1b[200~${normalized}\x1b[201~`);
        this.zone.runOutsideAngular(() => {
            setTimeout(() => {
                try { pane.frontend?.focus?.(); } catch {}
            }, 30);
        });
        return { ok: true };
    }

    select(task: Task): void {
        const pane = this.bindings.get(task.id)?.pane;
        if (pane) {
            const parent = this.app.getParentTab(pane);
            if (parent || this.app.tabs.includes(pane)) {
                this.app.selectTab(parent ?? pane);
                parent?.focus?.(pane);
            }
        }
        this.selectTask(task);
    }

    private capturePaneScroll(task: Task): void {
        const xterm = this.bindings.get(task.id)?.pane.frontend?.xterm;
        const active = xterm?.buffer?.active;
        if (!active || active.type === 'alternate') return;
        const viewportY = active.viewportY;
        if (typeof viewportY !== 'number' || !Number.isFinite(viewportY)) return;
        this.paneScrollState.set(task.id, {
            atBottom: viewportY >= active.baseY - 1,
            line: viewportY,
        });
    }

    private restorePaneScroll(task: Task, afterFrontendReady = false): void {
        this.restoreScrollCleanup?.();
        this.restoreScrollCleanup = undefined;
        const pane = this.bindings.get(task.id)?.pane;
        if (!pane) return;
        const xterm = pane.frontend?.xterm;
        if (!pane.frontendIsReady && pane.frontendReady$) {
            const sub = pane.frontendReady$.subscribe(() => {
                sub.unsubscribe();
                if (this.selected === task && this.bindings.get(task.id)?.pane === pane) {
                    this.restorePaneScroll(task, true);
                }
            });
            this.restoreScrollCleanup = () => sub.unsubscribe();
            return;
        }
        if (!xterm?.buffer?.active || xterm.buffer.active.type === 'alternate') return;
        const saved = this.paneScrollState.get(task.id);
        const wantBottom = saved ? saved.atBottom : true;
        const targetLine = saved?.line ?? 0;

        const snap = () => {
            if (this.selected !== task || this.bindings.get(task.id)?.pane !== pane) return;
            const active = xterm.buffer?.active;
            if (!active || active.type === 'alternate') return;
            const viewport = xterm.element?.querySelector<HTMLElement>('.xterm-viewport');
            const prevBehavior = viewport?.style.scrollBehavior;
            if (viewport) viewport.style.scrollBehavior = 'auto';
            try {
                if (wantBottom) {
                    if (typeof active.viewportY !== 'number' || active.viewportY < active.baseY) {
                        xterm.scrollToBottom?.();
                    }
                    if (viewport && viewport.scrollTop + viewport.clientHeight < viewport.scrollHeight - 2) {
                        viewport.scrollTop = viewport.scrollHeight;
                    }
                } else if (typeof active.viewportY === 'number' && Math.abs(active.viewportY - targetLine) > 1) {
                    xterm.scrollToLine?.(Math.min(active.baseY, Math.max(0, targetLine)));
                }
            } finally {
                if (viewport) viewport.style.scrollBehavior = prevBehavior ?? '';
            }
        };

        this.zone.runOutsideAngular(() => {
            let cancelled = false;
            let userInteracted = false;
            const timers: ReturnType<typeof setTimeout>[] = [];
            let settleTimer: ReturnType<typeof setTimeout> | undefined;
            let writeListener: { dispose(): void } | undefined;
            let raf1: number | undefined;
            let raf2: number | undefined;
            const viewport = xterm.element?.querySelector<HTMLElement>('.xterm-viewport');
            const onUserScroll = () => {
                userInteracted = true;
                this.pendingInitialScroll.delete(task.id);
                cancel();
            };
            const onKeyScroll = (ev: KeyboardEvent) => {
                if (ev.key === 'PageUp' || ev.key === 'Home') onUserScroll();
            };
            const cancel = () => {
                if (cancelled) return;
                cancelled = true;
                if (raf1 !== undefined && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf1);
                if (raf2 !== undefined && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf2);
                if (settleTimer) clearTimeout(settleTimer);
                for (const timer of timers) clearTimeout(timer);
                timers.length = 0;
                writeListener?.dispose();
                writeListener = undefined;
                viewport?.removeEventListener('wheel', onUserScroll);
                viewport?.removeEventListener('pointerdown', onUserScroll);
                viewport?.removeEventListener('touchstart', onUserScroll);
                xterm.element?.removeEventListener?.('keydown', onKeyScroll);
            };
            viewport?.addEventListener('wheel', onUserScroll, { passive: true });
            viewport?.addEventListener('pointerdown', onUserScroll, { passive: true });
            viewport?.addEventListener('touchstart', onUserScroll, { passive: true });
            xterm.element?.addEventListener?.('keydown', onKeyScroll, { passive: true });
            this.restoreScrollCleanup = cancel;

            const safeSnap = () => {
                if (cancelled || userInteracted) return;
                snap();
            };

            safeSnap();
            if (typeof requestAnimationFrame === 'function') {
                raf1 = requestAnimationFrame(() => {
                    if (cancelled) return;
                    safeSnap();
                    raf2 = requestAnimationFrame(() => {
                        if (!cancelled) safeSnap();
                    });
                });
            }
            timers.push(setTimeout(() => { if (!cancelled) safeSnap(); }, 45));
            const watchInitialOutput = afterFrontendReady || this.pendingInitialScroll.has(task.id);
            if (watchInitialOutput && typeof xterm.onWriteParsed === 'function') {
                writeListener = xterm.onWriteParsed(() => {
                    if (cancelled || userInteracted) return;
                    safeSnap();
                    if (settleTimer) clearTimeout(settleTimer);
                    settleTimer = setTimeout(() => {
                        if (!cancelled) safeSnap();
                        this.pendingInitialScroll.delete(task.id);
                        cancel();
                    }, 260);
                });
                timers.push(setTimeout(() => {
                    if (!cancelled) safeSnap();
                    this.pendingInitialScroll.delete(task.id);
                    cancel();
                }, 2500));
            } else {
                timers.push(setTimeout(() => { if (!cancelled) safeSnap(); cancel(); }, 150));
            }
        });
    }

    private selectTask(task: Task | null): void {
        const previous = this.selected;
        if (previous !== task) {
            if (previous) {
                this.capturePaneScroll(previous);
                this.blurredAt.set(previous.id, Date.now());
            }
            if (task) this.blurredAt.delete(task.id);
            this.selected = task;
            this.treeVersion++;
            if (task) this.restorePaneScroll(task);
            else {
                this.restoreScrollCleanup?.();
                this.restoreScrollCleanup = undefined;
            }
        }
        if (task) {
            if (task.unread) {
                task.unread = false;
                this.treeVersion++;
            }
            this.folded.delete(task.projectId);
            this.unfolded.add(task.projectId);
            if (task.status === 'running' || (task.status !== 'starting' && !task.detail && Boolean(task.codex?.sessionId || task.cliSession))) {
                void this.updateDetails(task, !task.detail);
            }
            void this.maybeAutoRefreshAgyQuota(task);
            void this.maybeAutoRefreshCodexQuota(task);
            const activeProject = this.projectFor(task);
            if (activeProject && previous?.projectId !== activeProject.id) {
                this.scheduleUsagePreload(activeProject);
            }
        }
    }

    private watchFocus(): void {
        this.focusSubscription?.unsubscribe();
        const tab = this.app.activeTab;
        this.focusSubscription = tab?.focusChanged$?.subscribe(pane => this.zone.run(() => this.onPaneFocused(pane)));
        const activePane = tab?.getFocusedTab?.() ?? tab?.getAllTabs?.()[0] ?? tab;
        this.zone.run(() => this.onPaneFocused(activePane));
    }

    private onPaneFocused(pane: Tab | null): void {
        const binding = [...this.bindings.entries()].find(([, entry]) => entry.pane === pane);
        const matched = this.tasks.find(task => task.id === binding?.[0]) ?? null;
        if (!matched && this.startingTask && pane?.profile?.id === profilePrefix + this.startingTask.id) {
            this.selectTask(this.startingTask);
            return;
        }
        this.selectTask(matched);
    }

    private hasEffectiveLedgerError(
        task: Task,
        screen?: TerminalScreen,
        ledgerHasError = task.detail?.hasError,
        ledgerUpdatedAt = task.detail?.updatedAt,
        activity = task.activity,
    ): boolean {
        return resolveLedgerHasError(
            ledgerHasError,
            ledgerUpdatedAt,
            this.turnErrorGuards.get(task.id),
            activity,
            hasScreenAbort(screen),
        );
    }

    private resolveTaskActivity(task: Task, pane: Tab, activity?: CodexActivity): CodexActivity | undefined {
        if (this.updatingTasks.has(task.id)) return 'working';
        const screen = pane.frontend?.xterm;
        if (hasScreenAuthPrompt(screen)) return 'confirm';
        if (activity !== 'working') return activity;
        if (task.codex && codexScreenIsIdle(screen)) return 'ready';
        if (!this.turnArmed.has(task.id) && !hasScreenInterrupt(screen) && !hasActiveFooterTasks(screen)) return 'ready';
        return 'working';
    }

    private reviveTimeoutFailedTask(task: Task): void {
        if (task.status === 'starting' || (task.status === 'failed' && task.error === sessionOpenTimeoutMessage)) {
            task.dormant = undefined;
            task.error = undefined;
            this.setTaskStatus(task, 'running');
        }
    }

    private broadcastAgyQuota(sourceTask: Task, freshQuota: Quota, authoritative = false): void {
        if (freshQuota.source !== 'agy') return;
        const now = Date.now();
        if (!authoritative && hasStaleAgyWindow(freshQuota, now)) return;
        const key = this.authRuntimeKey(sourceTask);
        if (!key) return;
        const prev = this.sharedAgyQuota.get(key);
        const next = preferAgyQuota(prev, freshQuota, now, { preferCandidateOnTie: authoritative });
        if (!next) return;
        this.sharedAgyQuota.set(key, next);
        if (!hasStaleAgyWindow(next, now)) {
            this.agyAutoRefreshState.delete(key);
        }
        for (const other of this.tasks) {
            if (other.id === sourceTask.id || (other.status !== 'running' && !other.dormant)) continue;
            if (cliBrand(other.executable)?.executable !== 'agy') continue;
            if (this.authRuntimeKey(other) !== key) continue;
            const preferred = preferAgyQuota(other.detail?.quota, next, now, { preferCandidateOnTie: authoritative });
            if (!preferred || preferred === other.detail?.quota) continue;
            other.detail = {
                ...other.detail,
                quota: agyQuotaForModel(preferred, other.detail?.model),
            };
        }
    }

    private attachAgyMeter(
        task: Task,
        pane: Tab,
        project: Project,
        dataDirectory: string | undefined,
        subscribe: (receive: (status: AgyStatus, fresh?: boolean) => void) => () => void,
        events: Subscription,
        dispose?: () => void,
    ): void {
        const received = subscribe(({ detail, activity, toolUse, sessionId, transcript }, fresh = true) => this.zone.run(() => {
            if (fresh) {
                this.agyMeterLastPushAt.set(task.id, Date.now());
                this.reviveTimeoutFailedTask(task);
            }
            const screen = pane.frontend?.xterm;
            const onAuthPrompt = !this.updatingTasks.has(task.id) && hasScreenAuthPrompt(screen);
            const reauth = !transcript && cliBrand(task.executable)?.executable === 'agy'
                ? this.activeAgyReauth(task.id)
                : undefined;
            if (reauth) {
                if (onAuthPrompt) {
                    reauth.sawAuthPrompt = true;
                    return;
                }
                if (fresh && sessionId) {
                    if (sessionId !== reauth.sessionId) {
                        if (detail.quota || reauth.sawAuthPrompt || (screen && terminalEditorActivity(screen) !== undefined)) {
                            this.completeAgyReauthReload(task, pane, events);
                        }
                        return;
                    }
                    if (reauth.sawAuthPrompt && (detail.quota || (screen && terminalEditorActivity(screen) === 'ready'))) {
                        this.clearAgyReauth(task.id);
                    }
                }
            }
            const safeActivity = this.resolveTaskActivity(task, pane, activity);
            if (safeActivity) this.agyMeterActivities.set(task.id, safeActivity);
            const sameSession = !sessionId || sessionId === task.cliSession?.id;
            const existingTokens = sameSession ? task.detail?.tokens : undefined;
            const nextTokens = existingTokens !== undefined && detail.tokens !== undefined
                ? Math.max(existingTokens, detail.tokens)
                : (existingTokens ?? (task.cliSession ? undefined : detail.tokens));
            const hasError = safeActivity === 'working'
                ? false
                : this.hasEffectiveLedgerError(task, screen, task.detail?.hasError, task.detail?.updatedAt, safeActivity);
            const now = Date.now();
            const sharedKey = !transcript && cliBrand(task.executable)?.executable === 'agy' ? this.authRuntimeKey(task) : undefined;
            const shared = sharedKey ? this.sharedAgyQuota.get(sharedKey) : undefined;
            const quotaSig = agyQuotaSignature(detail.quota);
            const prevSig = this.agyMeterQuotaSig.get(task.id);
            const quotaPayloadChanged = Boolean(quotaSig && quotaSig !== prevSig);
            if (quotaSig) this.agyMeterQuotaSig.set(task.id, quotaSig);
            const baseline = preferAgyQuota(task.detail?.quota, shared, now);
            const mergedQuota = detail.quota
                ? (fresh && quotaPayloadChanged
                    ? preferAgyQuota(baseline, detail.quota, now, { preferCandidateOnTie: true })
                    : preferAgyQuota(detail.quota, baseline, now, { preferCandidateOnTie: true }))
                : baseline;
            const bestQuota = mergedQuota
                ? agyQuotaForModel(mergedQuota, detail.model ?? task.detail?.model)
                : undefined;
            if (!sameSession) {
                task.promptCount = undefined;
                this.liveThroughput.reset(task.id);
            }
            const nextLiveUsage = detail.liveUsage ?? task.detail?.liveUsage;
            const trackedThroughput = fresh
                ? this.liveThroughput.record(task.id, {
                    outputTokens: nextLiveUsage?.outputTokens,
                    apiDurationMs: nextLiveUsage?.apiDurationMs,
                    at: now,
                    active: safeActivity === 'working',
                    inTool: Boolean(toolUse),
                    fallback: detail.throughput ?? (sameSession ? task.detail?.throughput : undefined),
                })
                : (detail.throughput ?? (sameSession ? task.detail?.throughput : undefined));
            task.detail = {
                ...detail,
                quota: bestQuota,
                liveUsage: nextLiveUsage,
                throughput: trackedThroughput,
                tokens: nextTokens,
                promptCount: sameSession ? (detail.promptCount ?? task.detail?.promptCount) : detail.promptCount,
                hasError,
            };
            if (fresh && detail.quota && !transcript) {
                if (quotaPayloadChanged && !hasStaleAgyWindow(detail.quota, now)) {
                    this.broadcastAgyQuota(task, detail.quota);
                } else if (sharedKey && shared && detail.quota.account) {
                    const enriched = preferAgyQuota(shared, detail.quota, now);
                    if (enriched && enriched !== shared) this.sharedAgyQuota.set(sharedKey, enriched);
                }
                if (this.selected === task && hasStaleActiveAgyWindow(bestQuota, now)) {
                    void this.maybeAutoRefreshAgyQuota(task);
                }
            }
            const screenConfirm = Boolean(screen && terminalEditorActivity(screen) === 'confirm');
            const isConfirm = safeActivity === 'confirm' || screenConfirm;
            const tasksRunning = !isConfirm && hasActiveFooterTasks(screen);
            const screenErr = safeActivity === 'ready' && screen && terminalEditorActivity(screen) === 'error';
            const rawResolved = isConfirm ? 'confirm' : tasksRunning ? 'working' : safeActivity === 'ready' && !hasScreenAbort(screen) && (hasError || screenErr) ? 'error' : safeActivity;
            const resolved = this.resolveTaskActivity(task, pane, rawResolved);
            if (fresh && (detail.quota || sessionId) && this.authWaitingTasks.has(task.id)) {
                this.authWaitingTasks.delete(task.id);
                this.recoverSiblingAuthWaitingTasks(task);
            }
            this.setActivity(task, resolved);
            if (sessionId && transcript && this.claudeTranscripts.get(task.id) !== transcript) {
                this.claudeTranscripts.set(task.id, transcript);
                if (task.cliSession?.id !== sessionId) {
                    task.cliSession = undefined;
                    void this.bindClaudeTranscript(task, project, sessionId, transcript, dataDirectory);
                }
            } else if (fresh && sessionId && !transcript && cliBrand(task.executable)?.executable === 'agy') {
                const prev = this.agyLiveSessionIds.get(task.id);
                if (prev !== sessionId) {
                    this.agyLiveSessionIds.set(task.id, sessionId);
                    if (!task.cliSession || task.cliSession.id !== sessionId) {
                        void this.updateDetails(task, true);
                    }
                }
            }
        }));
        events.add(received);
        if (dispose) events.add(dispose);
    }

    private async restoreAgyMeter(task: Task, pane: Tab, events: Subscription): Promise<void> {
        const project = this.projectFor(task);
        if (!project) return;
        const restoredAt = Date.now();
        const recovered = await recoverAgyMeter(pane.profile?.options, project).catch(() => undefined);
        const binding = this.bindings.get(task.id);
        if (!recovered || binding?.pane !== pane || events.closed) return;
        const dataDirectory = task.cliSession?.dataDirectory ?? task.dataDirectory;
        this.agyMeterFiles.set(task.id, recovered.resultFile);
        this.attachAgyMeter(task, pane, project, dataDirectory, receive => watchAgyMeterFile(recovered.resultFile, receive, restoredAt), events);
    }

    private readonly observed = new WeakSet<Tab>();
    private readonly observedSplits = new WeakSet<Tab>();

    private reconstructRestoredTask(taskId: string, pane: Tab): Task | undefined {
        const profile = pane.profile;
        const options = profile?.options;
        const args = Array.isArray(options?.args) ? options.args : [];
        const distIdx = args.indexOf('--distribution');
        const cdIdx = args.indexOf('--cd');
        const distro = distIdx >= 0 && typeof args[distIdx + 1] === 'string' ? args[distIdx + 1] : undefined;
        const rawDir = cdIdx >= 0 && typeof args[cdIdx + 1] === 'string'
            ? args[cdIdx + 1]
            : (typeof options?.cwd === 'string' ? options.cwd : undefined);
        const profileName = typeof profile?.name === 'string' ? profile.name : '';
        const project = (rawDir
            ? this.projects.filter(item => item.distro?.toLowerCase() === distro?.toLowerCase()
                && withinProject(rawDir, item.directory, item.distro))
                .sort((a, b) => b.directory.length - a.directory.length)[0]
            : undefined)
            ?? this.projects.find(item => item.distro?.toLowerCase() === distro?.toLowerCase()
                && profileName.endsWith(` · ${item.name}`))
            ?? (rawDir ? undefined : this.projects.find(item => profileName.endsWith(` · ${item.name}`)));
        if (!project) return;
        const iconHtml = typeof profile?.icon === 'string' && profile.icon ? profile.icon : (typeof pane.icon === 'string' ? pane.icon : '');
        let commandSample = Array.isArray(options?.args) ? options.args.join(' ') : '';
        const encIdx = Array.isArray(options?.args) ? options.args.findIndex(item => item.toLowerCase() === '-encodedcommand') : -1;
        if (encIdx >= 0 && typeof options?.args[encIdx + 1] === 'string') {
            try { commandSample += '\n' + Buffer.from(options.args[encIdx + 1], 'base64').toString('utf16le'); } catch {}
        }
        const matchedCli = supportedCli.find(item => item.icon === iconHtml || iconHtml.includes(item.icon))
            ?? supportedCli.find(item => new RegExp(`(?:^|[\\s'"\\\\/])${item.executable}(?:\\.(?:exe|cmd|bat|ps1|sh))?(?:[\\s'"]|$)`, 'i').test(commandSample));
        const executable = matchedCli?.executable ?? (project.distro ? 'bash' : 'pwsh.exe');
        const suffix = ` · ${project.name}`;
        const name = profileName.endsWith(suffix)
            ? profileName.slice(0, -suffix.length)
            : (profileName || matchedCli?.name || executable);
        const directory = rawDir && !equalPath(rawDir, project.directory, project.distro) ? rawDir : undefined;
        const restored = extractRestoredSessionInfo(executable, options);
        const now = Date.now();
        let codex: TaskRecord['codex'];
        let cliSession: CliSession | undefined;
        if (isCodex(executable)) {
            const matchedAccount = restored.codexHome
                ? this.codex.accounts.find(item => item.distro === project.distro && equalPath(item.directory, restored.codexHome!, project.distro))
                : undefined;
            codex = { accountId: matchedAccount?.id ?? defaultAccount, sessionId: restored.sessionId, title: name };
        } else if (restored.sessionId && restored.args.length
            && (executable === 'agy' || executable === 'pi' || executable === 'opencode' || executable === 'kimi'
                || executable === 'claude' || executable === 'grok' || executable === 'copilot')) {
            cliSession = {
                id: restored.sessionId,
                cwd: directory ?? project.directory,
                title: name,
                updatedAt: now,
                executable,
                args: [...restored.args],
                distro: project.distro,
                dataDirectory: restored.dataDirectory,
            };
        }
        const restoredKey = cliSession
            ? historyId(project.distro, cliSession.directoryId ?? defaultAccount, cliSession.id, cliSession.executable)
            : (codex?.sessionId ? historyId(project.distro, codex.accountId, codex.sessionId) : undefined);
        if (this.removedSessionRecords.some(record => record.deleted &&
            (record.taskId === taskId || (restoredKey && record.sessionKey === restoredKey)))) return;
        const savedCustomTitle = restoredKey ? this.sessionTitles.get(restoredKey) : undefined;
        return this.newTask({
            id: taskId,
            projectId: project.id,
            name: savedCustomTitle ?? name,
            customTitle: savedCustomTitle ? true : undefined,
            executable,
            args: restored.args,
            codex,
            cliSession,
            directory,
            dataDirectory: restored.dataDirectory,
            lastActiveAt: now,
        });
    }

    private connectRestoredTasks(): void {
        for (const rootTab of this.app.tabs) {
            if (rootTab.initialized$ && !this.observedSplits.has(rootTab)) {
                this.observedSplits.add(rootTab);
                this.subscriptions.add(rootTab.initialized$.subscribe(() => this.zone.run(() => this.connectRestoredTasks())));
            }
        }
        const allPanes = this.app.tabs.flatMap(tab => tab.getAllTabs?.() ?? [tab]);
        const livePanes = new Set(allPanes);
        let boundAny = false;
        for (const tab of allPanes) {
            if (this.observed.has(tab)) continue;
            const id = tab.profile?.id;
            if (id?.startsWith('tabby-oneai-shell:')) {
                const shellProject = this.projectRecords.find(item => item.id === id.slice('tabby-oneai-shell:'.length));
                if (shellProject?.distro) this.attachWslLinkHandler(tab, shellProject.distro);
                this.observed.add(tab);
                continue;
            }
            if (!id?.startsWith(profilePrefix)) continue;
            const rawId = id.slice(profilePrefix.length);
            let task = this.tasks.find(item => item.id === rawId) ?? this.reconstructRestoredTask(rawId, tab);
            if (!task) {
                this.observed.add(tab);
                continue;
            }
            const existing = this.bindings.get(task.id);
            if (existing) {
                if (!livePanes.has(existing.pane)) {
                    this.release(task);
                } else if (existing.pane !== tab) {
                    const cloned = this.newTask({
                        id: randomUUID(),
                        projectId: task.projectId,
                        name: task.name,
                        executable: task.executable,
                        args: [...task.args],
                        codex: task.codex ? { ...task.codex } : undefined,
                        directory: task.directory,
                        dataDirectory: task.dataDirectory,
                        lastActiveAt: Date.now(),
                    });
                    try { (tab.profile as { id?: string }).id = profilePrefix + cloned.id; } catch { /* Ignore readonly profile proxy. */ }
                    task = cloned;
                }
            }
            this.bind(task, tab, true);
            boundAny = true;
            if (this.hasPersistedSession(task)) {
                void this.syncLivePaneProfile(task);
            }
            if (!task.detail && (task.codex || task.cliSession || cliBrand(task.executable))) {
                void this.updateDetails(task, true, true);
            }
        }
        const focused = this.app.activeTab?.getFocusedTab?.() ?? this.app.activeTab?.getAllTabs?.()[0] ?? this.app.activeTab;
        if (boundAny && (!this.selected || (focused && this.observed.has(focused)))) {
            this.watchFocus();
        }
    }

    private bind(task: Task, pane: Tab, restored = false): void {
        if (this.bindings.get(task.id)?.pane === pane) return;
        this.release(task);
        this.observed.add(pane);
        if (restored && !task.startedAt) task.startedAt = task.lastActiveAt ?? Date.now();
        const events = new Subscription();
        this.bindings.set(task.id, { pane, events });
        const boundProject = this.projectFor(task);
        if (boundProject?.distro) {
            this.attachWslLinkHandler(pane, boundProject.distro, events);
        }
        const origCanClose = pane.canClose?.bind(pane);
        pane.canClose = async () => {
            this.reconcileStaleActivity(task);
            if (isTaskActiveExecution(task)) return this.confirmClosingTasks(pane, [pane], [task]);
            return origCanClose ? origCanClose() : true;
        };
        events.add(() => { pane.canClose = origCanClose; });
        if (restored && isTrackedAiTask(task) && this.hasPersistedSession(task) && !pane.frontendIsReady && pane.savedState) {
            try { pane.savedState = null; } catch { /* Ignore readonly savedState. */ }
        }
        const origGetRecoveryToken = pane.getRecoveryToken?.bind(pane);
        if (origGetRecoveryToken) {
            pane.getRecoveryToken = async (options) => {
                const token = await origGetRecoveryToken(options);
                if (token && isTrackedAiTask(task) && this.hasPersistedSession(task)) {
                    token.savedState = null;
                }
                return token;
            };
            events.add(() => { pane.getRecoveryToken = origGetRecoveryToken; });
        }
        const trackedAi = isTrackedAiTask(task);
        const defaultSessionEndBehavior: 'keep' | 'close' = trackedAi ? 'keep' : 'close';
        if (pane.profile && pane.profile.behaviorOnSessionEnd !== defaultSessionEndBehavior) {
            try { pane.profile.behaviorOnSessionEnd = defaultSessionEndBehavior; } catch { /* Ignore readonly profile proxy. */ }
        }
        pane.icon = cliTabIcon(task.executable, false);
        if (restored) this.pendingInitialScroll.add(task.id);
        const deferOpenUntilFrontendReady = Boolean(restored && !pane.session?.open && !pane.frontendIsReady && pane.frontendReady$);
        task.dormant = deferOpenUntilFrontendReady ? true : undefined;
        this.setTaskStatus(task, pane.session?.open ? 'running' : 'starting');
        let sessionEvents: Subscription | undefined;
        let hasRealUserInput = false;
        let userExitRequestedAt = 0;
        let recentOutput = '';
        let keptOnExitError = false;
        const enterSelfUpdate = () => {
            let state = this.updatingTasks.get(task.id);
            if (!state) {
                state = { startedAt: Date.now(), output: '' };
                this.updatingTasks.set(task.id, state);
            }
            if (pane.profile && pane.profile.behaviorOnSessionEnd !== 'keep') {
                try { pane.profile.behaviorOnSessionEnd = 'keep'; } catch { /* Ignore readonly profile proxy. */ }
            }
            this.turnArmed.add(task.id);
            if (task.activity !== 'working') {
                this.zone.run(() => this.setActivity(task, 'working'));
            }
        };
        const shouldDiscardEmpty = () =>
            !task.error && !this.updatingTasks.has(task.id) && trackedAi && !this.hasPersistedSession(task);
        const stopped = () => {
            if (this.restartingTasks.has(task.id) || this.updatingTasks.get(task.id)?.restarting) return;
            if (shouldDiscardEmpty()) {
                this.zone.run(() => this.discardEmptyTask(task));
                return;
            }
            this.zone.run(() => this.setTaskStatus(task, task.error ? 'failed' : 'stopped'));
        };
        const onSessionClosed = () => {
            if (this.restartingTasks.has(task.id)) return;
            const updateState = this.updatingTasks.get(task.id);
            if (updateState) {
                if (updateState.restarting) return;
                if (hasCliSelfUpdateFailure(updateState.output)) {
                    this.updatingTasks.delete(task.id);
                    this.zone.run(() => {
                        task.error = this.i18n.text('CLI 更新失败，请查看终端输出。', 'CLI update failed. Check terminal output.');
                        this.setTaskStatus(task, 'failed');
                    });
                    return;
                }
                updateState.restarting = true;
                this.zone.run(() => {
                    task.error = undefined;
                    task.activity = undefined;
                    this.setTaskStatus(task, 'starting');
                });
                const restartTimer = setTimeout(() => {
                    if (events.closed || this.bindings.get(task.id)?.pane !== pane) return;
                    this.updatingTasks.delete(task.id);
                    this.turnArmed.delete(task.id);
        this.turnErrorGuards.delete(task.id);
        this.lastVisibleOutputAt.delete(task.id);
        this.oscProgramState.delete(task.id);
                    if (pane.profile && pane.profile.behaviorOnSessionEnd !== defaultSessionEndBehavior) {
                        try { pane.profile.behaviorOnSessionEnd = defaultSessionEndBehavior; } catch { /* Ignore readonly profile proxy. */ }
                    }
                    void this.restartUpdatedSessionInPlace(task, pane, events);
                }, 80);
                events.add(() => clearTimeout(restartTimer));
                return;
            }
            if (trackedAi) {
                const recentUserExit = userExitRequestedAt > 0 && Date.now() - userExitRequestedAt < 15_000;
                const exitError = recentUserExit ? undefined : (task.error || extractTerminalExitError(recentOutput, pane.frontend?.xterm));
                if (exitError || (!recentUserExit && !hasRealUserInput)) {
                    keptOnExitError = true;
                    this.zone.run(() => {
                        task.error = exitError ?? this.i18n.text('会话启动异常退出，请查看终端输出。', 'Session exited unexpectedly during startup. Check terminal output.');
                        this.setTaskStatus(task, 'failed');
                    });
                    return;
                }
            }
            stopped();
            if (pane.profile?.behaviorOnSessionEnd !== 'close') {
                try { pane.destroy?.(); } catch { /* Ignore already-destroyed tab panes. */ }
            }
        };
        const watchSession = () => {
            sessionEvents?.unsubscribe();
            sessionEvents = new Subscription();
            if (pane.session?.open) {
                hasRealUserInput = false;
                userExitRequestedAt = 0;
                recentOutput = '';
                keptOnExitError = false;
                this.zone.run(() => this.reviveTimeoutFailedTask(task));
            }
            sessionEvents.add(pane.session?.closed$.subscribe(onSessionClosed));
            sessionEvents.add(pane.session?.destroyed$.subscribe(stopped));
        };
        watchSession();
        events.add(pane.sessionChanged$?.subscribe(watchSession));
        events.add(() => sessionEvents?.unsubscribe());
        const cliExec = !task.codex ? (cliBrand(task.executable)?.executable ?? task.cliSession?.executable) : undefined;
        let inputLine = '';
        const watchInput = () => events.add(pane.frontend?.input$?.subscribe(data => {
            if (pane.session?.open && (task.status === 'starting' || (task.status === 'failed' && task.error === sessionOpenTimeoutMessage))) {
                this.zone.run(() => this.reviveTimeoutFailedTask(task));
            }
            const text = typeof data === 'string' ? data : Buffer.isBuffer(data) ? data.toString('utf8') : String(data ?? '');
            if (!isTerminalProtocolReply(text)) {
                hasRealUserInput = true;
                if (isUserExitKeystroke(text)) userExitRequestedAt = Date.now();
            }
            if (/[\r\n]|\x1bOM|\x1b\[13;[0-9;]*u/.test(text)) {
                const submitted = text.startsWith('\x1b') ? inputLine : inputLine + text.split(/[\r\n]/, 1)[0];
                if (isCliExitCommand(submitted)) userExitRequestedAt = Date.now();
                const reauthCmd = isCliReauthCommand(submitted) || screenHasSelectedReauthCommand(pane.frontend?.xterm);
                if (!reauthCmd) this.turnArmed.add(task.id);
                if (screenHasSelectedUpdateNow(pane.frontend?.xterm) || isCliSelfUpdateCommand(submitted)) {
                    enterSelfUpdate();
                } else if (reauthCmd) {
                    this.authWaitingTasks.add(task.id);
                    if (cliExec === 'agy') {
                        this.agyMeterActivities.delete(task.id);
                        this.beginAgyReauth(task, false);
                    }
                    if (task.activity !== 'confirm') this.zone.run(() => this.setActivity(task, 'confirm'));
                } else if (cliExec === 'agy' && isCliSessionSwitchCommand(submitted)) {
                    this.clearAgyReauth(task.id);
                }
                inputLine = '';
                return;
            }
            if (text === '\x7f' || text === '\b') {
                inputLine = inputLine.slice(0, -1);
            } else if (text === '\x03' || text === '\x15' || text.startsWith('\x1b')) {
                inputLine = '';
                const isInterruptKey = text === '\x03'
                    || text === '\x1b'
                    || /^\x1b\[(?:99;5|27(?:;1)?)(?::\d+)*u$/.test(text);
                if (isInterruptKey && task.activity === 'working' && !this.updatingTasks.has(task.id)) {
                    const checkInterruptSettled = () => {
                        if (events.closed || this.bindings.get(task.id)?.pane !== pane || this.updatingTasks.has(task.id)) return;
                        if (task.activity !== 'working') return;
                        const screen = pane.frontend?.xterm;
                        if (!hasScreenInterrupt(screen) && !hasActiveFooterTasks(screen)) {
                            if (this.agyMeterActivities.get(task.id) === 'working') {
                                this.agyMeterActivities.set(task.id, 'ready');
                            }
                            this.zone.run(() => this.setActivity(task, 'ready'));
                        }
                    };
                    const fastTimer = setTimeout(checkInterruptSettled, 180);
                    const settleTimer = setTimeout(checkInterruptSettled, 650);
                    events.add(() => {
                        clearTimeout(fastTimer);
                        clearTimeout(settleTimer);
                    });
                }
            } else if (/^[\x20-\x7e]+$/.test(text)) {
                inputLine = (inputLine + text).slice(-64);
            }
        }));
        if (pane.frontend?.input$) watchInput();
        else events.add(pane.frontendReady$?.subscribe(watchInput));
        let hasOscStatus = false;
        let screenConfirmOverride = false;
        if (restored && (cliExec === 'agy' || cliExec === 'claude')) {
            void this.restoreAgyMeter(task, pane, events);
        }
        if (task.codex) {
            const watchTitle = () => events.add(pane.frontend?.title$.subscribe(title => {
                const { id, activity } = codexTerminalTitle(title);
                this.zone.run(() => {
                    const screen = pane.frontend?.xterm;
                    const safeActivity = this.resolveTaskActivity(task, pane, activity);
                    const nextActivity = safeActivity !== 'confirm' && (codexScreenIsConfirm(screen) || hasScreenAuthPrompt(screen))
                        ? 'confirm'
                        : safeActivity === 'ready' && !hasScreenAbort(screen)
                            && (task.error || this.hasEffectiveLedgerError(task, screen, task.detail?.hasError, task.detail?.updatedAt, 'ready') || codexScreenHasError(screen))
                            ? 'error' : safeActivity;
                    this.setActivity(task, nextActivity);
                    if (!id || id === this.titleIds.get(task.id)) return;
                    this.titleIds.set(task.id, id);
                    if (task.codex?.sessionId && !task.codex.sessionId.toLowerCase().startsWith(id)) {
                        task.codex.sessionId = undefined;
                        task.detail = undefined;
                        this.saveTask(task);
                    }
                    void this.updateDetails(task, true);
                });
            }));
            const watchCodexScreen = () => {
                const terminal = pane.frontend?.xterm;
                if (!terminal?.onWriteParsed) return;
                let throttleTimer: ReturnType<typeof setTimeout> | undefined;
                let lastRun = 0;
                const runCheck = () => {
                    throttleTimer = undefined;
                    lastRun = Date.now();
                    if (this.updatingTasks.has(task.id) || this.restartingTasks.has(task.id)) return;
                    const screen = snapshotScreen(terminal);
                    if (hasScreenAuthPrompt(screen)) {
                        this.authWaitingTasks.add(task.id);
                        if (task.activity !== 'confirm') this.zone.run(() => this.setActivity(task, 'confirm'));
                        return;
                    }
                    if (codexScreenIsConfirm(screen)) {
                        this.turnArmed.add(task.id);
                        if (task.activity !== 'confirm') this.zone.run(() => this.setActivity(task, 'confirm'));
                        return;
                    }
                    if ((task.activity === 'working' || task.activity === 'confirm') && codexScreenIsIdle(screen)) {
                        const next = !hasScreenAbort(screen) && (task.error || this.hasEffectiveLedgerError(task, screen, task.detail?.hasError, task.detail?.updatedAt, 'ready') || codexScreenHasError(screen)) ? 'error' : 'ready';
                        this.zone.run(() => this.setActivity(task, next));
                    } else if (task.activity !== 'working' && hasScreenInterrupt(screen)) {
                        this.turnArmed.add(task.id);
                        this.zone.run(() => this.setActivity(task, 'working'));
                    } else if (this.authWaitingTasks.has(task.id) && codexScreenIsIdle(screen)) {
                        this.zone.run(() => this.setActivity(task, 'ready'));
                    }
                };
                this.zone.runOutsideAngular(() => {
                    const listener = terminal.onWriteParsed(() => {
                        const windowMs = this.selected === task ? 280 : 500;
                        const elapsed = Date.now() - lastRun;
                        if (elapsed >= windowMs) {
                            if (throttleTimer) { clearTimeout(throttleTimer); throttleTimer = undefined; }
                            runCheck();
                        } else if (!throttleTimer) {
                            throttleTimer = setTimeout(runCheck, windowMs - elapsed);
                        }
                    });
                    events.add(() => {
                        if (throttleTimer) clearTimeout(throttleTimer);
                        listener.dispose();
                    });
                    runCheck();
                });
            };
            if (pane.frontend?.title$) watchTitle();
            else events.add(pane.frontendReady$?.subscribe(watchTitle));
            if (pane.frontend?.xterm) watchCodexScreen();
            else events.add(pane.frontendReady$?.subscribe(watchCodexScreen));
        } else {
            const executable = cliExec;
            if (executable === 'grok') {
                const watchGrokTitle = () => events.add(pane.frontend?.title$.subscribe(title => {
                    const titleActivity = this.resolveTaskActivity(task, pane, grokTerminalTitle(title));
                    if (titleActivity && titleActivity !== task.activity) {
                        this.zone.run(() => this.setActivity(task, titleActivity));
                    }
                }));
                if (pane.frontend?.title$) watchGrokTitle();
                else events.add(pane.frontendReady$?.subscribe(watchGrokTitle));
            }
            const readActivity = executable === 'opencode' ? openCodeActivity
                : executable === 'grok' ? grokActivity
                : executable === 'copilot' ? copilotActivity
                : executable === 'pi' || executable === 'agy' || executable === 'claude' || executable === 'kimi' ? terminalEditorActivity : undefined;
            if (readActivity) {
                const watchEditor = () => {
                    const terminal = pane.frontend?.xterm;
                    if (!terminal?.onWriteParsed) return;
                    let throttleTimer: ReturnType<typeof setTimeout> | undefined;
                    let settleTimer: ReturnType<typeof setTimeout> | undefined;
                    let lastRun = 0;
                    const scheduleSettle = (delayMs: number) => {
                        if (settleTimer) clearTimeout(settleTimer);
                        settleTimer = setTimeout(() => {
                            settleTimer = undefined;
                            runUpdate();
                        }, Math.max(250, delayMs));
                    };
                    const runUpdate = () => {
                        throttleTimer = undefined;
                        lastRun = Date.now();
                        if (this.restartingTasks.has(task.id)) return;
                        const screen = snapshotScreen(terminal);
                        const onAuthPrompt = !this.updatingTasks.has(task.id) && hasScreenAuthPrompt(screen);
                        if (onAuthPrompt) {
                            this.authWaitingTasks.add(task.id);
                            if (executable === 'agy') {
                                this.agyMeterActivities.delete(task.id);
                                this.beginAgyReauth(task, true);
                            }
                            if (task.activity !== 'confirm') this.zone.run(() => this.setActivity(task, 'confirm'));
                            return;
                        }
                        if (hasScreenInterrupt(screen) || hasActiveFooterTasks(screen)) this.turnArmed.add(task.id);
                        if (executable === 'agy' && task.detail?.quota && !this.activeAgyReauth(task.id)) {
                            const meterActivity = this.agyMeterActivities.get(task.id);
                            const lastPush = this.agyMeterLastPushAt.get(task.id) ?? 0;
                            const elapsed = Date.now() - lastPush;
                            if (meterActivity === 'working' && task.activity === 'working' && elapsed < 6_000) {
                                if (hasScreenConfirmPrompt(screen)) {
                                    this.zone.run(() => this.setActivity(task, 'confirm'));
                                } else {
                                    scheduleSettle(6_200 - elapsed);
                                }
                                return;
                            }
                        }
                        const activity = this.resolveTaskActivity(task, pane, readActivity(screen));
                        if (executable === 'agy') {
                            const reauth = this.activeAgyReauth(task.id);
                            if (reauth && reauth.sawAuthPrompt && activity === 'ready' && !onAuthPrompt) {
                                this.scheduleAgyReauthSettle(task, pane, events);
                            }
                            if (task.detail?.quota) {
                                const meterActivity = this.agyMeterActivities.get(task.id);
                                const lastPush = this.agyMeterLastPushAt.get(task.id) ?? 0;
                                const meterFresh = Date.now() - lastPush < 6_000;
                                const staleMeterWorking = meterActivity === 'working' && !meterFresh && (activity === 'ready' || activity === 'error');
                                const staleMeterConfirm = meterActivity === 'confirm' && !hasScreenConfirmPrompt(screen) && !onAuthPrompt
                                    && (hasScreenInterrupt(screen) || (!meterFresh && (activity === 'ready' || activity === 'error')));
                                const effectiveMeter = (staleMeterWorking || staleMeterConfirm) ? undefined : meterActivity;
                                if ((staleMeterWorking || staleMeterConfirm) && activity) {
                                    this.agyMeterActivities.set(task.id, activity);
                                }
                                const isConfirm = effectiveMeter === 'confirm' || activity === 'confirm';
                                const tasksRunning = !isConfirm && (hasActiveFooterTasks(screen) || activity === 'working');
                                const resolved = this.resolveTaskActivity(task, pane, isConfirm ? 'confirm' : tasksRunning ? 'working' : activity === 'error' ? 'error' : (effectiveMeter ?? activity));
                                if (resolved && resolved !== task.activity) this.zone.run(() => this.setActivity(task, resolved));
                                return;
                            }
                        }
                        if (hasOscStatus) {
                            if (activity === 'confirm') {
                                screenConfirmOverride = true;
                            } else if (screenConfirmOverride && activity) {
                                screenConfirmOverride = false;
                            } else if (activity !== 'error') {
                                return;
                            }
                        }
                        if (activity && activity !== task.activity) this.zone.run(() => this.setActivity(task, activity));
                        if (executable === 'pi') {
                            const live = piFooterDetails(screen);
                            if (live) {
                                this.piLiveDetail.set(task.id, live);
                                if (task.detail?.model !== live.model || task.detail?.effort !== live.effort
                                    || task.detail?.context?.percent !== live.context?.percent
                                    || task.detail?.context?.window !== live.context?.window) {
                                    this.zone.run(() => {
                                        task.detail = {
                                            ...task.detail,
                                            model: live.model ?? task.detail?.model,
                                            effort: live.model ? live.effort : (live.effort ?? task.detail?.effort),
                                            context: live.context ?? task.detail?.context,
                                            tokens: task.detail?.tokens ?? live.tokens,
                                        };
                                    });
                                }
                            }
                        }
                    };
                    this.zone.runOutsideAngular(() => {
                        const update = () => {
                            const windowMs = this.selected === task ? 280 : 500;
                            const elapsed = Date.now() - lastRun;
                            if (elapsed >= windowMs) {
                                if (throttleTimer) { clearTimeout(throttleTimer); throttleTimer = undefined; }
                                runUpdate();
                            } else if (!throttleTimer) {
                                throttleTimer = setTimeout(runUpdate, windowMs - elapsed);
                            }
                        };
                        const listener = terminal.onWriteParsed(update);
                        events.add(() => {
                            if (throttleTimer) clearTimeout(throttleTimer);
                            if (settleTimer) clearTimeout(settleTimer);
                            listener.dispose();
                        });
                        runUpdate();
                    });
                };
                if (pane.frontend?.xterm) watchEditor();
                else events.add(pane.frontendReady$?.subscribe(watchEditor));
            }
        }
        events.add(pane.destroyed$.subscribe(() => {
            const wasSelected = this.selected === task;
            const discard = shouldDiscardEmpty() || (keptOnExitError && !this.hasPersistedSession(task));
            this.release(task);
            if (discard) this.zone.run(() => this.discardEmptyTask(task));
            else stopped();
            if (wasSelected) this.watchFocus();
        }));
        let startupOutput = '';
        let oscRemainder = '';
        let oscProgressRemainder = '';
        events.add(pane.output$?.subscribe(output => {
            if (trackedAi) {
                recentOutput = (recentOutput + output).slice(-4096);
                if (keptOnExitError && task.status === 'failed') {
                    const lateError = extractTerminalExitError(recentOutput, pane.frontend?.xterm);
                    if (lateError && lateError !== task.error) {
                        this.zone.run(() => { task.error = lateError; });
                    }
                }
            }
            const activeUpdate = this.updatingTasks.get(task.id);
            if (activeUpdate) {
                activeUpdate.output = (activeUpdate.output + stripTerminalEscapes(output)).slice(-4096);
                if (Date.now() - activeUpdate.startedAt > 1500
                    && /\b(?:already\s+up\s+to\s+date|no\s+updates?\s+available|is\s+up\s+to\s+date)\b/i.test(activeUpdate.output)) {
                    this.updatingTasks.delete(task.id);
                    if (pane.profile && pane.profile.behaviorOnSessionEnd !== defaultSessionEndBehavior) {
                        try { pane.profile.behaviorOnSessionEnd = defaultSessionEndBehavior; } catch { /* Ignore readonly profile proxy. */ }
                    }
                } else if (task.activity !== 'working') {
                    this.zone.run(() => this.setActivity(task, 'working'));
                }
            }
            if (output.includes('\x1b') || oscRemainder) {
                const combined = oscRemainder + output;
                let oscActivity = combined.includes('\x1b]7501;') ? parseProgramStatusOsc(combined) : undefined;
                if (oscActivity) {
                    hasOscStatus = true;
                    screenConfirmOverride = false;
                    this.oscProgramState.set(task.id, oscActivity);
                }
                if (oscActivity === 'ready' && !hasScreenAbort(pane.frontend?.xterm)
                    && (this.hasEffectiveLedgerError(task, pane.frontend?.xterm, task.detail?.hasError, task.detail?.updatedAt, 'ready') || (pane.frontend?.xterm && terminalEditorActivity(pane.frontend.xterm) === 'error'))) {
                    oscActivity = 'error';
                }
                oscActivity = this.resolveTaskActivity(task, pane, oscActivity);
                if (oscActivity && oscActivity !== task.activity) {
                    this.zone.run(() => this.setActivity(task, oscActivity));
                }
                oscRemainder = pendingOsc(combined, '\x1b]7501;', 256);
            }
            if (cliExec === 'grok' && (output.includes('\x1b') || oscProgressRemainder)) {
                const combined = oscProgressRemainder + output;
                let progressActivity = combined.includes('\x1b]9;4;') ? parseProgressOsc(combined) : undefined;
                if (progressActivity) {
                    hasOscStatus = true;
                    screenConfirmOverride = false;
                }
                if (progressActivity === 'ready' && !hasScreenAbort(pane.frontend?.xterm)
                    && (this.hasEffectiveLedgerError(task, pane.frontend?.xterm, task.detail?.hasError, task.detail?.updatedAt, 'ready') || (pane.frontend?.xterm && grokActivity(pane.frontend.xterm) === 'error'))) {
                    progressActivity = 'error';
                }
                progressActivity = this.resolveTaskActivity(task, pane, progressActivity);
                if (progressActivity && progressActivity !== task.activity) {
                    this.zone.run(() => this.setActivity(task, progressActivity));
                }
                oscProgressRemainder = pendingOsc(combined, '\x1b]9;4;', 64);
            }
            if (task.codex?.sessionId && !this.turnArmed.has(task.id) && !task.error) {
                startupOutput = (startupOutput + output).slice(-2048);
                const provider = startupOutput.match(/account\/gatewayOAuth\/read failed:[\s\S]*?model provider\s+["“]([\w.-]+)["”][\s\S]*?no longer configured/i)?.[1];
                if (provider) this.zone.run(() => {
                    task.error = `当前账号缺少模型提供方 ${provider}。请用原配置恢复，或在会话历史中只读查看。`;
                    this.setActivity(task, 'error');
                });
            }
            const now = Date.now();
            const opening = task.status === 'starting' || (task.status === 'failed' && task.error === sessionOpenTimeoutMessage);
            const markUnread = shouldMarkTaskUnread(task, this.selected, this.blurredAt.get(task.id), now);
            const lookupDetails = task.status === 'running' && !this.detailPending.has(task.id)
                && now - (this.detailTime.get(task.id) ?? 0) >= 4000 && this.isDefaultTaskName(task);
            const trackSettle = trackedAi && now - (this.lastVisibleOutputAt.get(task.id) ?? 0) >= 120;
            const visible = ((opening && !pane.session?.open) || markUnread || lookupDetails || trackSettle) && hasVisibleTerminalText(output);
            if (visible && trackSettle) {
                this.lastVisibleOutputAt.set(task.id, now);
            }
            if (opening && (pane.session?.open || visible)) {
                this.zone.run(() => this.reviveTimeoutFailedTask(task));
            }
            if (visible) {
                if (markUnread) {
                    this.zone.run(() => {
                        task.unread = true;
                        this.treeVersion++;
                    });
                }
                if (lookupDetails) void this.updateDetails(task);
            }
        }));
        this.waitForSessionOpen(task, pane, events, deferOpenUntilFrontendReady);
    }

    private waitForSessionOpen(task: Task, pane: Tab, events: Subscription, deferUntilFrontendReady = false): void {
        if (pane.session?.open) {
            this.zone.run(() => this.reviveTimeoutFailedTask(task));
            return;
        }
        if (deferUntilFrontendReady && !pane.frontendIsReady && pane.frontendReady$) {
            let started = false;
            const begin = () => {
                if (started || events.closed || this.bindings.get(task.id)?.pane !== pane) return;
                started = true;
                if (task.dormant) {
                    this.zone.run(() => {
                        task.dormant = undefined;
                        if (task.status === 'starting') this.setTaskStatus(task, pane.session?.open ? 'running' : 'starting');
                    });
                }
                if (this.selected === task && !this.restoreScrollCleanup) {
                    this.restorePaneScroll(task, true);
                }
                this.waitForSessionOpen(task, pane, events, false);
            };
            events.add(pane.frontendReady$.subscribe(begin));
            if (pane.frontendIsReady || pane.session?.open) begin();
            return;
        }
        this.zone.runOutsideAngular(() => {
            const deadline = Date.now() + 20000;
            const timer = setInterval(() => {
                const waitingRevive = task.status === 'starting' || (task.status === 'failed' && task.error === sessionOpenTimeoutMessage);
                if (!waitingRevive) return clearInterval(timer);
                if (pane.session?.open) {
                    this.zone.run(() => this.reviveTimeoutFailedTask(task));
                    clearInterval(timer);
                } else if (Date.now() >= deadline) {
                    clearInterval(timer);
                    if (task.status === 'starting') this.zone.run(() => {
                        this.setTaskStatus(task, 'failed');
                        task.error = sessionOpenTimeoutMessage;
                    });
                }
            }, 250);
            events.add(() => clearInterval(timer));
        });
    }

    private async syncLivePaneProfile(task: Task, parentProject = this.projectFor(task), codexScopeDir?: string): Promise<void> {
        const pane = this.bindings.get(task.id)?.pane;
        if (!pane?.profile || !parentProject) return;
        const project = task.directory ? { ...parentProject, directory: task.directory } : parentProject;
        const nextTitle = `${task.name} · ${project.name}`;
        let dirty = false;
        try {
            if (pane.profile.name !== nextTitle) {
                pane.profile.name = nextTitle;
                dirty = true;
            }
        } catch { /* Ignore readonly profile proxy. */ }
        if (!pane.profile.options) {
            if (dirty) try { pane.recoveryStateChangedHint?.next(); } catch {}
            return;
        }
        const cli = configurableCli(task.executable);
        const brandExec = cliBrand(task.executable)?.executable;
        const dataDirectory = task.cliSession?.dataDirectory ?? task.dataDirectory;
        const baseEnv = cli && dataDirectory ? { [directoryVariables[cli]]: dataDirectory,
            ...(cli === 'kimi' ? { KIMI_SHARE_DIR: dataDirectory } : {}) } : undefined;
        const env = brandExec === 'pi' ? { ...baseEnv, PI_PROGRAM_STATUS: '1' } : baseEnv;
        let command: Command | undefined;
        if (task.codex) {
            if (!task.codex.sessionId) {
                if (dirty) try { pane.recoveryStateChangedHint?.next(); } catch {}
                return;
            }
            const directory = codexScopeDir ?? (await this.codex.scope(project.distro, task.codex.accountId).catch(() => undefined))?.directory;
            if (!directory) {
                if (dirty) try { pane.recoveryStateChangedHint?.next(); } catch {}
                return;
            }
            command = {
                executable: task.executable,
                codexHome: directory,
                args: codexInteractiveArgs(task.codex.sessionId),
            };
        } else if (task.cliSession?.args?.length) {
            const resumeArgs = [...task.cliSession.args];
            const existingSettings = (brandExec === 'agy' || cli === 'claude')
                ? extractMeterSettingsArg(pane.profile.options)
                : undefined;
            const args = existingSettings && !resumeArgs.some(arg => /^--settings(?:=|$)/.test(arg))
                ? ['--settings', existingSettings, ...resumeArgs]
                : resumeArgs;
            command = env ? { executable: task.executable, args, env } : { executable: task.executable, args };
        }
        if (command) command = await prepareWslClipboard(project, command, brandExec);
        if (!command || this.bindings.get(task.id)?.pane !== pane) {
            if (dirty) try { pane.recoveryStateChangedHint?.next(); } catch {}
            return;
        }
        const nextOptions = commandFor(project, command);
        const targetOptions = pane.profile.options as Record<string, unknown>;
        try {
            // Tabby wraps pane.profile in ConfigProxy where `options` is a getter-only nested proxy;
            // mutating leaf keys (`command`, `args`, `cwd`, `env`) updates the real underlying config object.
            targetOptions.command = nextOptions.command;
            targetOptions.args = nextOptions.args;
            if (nextOptions.cwd !== undefined) targetOptions.cwd = nextOptions.cwd;
            if (nextOptions.env !== undefined) targetOptions.env = nextOptions.env;
            dirty = true;
        } catch {
            try {
                pane.profile.options = nextOptions;
                dirty = true;
            } catch { /* Keep existing profile options if readonly. */ }
        }
        if (dirty) {
            try { pane.recoveryStateChangedHint?.next(); } catch { /* Ignore if unavailable. */ }
        }
    }

    private beginAgyReauth(task: Task, sawAuthPrompt: boolean): void {
        if (cliBrand(task.executable)?.executable !== 'agy') return;
        const sessionId = task.cliSession?.id;
        if (!sessionId) return;
        const existing = this.agyReauthSessions.get(task.id);
        if (existing) {
            if (sawAuthPrompt) existing.sawAuthPrompt = true;
            existing.triggeredAt = Date.now();
            if (existing.settleTimer) {
                clearTimeout(existing.settleTimer);
                existing.settleTimer = undefined;
            }
            return;
        }
        this.agyReauthSessions.set(task.id, { sessionId, sawAuthPrompt, triggeredAt: Date.now() });
    }

    private activeAgyReauth(taskId: string) {
        const state = this.agyReauthSessions.get(taskId);
        if (!state) return undefined;
        if (!state.sawAuthPrompt && Date.now() - state.triggeredAt > 5 * 60 * 1000) {
            this.clearAgyReauth(taskId);
            return undefined;
        }
        return state;
    }

    private clearAgyReauth(taskId: string): void {
        const state = this.agyReauthSessions.get(taskId);
        if (state?.settleTimer) clearTimeout(state.settleTimer);
        this.agyReauthSessions.delete(taskId);
    }

    private scheduleAgyReauthSettle(task: Task, pane: Tab, events: Subscription): void {
        const state = this.activeAgyReauth(task.id);
        if (!state || !state.sawAuthPrompt || state.settleTimer || this.restartingTasks.has(task.id)) return;
        state.settleTimer = setTimeout(() => {
            state.settleTimer = undefined;
            if (events.closed || this.bindings.get(task.id)?.pane !== pane || this.restartingTasks.has(task.id)) return;
            const current = this.activeAgyReauth(task.id);
            if (!current || !current.sawAuthPrompt) return;
            if (hasScreenAuthPrompt(pane.frontend?.xterm)) return;
            this.completeAgyReauthReload(task, pane, events);
        }, 800);
        events.add(() => {
            if (state.settleTimer) {
                clearTimeout(state.settleTimer);
                state.settleTimer = undefined;
            }
        });
    }

    private completeAgyReauthReload(task: Task, pane: Tab, events: Subscription): void {
        if (this.restartingTasks.has(task.id) || events.closed || this.bindings.get(task.id)?.pane !== pane) return;
        const key = this.authRuntimeKey(task);
        if (key) {
            this.sharedAgyQuota.delete(key);
            this.agyAutoRefreshState.delete(key);
        }
        this.clearAgyReauth(task.id);
        this.authWaitingTasks.delete(task.id);
        this.recoverSiblingAuthWaitingTasks(task);
        void this.restartAuthSiblingInPlace(task, pane, events);
    }

    private authRuntimeKey(task: Task): string | undefined {
        const project = this.projectFor(task);
        if (!project) return undefined;
        const exec = task.codex ? 'codex' : (cliBrand(task.executable)?.executable ?? task.cliSession?.executable);
        if (!exec) return undefined;
        const directory = task.cliSession?.dataDirectory ?? task.dataDirectory;
        const scope = task.codex ? ['account', task.codex.accountId] : ['directory', directory];
        return JSON.stringify([project.distro?.toLowerCase() ?? 'windows', exec, ...scope]);
    }

    private recoverSiblingAuthWaitingTasks(authenticatedTask: Task): void {
        const key = this.authRuntimeKey(authenticatedTask);
        if (!key) return;
        const now = Date.now();
        for (const other of this.tasks) {
            if (other.id === authenticatedTask.id) continue;
            if (!this.authWaitingTasks.has(other.id)) continue;
            const lastRetried = this.authRetriedAt.get(other.id);
            if (lastRetried !== undefined && now - lastRetried < 15000) continue;
            if (this.turnArmed.has(other.id) || this.updatingTasks.has(other.id) || this.restartingTasks.has(other.id)) continue;
            if (this.authRuntimeKey(other) !== key) continue;
            const binding = this.bindings.get(other.id);
            if (!binding) continue;
            this.authRetriedAt.set(other.id, now);
            this.authWaitingTasks.delete(other.id);
            this.clearAgyReauth(other.id);
            void this.restartAuthSiblingInPlace(other, binding.pane, binding.events);
        }
    }

    private async restartAuthSiblingInPlace(task: Task, pane: Tab, events: Subscription): Promise<void> {
        if (events.closed || this.bindings.get(task.id)?.pane !== pane) return;
        this.restartingTasks.add(task.id);
        this.turnArmed.delete(task.id);
        this.turnErrorGuards.delete(task.id);
        this.lastVisibleOutputAt.delete(task.id);
        this.oscProgramState.delete(task.id);
        this.agyLiveSessionIds.delete(task.id);
        this.agyMeterActivities.delete(task.id);
        this.zone.run(() => {
            task.error = undefined;
            task.activity = undefined;
            this.setTaskStatus(task, 'starting');
        });
        if (pane.profile && pane.profile.behaviorOnSessionEnd !== 'keep') {
            try { pane.profile.behaviorOnSessionEnd = 'keep'; } catch {}
        }
        try {
            const oldSession = pane.session as (NonNullable<Tab['session']> & { destroy?(): Promise<void> | void }) | null | undefined;
            if (oldSession && typeof oldSession.destroy === 'function') {
                await Promise.resolve(oldSession.destroy()).catch(() => undefined);
            }
        } catch {}
        try {
            if (!events.closed && this.bindings.get(task.id)?.pane === pane) {
                await this.restartUpdatedSessionInPlace(task, pane, events);
            }
        } finally {
            this.restartingTasks.delete(task.id);
            const targetBehavior = isTrackedAiTask(task) ? 'keep' : 'close';
            if (pane.profile && pane.profile.behaviorOnSessionEnd !== targetBehavior) {
                try { pane.profile.behaviorOnSessionEnd = targetBehavior; } catch {}
            }
        }
    }

    private async restartUpdatedSessionInPlace(task: Task, pane: Tab, events: Subscription): Promise<void> {
        const parent = this.projectFor(task);
        if (parent && pane.profile?.options) {
            try { await this.syncLivePaneProfile(task, parent); } catch { /* Keep existing profile options. */ }
        }
        if (events.closed || this.bindings.get(task.id)?.pane !== pane) return;
        const hostPane = pane as Tab & {
            size?: { columns?: number; rows?: number };
            initializeSession?: (columns: number, rows: number) => void;
            frontend?: { resetTerminalModes?: () => void; xterm?: TerminalScreen & { cols?: number } };
        };
        if (typeof hostPane.initializeSession === 'function') {
            const cols = hostPane.size?.columns ?? hostPane.frontend?.xterm?.cols ?? 80;
            const rows = hostPane.size?.rows ?? hostPane.frontend?.xterm?.rows ?? 30;
            try { hostPane.frontend?.resetTerminalModes?.(); } catch {}
            hostPane.initializeSession(cols, rows);
            this.waitForSessionOpen(task, pane, events);
            return;
        }
        this.release(task);
        this.setTaskStatus(task, 'stopped');
        try { pane.destroy?.(); } catch {}
        await this.start(task);
    }

    private setTaskStatus(task: Task, status: TaskStatus): void {
        task.status = status;
        if (status !== 'starting') task.dormant = undefined;
        if (status === 'stopped' || status === 'failed') {
            task.activity = undefined;
            task.unread = false;
        } else if (status === 'running' && !task.activity && isTrackedAiTask(task)) {
            task.activity = 'ready';
        }
        const pane = this.bindings.get(task.id)?.pane;
        if (pane) {
            const display = statusDisplay(task);
            pane.color = statusColors[display];
            const iconState = display === 'working' || display === 'running'
                ? 'running'
                : display === 'confirm'
                    ? 'confirm'
                    : 'idle';
            const nextIcon = cliTabIcon(task.executable, iconState);
            if (pane.icon !== nextIcon) pane.icon = nextIcon;
        }
        this.treeVersion++;
    }

    private setActivity(task: Task, activity?: CodexActivity): void {
        if (!activity || activity === task.activity || (task.status !== 'running' && task.status !== 'starting')) return;
        const previous = task.activity;
        task.activity = activity;
        if (activity === 'working') {
            const now = Date.now();
            if (previous !== 'working') task.turnStartedAt = now;
            const prevGuard = this.turnErrorGuards.get(task.id);
            const clearedLedgerUpdatedAt = task.detail?.updatedAt ?? prevGuard?.clearedLedgerUpdatedAt;
            this.turnErrorGuards.set(task.id, { turnStartedAt: now, clearedLedgerUpdatedAt });
            if (task.detail?.hasError) task.detail.hasError = false;
        }
        if (this.selected !== task && !task.unread && (
            activity === 'confirm'
            || ((previous === 'working' || previous === 'confirm') && (activity === 'ready' || activity === 'error'))
        )) {
            task.unread = true;
        }
        this.setTaskStatus(task, task.status);
        if (this.authWaitingTasks.has(task.id) && (activity === 'ready' || activity === 'working')) {
            this.authWaitingTasks.delete(task.id);
            this.recoverSiblingAuthWaitingTasks(task);
        }
        if (previous === 'working' || activity === 'working' || activity === 'ready' || activity === 'error') {
            task.lastActiveAt = Date.now();
            try { this.saveTask(task); } catch { /* The live status still applies. */ }
            void this.updateDetails(task, true);
            if (previous === 'working' && (activity === 'ready' || activity === 'error') && !this.isWindowHidden()) {
                const project = this.projectFor(task);
                if (project) void this.refreshProjectGit(project, 3_000);
            }
        }
    }

    private isDefaultNameFor(executable: string, title: string): boolean {
        const name = title.trim();
        if (!name || name.startsWith('/')) return true;
        const lower = name.toLowerCase();
        const execLower = executable.toLowerCase();
        if (lower === execLower || lower === `${execLower} 会话`) return true;
        const brand = cliBrand(executable);
        if (!brand) return false;
        const brandLower = brand.name.toLowerCase();
        return lower === brandLower || lower === `${brandLower} 会话`;
    }

    private isDefaultTaskName(task: Task): boolean {
        return this.isDefaultNameFor(task.executable, task.name);
    }

    private async syncCliTaskSession(task: Task, project: Project, executable: CliSession['executable']): Promise<void> {
        if (executable === 'agy' && this.activeAgyReauth(task.id)) return;
        const liveAgyId = executable === 'agy' ? this.agyLiveSessionIds.get(task.id) : undefined;
        const targetId = liveAgyId ?? task.cliSession?.id;
        const sessions = await this.cliHistory.listForCli(project, executable, targetId ? 200 : 15);
        if (!sessions.length) return;
        const attached = new Set(this.tasksFor(project)
            .filter(other => other.id !== task.id)
            .map(other => this.taskSessionKey(other))
            .filter((key): key is string => Boolean(key)));
        const keyOf = (item: CliSession) => historyId(project.distro, item.directoryId ?? defaultAccount, item.id, item.executable);

        if (!task.cliSession || (liveAgyId && task.cliSession.id !== liveAgyId)) {
            if (task.status !== 'running') return;
            let matched: CliSession | undefined;
            if (liveAgyId) {
                matched = sessions.find(item => item.id === liveAgyId);
            } else if (!task.cliSession) {
                if (!this.turnArmed.has(task.id)) return;
                const excluded = this.newSessionExcludedKeys.get(task.id);
                const since = (task.startedAt ?? Date.now()) - 2000;
                matched = sessions.find(item => {
                    const key = keyOf(item);
                    return item.updatedAt >= since
                        && !attached.has(key)
                        && !excluded?.has(key)
                        && !this.isSessionKeyRemoved(key);
                });
            }
            if (!matched) return;
            this.newSessionExcludedKeys.delete(task.id);
            this.zone.run(() => {
                const switched = Boolean(task.cliSession && task.cliSession.id !== matched!.id);
                if (switched) this.turnErrorGuards.delete(task.id);
                task.cliSession = matched;
                if (!task.args.length || switched || task.args[0] === matched!.args[0]) task.args = [...matched!.args];
                if (task.customTitle) {
                    try { this.persistSessionTitle(this.taskSessionKey(task), task.name); } catch { /* Ignore storage quota errors. */ }
                } else if (matched!.title && !this.isDefaultNameFor(task.executable, matched!.title) && (switched || this.isDefaultTaskName(task))) {
                    task.name = matched!.title;
                    this.bindings.get(task.id)?.pane.setTitle?.(`${task.name} · ${project.name}`);
                }
                task.lastActiveAt = Math.max(task.lastActiveAt ?? 0, matched!.updatedAt);
                this.saveTask(task);
                void this.syncLivePaneProfile(task, project);
                void this.loadRecentHistory(project);
            });
            return;
        }

        const fresh = sessions.find(item => item.id === task.cliSession?.id);
        if (!fresh) return;
        this.zone.run(() => {
            const prevUpdated = task.cliSession?.updatedAt ?? 0;
            const prevTitle = task.cliSession?.title;
            const canAutoRename = !task.customTitle && (this.isDefaultTaskName(task)
                || (Boolean(prevTitle) && task.name === prevTitle)
                || hasUnprintableTitleChars(task.name));
            const renamed = Boolean(
                fresh.title
                && fresh.title !== task.name
                && !this.isDefaultNameFor(task.executable, fresh.title)
                && canAutoRename,
            );
            task.cliSession = { ...task.cliSession!, ...fresh };
            if (renamed) {
                task.name = fresh.title;
                this.bindings.get(task.id)?.pane.setTitle?.(`${task.name} · ${project.name}`);
            }
            if (renamed || fresh.updatedAt > prevUpdated) {
                task.lastActiveAt = Math.max(task.lastActiveAt ?? 0, fresh.updatedAt);
                this.saveTask(task);
                if (renamed) void this.syncLivePaneProfile(task, project);
                void this.loadRecentHistory(project);
            }
        });
    }

    private hasPersistedSession(task: Task): boolean {
        return Boolean(task.cliSession?.id || task.codex?.sessionId);
    }

    private discardEmptyTask(task: Task): void {
        this.release(task);
        const before = this.tasks.length;
        this.tasks = this.tasks.filter(item => item.id !== task.id);
        if (this.selected === task) this.selectTask(null);
        try {
            const records = load<TaskRecord>(tasksKey);
            const next = records.filter(entry => entry.id !== task.id);
            if (next.length !== records.length) {
                localStorage.setItem(tasksKey, JSON.stringify(next));
            }
        } catch { /* Ignore storage quota errors. */ }
        if (before !== this.tasks.length) this.treeVersion++;
        const project = this.projectFor(task);
        if (project) void this.loadRecentHistory(project);
    }

    private release(task: Task): void {
        this.bindings.get(task.id)?.events.unsubscribe();
        this.bindings.delete(task.id);
        this.blurredAt.delete(task.id);
        this.turnArmed.delete(task.id);
        this.turnErrorGuards.delete(task.id);
        this.lastVisibleOutputAt.delete(task.id);
        this.oscProgramState.delete(task.id);
        this.newSessionExcludedKeys.delete(task.id);
        this.agyLiveSessionIds.delete(task.id);
        this.clearAgyReauth(task.id);
        this.authWaitingTasks.delete(task.id);
        this.authRetriedAt.delete(task.id);
        this.restartingTasks.delete(task.id);
        this.updatingTasks.delete(task.id);
        this.titleIds.delete(task.id);
        this.claudeTranscripts.delete(task.id);
        this.agyMeterActivities.delete(task.id);
        this.agyMeterFiles.delete(task.id);
        this.agyMeterLastPushAt.delete(task.id);
        this.agyMeterQuotaSig.delete(task.id);
        this.paneScrollState.delete(task.id);
        this.pendingInitialScroll.delete(task.id);
        this.piLiveDetail.delete(task.id);
        this.detailForceQueued.delete(task.id);
        this.detailTime.delete(task.id);
        this.pendingVisibleDetails.delete(task.id);
    }

    private saveTask(task: Task): void {
        this.treeVersion++;
        const sessionKey = this.taskSessionKey(task);
        if (sessionKey && this.removedSessionRecords.some(record => record.taskId === task.id && !record.sessionKey)) {
            this.storeRemovedSessionRecords(load<RemovedSessionRecord>(removedSessionsKey).map(record =>
                record.taskId === task.id && !record.sessionKey ? { ...record, sessionKey } : record));
        }
        if (this.isTaskDeleted(task)) return;
        const { id, projectId, name, customTitle, executable, args, codex, directory, cliSession, lastActiveAt, dataDirectory } = task;
        save<TaskRecord>(tasksKey, { id, projectId, name, customTitle, executable, args, codex, directory, cliSession, lastActiveAt, dataDirectory });
    }

    private async updateDetails(task: Task, force = false, syncSession = false, allowWhileHidden = false): Promise<void> {
        const codex = task.codex;
        const executable = task.cliSession?.executable ?? cliBrand(task.executable)?.executable;
        const extExec = !codex && (executable === 'agy' || executable === 'pi' || executable === 'claude' || executable === 'kimi' || executable === 'opencode' || executable === 'grok' || executable === 'copilot')
            ? executable
            : undefined;
        const project = this.projectFor(task);
        if ((!codex && !extExec) || !project) return;
        if (!allowWhileHidden && this.isWindowHidden()) {
            const prev = this.pendingVisibleDetails.get(task.id);
            this.pendingVisibleDetails.set(task.id, { syncSession: Boolean(prev?.syncSession || syncSession) });
            return;
        }
        if (this.detailPending.has(task.id)) {
            if (force) {
                const prev = this.detailForceQueued.get(task.id);
                this.detailForceQueued.set(task.id, { syncSession: Boolean(prev?.syncSession || syncSession) });
            }
            return;
        }
        if (!force && Date.now() - (this.detailTime.get(task.id) ?? 0) < 4000) return;
        this.detailTime.set(task.id, Date.now());
        this.detailPending.add(task.id);
        try {
            if (extExec) {
                const agyLiveId = extExec === 'agy' ? this.agyLiveSessionIds.get(task.id) : undefined;
                const agySwitched = Boolean(agyLiveId && agyLiveId !== task.cliSession?.id);
                if (!task.cliSession || this.isDefaultTaskName(task) || agySwitched || syncSession) {
                    await this.syncCliTaskSession(task, project, extExec);
                }
                const cli = task.cliSession;
                if (!cli) return;
                if (cli.executable === 'opencode' && !force && task.detail?.tokens !== undefined) return;
                const detail = await this.cliHistory.details(cli);
                if (detail && task.cliSession === cli) {
                    const live = cli.executable === 'pi' ? this.piLiveDetail.get(task.id) : undefined;
                    const sharedAgyKey = cli.executable === 'agy' ? this.authRuntimeKey(task) : undefined;
                    const sharedAgy = sharedAgyKey ? this.sharedAgyQuota.get(sharedAgyKey) : undefined;
                    const agyModel = task.detail?.model ?? detail.model;
                    const mergedAgyQuota = preferAgyQuota(task.detail?.quota, sharedAgy);
                    const agyQuota = mergedAgyQuota ? agyQuotaForModel(mergedAgyQuota, agyModel) : undefined;
                    const screen = this.bindings.get(task.id)?.pane.frontend?.xterm;
                    const effectiveHasError = this.hasEffectiveLedgerError(task, screen, detail.hasError, detail.updatedAt, task.activity);
                    const nextDetail: SessionDetails = cli.executable === 'agy'
                        ? {
                            ...task.detail,
                            updatedAt: detail.updatedAt ?? task.detail?.updatedAt,
                            model: agyModel,
                            effort: task.detail?.effort ?? detail.effort,
                            context: task.detail?.context ?? detail.context,
                            quota: agyQuota,
                            liveUsage: task.detail?.liveUsage,
                            throughput: task.detail?.throughput ?? detail.throughput,
                            tokens: detail.tokens ?? task.detail?.tokens,
                            promptCount: detail.promptCount ?? task.detail?.promptCount,
                            hasError: effectiveHasError,
                        }
                        : cli.executable === 'claude'
                        ? {
                            ...task.detail,
                            updatedAt: detail.updatedAt ?? task.detail?.updatedAt,
                            model: task.detail?.model ?? detail.model,
                            effort: task.detail?.effort ?? detail.effort,
                            context: task.detail?.context ?? detail.context,
                            throughput: task.detail?.throughput ?? detail.throughput,
                            tokens: detail.tokens ?? task.detail?.tokens,
                            promptCount: detail.promptCount ?? task.detail?.promptCount,
                            hasError: effectiveHasError,
                        }
                        : cli.executable === 'pi'
                        ? {
                            ...detail,
                            updatedAt: detail.updatedAt ?? task.detail?.updatedAt,
                            model: live?.model ?? detail.model ?? task.detail?.model,
                            effort: live?.model ? live.effort : (detail.effort ?? task.detail?.effort),
                            context: live?.context ?? detail.context ?? task.detail?.context,
                            tokens: detail.tokens ?? task.detail?.tokens ?? live?.tokens,
                            promptCount: detail.promptCount ?? task.detail?.promptCount,
                            hasError: effectiveHasError,
                        }
                        : { ...detail, hasError: effectiveHasError };
                    const detailChanged = !sessionDetailEqual(task.detail, nextDetail);
                    const sidebarTimeChanged = Math.floor((task.detail?.updatedAt ?? 0) / 60_000) !== Math.floor((nextDetail.updatedAt ?? 0) / 60_000);
                    const promoteError = Boolean(effectiveHasError && task.status === 'running' && task.activity !== 'working' && task.activity !== 'confirm' && task.activity !== 'error');
                    if (detailChanged || promoteError) {
                        this.zone.run(() => {
                            if (detailChanged) {
                                task.detail = nextDetail;
                                if (nextDetail.promptCount !== undefined) task.promptCount = nextDetail.promptCount;
                            }
                            if (promoteError) {
                                task.activity = 'error';
                                this.setTaskStatus(task, task.status);
                            } else if (sidebarTimeChanged) {
                                this.treeVersion++;
                            }
                        });
                    }
                }
                return;
            }
            if (!codex) return;
            const scope = await this.codex.scope(project.distro, codex.accountId);
            const marker = this.titleIds.get(task.id);
            const cwd = task.directory ?? project.directory;
            let sessionId = codex.sessionId;
            if (marker && !sessionId && task.status === 'running') sessionId = await this.codex.match(scope, cwd, marker);
            if (!sessionId && task.status === 'running' && this.turnArmed.has(task.id)) {
                const recent = await this.codex.history(scope, cwd, 10, true);
                const attached = new Set(this.tasksFor(project)
                    .filter(other => other.id !== task.id)
                    .map(other => this.taskSessionKey(other))
                    .filter((key): key is string => Boolean(key)));
                const excluded = this.newSessionExcludedKeys.get(task.id);
                const since = (task.startedAt ?? Date.now()) - 2000;
                const matched = recent.find(entry => {
                    const key = this.entryKey(entry);
                    return entry.updatedAt >= since && !attached.has(key) && !excluded?.has(key) && !this.isHistoryRemoved(entry);
                });
                sessionId = matched?.id;
                if (sessionId) this.newSessionExcludedKeys.delete(task.id);
            }
            const allowAutoRefresh = this.selected === task && !this.isWindowHidden();
            const detail = await this.codex.details(scope, sessionId, allowAutoRefresh);
            if (this.titleIds.get(task.id) !== marker) return;
            const sessionChanged = Boolean(sessionId && sessionId !== codex.sessionId);
            const prevCodexTitle = codex.title;
            const hasBrokenTitle = hasUnprintableTitleChars(task.name);
            const officialTitle = detail?.title && !this.isDefaultNameFor(task.executable, detail.title) ? detail.title : undefined;
            const fallbackSummary = detail?.summary && !this.isDefaultNameFor(task.executable, detail.summary) ? detail.summary : undefined;
            const canPromoteOfficial = !task.customTitle && (this.isDefaultTaskName(task)
                || (Boolean(prevCodexTitle) && task.name === prevCodexTitle)
                || hasBrokenTitle);
            const nextName = sessionId && !task.customTitle
                ? (officialTitle && canPromoteOfficial
                    ? officialTitle
                    : (fallbackSummary && (this.isDefaultTaskName(task) || hasBrokenTitle)
                        ? fallbackSummary
                        : (hasBrokenTitle ? clip(task.name) || undefined : undefined)))
                : undefined;
            const nameChanged = Boolean(nextName && nextName !== task.name);
            const screen = this.bindings.get(task.id)?.pane.frontend?.xterm;
            if (sessionChanged) {
                this.turnErrorGuards.delete(task.id);
                this.liveThroughput.reset(task.id);
            }
            const effectiveHasError = this.hasEffectiveLedgerError(task, screen, detail?.hasError, detail?.updatedAt, task.activity);
            const mergedThroughput = detail?.throughput ?? (!sessionChanged ? task.detail?.throughput : undefined);
            const nextDetail = detail
                ? { ...detail, hasError: effectiveHasError, ...(mergedThroughput ? { throughput: mergedThroughput } : {}) }
                : detail;
            const detailChanged = !sessionDetailEqual(task.detail, nextDetail);
            const sidebarTimeChanged = Math.floor((task.detail?.updatedAt ?? 0) / 60_000) !== Math.floor((nextDetail?.updatedAt ?? 0) / 60_000);
            const promoteError = Boolean(effectiveHasError && task.status === 'running' && task.activity !== 'working' && task.activity !== 'confirm' && task.activity !== 'error');
            if (!sessionChanged && !nameChanged && !detailChanged && !promoteError) {
                if (allowAutoRefresh && detail?.quota && hasStaleActiveCodexWindow(detail.quota)) {
                    void this.maybeAutoRefreshCodexQuota(task);
                }
                return;
            }
            this.zone.run(() => {
                if (sessionChanged && sessionId) {
                    codex.sessionId = sessionId;
                    task.promptCount = undefined;
                    if (task.customTitle) {
                        try { this.persistSessionTitle(this.taskSessionKey(task), task.name); } catch { /* Ignore storage quota errors. */ }
                    }
                }
                if (nameChanged && nextName) {
                    task.name = nextName;
                    codex.title = nextName;
                    this.bindings.get(task.id)?.pane.setTitle?.(`${task.name} · ${project.name}`);
                }
                if (sessionChanged || nameChanged) {
                    this.saveTask(task);
                    void this.syncLivePaneProfile(task, project, scope.directory);
                    void this.loadRecentHistory(project);
                }
                if (detailChanged) {
                    task.detail = nextDetail;
                    if (nextDetail?.promptCount !== undefined) task.promptCount = nextDetail.promptCount;
                }
                if (detail?.quota && !hasStaleCodexWindow(detail.quota)) {
                    this.broadcastCodexQuota(scope.key, detail.quota);
                }
                if (promoteError) {
                    task.activity = 'error';
                    this.setTaskStatus(task, task.status);
                } else if (sidebarTimeChanged && !sessionChanged && !nameChanged) {
                    this.treeVersion++;
                }
            });
            if (allowAutoRefresh && detail?.quota && hasStaleActiveCodexWindow(detail.quota)) {
                void this.maybeAutoRefreshCodexQuota(task);
            }
        } catch { /* Account and session metadata can be temporarily unavailable. */ }
        finally {
            this.detailPending.delete(task.id);
            const queued = this.detailForceQueued.get(task.id);
            if (queued) {
                this.detailForceQueued.delete(task.id);
                void this.updateDetails(task, true, queued.syncSession);
            }
        }
    }

    private async bindClaudeTranscript(task: Task, project: Project, id: string, transcript: string, dataDirectory?: string): Promise<void> {
        try {
            const path = project.distro ? posix : win32;
            const home = dataDirectory ?? (await this.cliDirectories.homes(project.distro)).claude;
            if (path.basename(transcript).toLowerCase() !== id.toLowerCase() + '.jsonl'
                || !withinProject(transcript, path.join(home, 'projects'), project.distro)) return;
            const [promptFile, scopes] = await Promise.all([localReadPath(transcript, project.distro),
                this.cliDirectories.scopes('claude', project.distro)]);
            if (this.claudeTranscripts.get(task.id) !== transcript) return;
            this.zone.run(() => {
                const scope = scopes.find(item => equalPath(item.directory, home, project.distro));
                task.cliSession = { id, cwd: project.directory, title: task.name, executable: 'claude', args: ['--resume', id],
                    dataDirectory: home, directoryId: scope?.id,
                    promptFile, updatedAt: Date.now() };
                if (task.customTitle) {
                    try { this.persistSessionTitle(this.taskSessionKey(task), task.name); } catch { /* Ignore storage quota errors. */ }
                }
                if (!task.args.length || (task.args.length === 2 && task.args[0] === '--resume')) task.args = task.cliSession.args;
                this.saveTask(task);
                void this.syncLivePaneProfile(task, project);
                void this.updateDetails(task, true);
            });
        } catch {
            if (this.claudeTranscripts.get(task.id) === transcript) this.claudeTranscripts.delete(task.id);
        }
    }

    private hydrateSidebarSnapshot(): void {
        try {
            const raw = localStorage.getItem(sidebarSnapshotKey);
            if (!raw) return;
            const parsed = JSON.parse(raw) as Partial<SidebarSnapshot> | null;
            if (!parsed || parsed.version !== 1 || !parsed.projects || typeof parsed.projects !== 'object') return;
            if (typeof parsed.savedAt === 'number' && Date.now() - parsed.savedAt > sidebarSnapshotMaxAgeMs) return;
            let count = 0;
            for (const project of this.projects) {
                const snap = parsed.projects[project.id];
                if (!snap) continue;
                if (snap.git && typeof snap.git.branch === 'string') {
                    this.gitStates.set(project.id, snap.git);
                    if (snap.git.branch) this.branches.set(project.id, snap.git.branch);
                }
                if (Array.isArray(snap.hasMore)) {
                    this.historyHasMore.set(project.id, new Set(snap.hasMore.filter((item): item is string => typeof item === 'string')));
                }
                if (Array.isArray(snap.recent)) {
                    const clean = snap.recent.filter(item => item && typeof item.id === 'string' && item.scope && !this.isHistoryRemoved(item));
                    this.projectHistory.set(project.id, clean);
                    count++;
                }
            }
            this.sidebarHydrated = count > 0;
        } catch { /* Ignore corrupt or unavailable snapshot. */ }
    }

    private scheduleSidebarSnapshotSave(): void {
        if (this.sidebarSnapshotTimer) clearTimeout(this.sidebarSnapshotTimer);
        this.zone.runOutsideAngular(() => {
            this.sidebarSnapshotTimer = setTimeout(() => {
                this.sidebarSnapshotTimer = undefined;
                this.flushSidebarSnapshot();
            }, 1500);
        });
    }

    flushSidebarSnapshot(): void {
        if (this.sidebarSnapshotTimer) {
            clearTimeout(this.sidebarSnapshotTimer);
            this.sidebarSnapshotTimer = undefined;
        }
        try {
            const projects: Record<string, SidebarProjectSnapshot> = {};
            for (const project of this.projects) {
                const git = this.gitStates.get(project.id);
                const history = this.projectHistory.get(project.id);
                const hasMore = this.historyHasMore.get(project.id);
                if (!git && !history) continue;
                // Cap snapshot to at most recentLimit entries per CLI to keep localStorage payload tiny.
                const perCli = new Map<string, number>();
                const compactRecent = (history ?? []).filter(entry => {
                    const key = entry.cli?.executable ?? 'codex';
                    const next = (perCli.get(key) ?? 0) + 1;
                    perCli.set(key, next);
                    return next <= recentLimit;
                }).map(sanitizeSnapshotEntry);
                projects[project.id] = {
                    ...(git ? { git } : {}),
                    ...(hasMore?.size ? { hasMore: [...hasMore] } : {}),
                    recent: compactRecent,
                };
            }
            const payload: SidebarSnapshot = { version: 1, savedAt: Date.now(), projects };
            localStorage.setItem(sidebarSnapshotKey, JSON.stringify(payload));
        } catch { /* Ignore storage quota errors. */ }
    }

    private clearGitRetry(projectId: string): void {
        const timer = this.gitRetryTimers.get(projectId);
        if (timer) {
            clearTimeout(timer);
            this.gitRetryTimers.delete(projectId);
        }
        this.gitRetryAttempts.delete(projectId);
        this.gitRetryNeeded.delete(projectId);
    }

    private scheduleGitRetry(project: Project): void {
        this.gitRetryNeeded.add(project.id);
        const attempts = this.gitRetryAttempts.get(project.id) ?? 0;
        const delays = [4_000, 12_000, 30_000];
        if (attempts >= delays.length || this.gitRetryTimers.has(project.id)) return;
        this.gitRetryAttempts.set(project.id, attempts + 1);
        const delay = delays[attempts];
        this.zone.runOutsideAngular(() => {
            const timer = setTimeout(() => {
                this.gitRetryTimers.delete(project.id);
                if (this.isWindowHidden()) return;
                const current = this.projects.find(item => item.id === project.id);
                if (current) void this.refreshBranch(current);
            }, delay);
            this.gitRetryTimers.set(project.id, timer);
        });
    }

    private async withGitProbeSlot<T>(task: () => Promise<T>): Promise<T> {
        const maxConcurrent = 3;
        if (this.gitActiveProbes >= maxConcurrent) {
            await new Promise<void>(resolve => this.gitProbeQueue.push(resolve));
        }
        this.gitActiveProbes++;
        try {
            return await task();
        } finally {
            this.gitActiveProbes--;
            const next = this.gitProbeQueue.shift();
            if (next) next();
        }
    }

    async refreshProjectGit(project: Project, minIntervalMs = 0): Promise<void> {
        const now = Date.now();
        if (minIntervalMs > 0 && now - (this.gitRefreshedAt.get(project.id) ?? 0) < minIntervalMs) return;
        await this.refreshBranch(project);
    }

    private async refreshBranch(project: Project): Promise<void> {
        const existing = this.gitInFlight.get(project.id);
        if (existing) return existing;
        const run = (async () => {
            this.gitRefreshedAt.set(project.id, Date.now());
            const result = await this.withGitProbeSlot(() => gitStatusProbe(project));
            if (!this.projects.some(item => item.id === project.id)) return;
            if (result.kind === 'error') {
                // Transient error (e.g. WSL cold start / timeout): preserve last known good Git state and retry with backoff.
                this.scheduleGitRetry(project);
                return;
            }
            this.clearGitRetry(project.id);
            const status = result.kind === 'ok' ? result.status : undefined;
            const branch = status?.branch ?? '';
            const prevStatus = this.gitStates.get(project.id);
            const prevBranch = this.branches.get(project.id) ?? '';
            if (gitStatusEqual(prevStatus, status) && prevBranch === branch) return;
            this.zone.run(() => {
                if (status) this.gitStates.set(project.id, status);
                else this.gitStates.delete(project.id);
                if (branch) this.branches.set(project.id, branch);
                else this.branches.delete(project.id);
                this.treeVersion++;
            });
            this.scheduleSidebarSnapshotSave();
        })();
        this.gitInFlight.set(project.id, run);
        try {
            await run;
        } finally {
            if (this.gitInFlight.get(project.id) === run) this.gitInFlight.delete(project.id);
        }
    }

    private attachWslLinkHandler(pane: Tab, distro: string, ownerEvents?: Subscription): void {
        const events = ownerEvents ?? new Subscription();
        if (!ownerEvents) {
            events.add(pane.destroyed$.subscribe(() => events.unsubscribe()));
        }
        const timers: ReturnType<typeof setTimeout>[] = [];
        const install = () => {
            const options = pane.frontend?.xterm?.options;
            if (!options) return;
            const current = options.linkHandler as (TerminalLinkHandler & { __oneaiWslDistro?: string }) | null | undefined;
            if (current?.__oneaiWslDistro === distro) return;
            const prevActivate = current?.activate?.bind(current);
            const prevHover = current?.hover?.bind(current);
            const prevLeave = current?.leave?.bind(current);
            const wrapped: TerminalLinkHandler & { __oneaiWslDistro?: string } = {
                allowNonHttpProtocols: true,
                __oneaiWslDistro: distro,
                activate: (event: MouseEvent, uri: string, range?: unknown) => {
                    const modifier = this.hostConfig?.store?.clickableLinks?.modifier;
                    if (modifier && !(event as unknown as Record<string, unknown>)[modifier]) return;
                    const mapped = wslFileUriToWindowsPath(uri, distro);
                    if (mapped) {
                        if (mapped.unsafeExecutable) {
                            if (this.platform.showItemInFolder) {
                                this.platform.showItemInFolder(mapped.path);
                                return;
                            }
                        } else if (this.platform.openPath) {
                            this.platform.openPath(mapped.path);
                            return;
                        }
                    }
                    prevActivate?.(event, uri, range);
                },
                ...(prevHover ? { hover: prevHover } : {}),
                ...(prevLeave ? { leave: prevLeave } : {}),
            };
            options.linkHandler = wrapped;
        };
        const scheduleInstall = () => {
            install();
            this.zone.runOutsideAngular(() => {
                for (const delay of [0, 200, 1000]) {
                    const timer = setTimeout(() => {
                        if (!events.closed) install();
                    }, delay);
                    timers.push(timer);
                }
            });
        };
        if (pane.frontend?.xterm) scheduleInstall();
        events.add(pane.frontendReady$?.subscribe(scheduleInstall));
        events.add(() => {
            for (const timer of timers) clearTimeout(timer);
            timers.length = 0;
        });
    }

    ngOnDestroy(): void {
        this.flushSidebarSnapshot();
        if (this.visibilityFlushTimer) clearTimeout(this.visibilityFlushTimer);
        if (this.staggerHistoryTimer) clearTimeout(this.staggerHistoryTimer);
        if (this.startupRevalidateTimer) clearTimeout(this.startupRevalidateTimer);
        if (this.usagePreloadTimer) clearTimeout(this.usagePreloadTimer);
        for (const timer of this.gitRetryTimers.values()) clearTimeout(timer);
        this.gitRetryTimers.clear();
        this.gitRetryAttempts.clear();
        this.gitRetryNeeded.clear();
        this.usagePreloadToken++;
        this.projectUsageCache.clear();
        this.restoreScrollCleanup?.();
        this.subscriptions.unsubscribe();
        this.focusSubscription?.unsubscribe();
        for (const binding of this.bindings.values()) binding.events.unsubscribe();
    }
}
