import { createReadStream } from 'node:fs';
import { open, readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import * as zlib from 'node:zlib';

// Codex rollout fields and token accounting follow OneAI's session and usage readers.
// See THIRD_PARTY_NOTICES.md.
type Json = Record<string, any>;

export interface CodexSession {
    id: string;
    cwd: string;
    title: string;
    hasTitle?: boolean;
    updatedAt: number;
    file?: string;
    model?: string;
    effort?: string;
}

export interface QuotaWindow {
    remaining: number;
    resetsAt?: number;
}

export interface QuotaPool {
    id: string;
    label: string;
    active?: boolean;
    updatedAt?: number;
    fiveHour?: QuotaWindow;
    weekly?: QuotaWindow;
}

export interface QuotaAccount {
    email?: string;
    plan?: string;
    workspace?: string;
    creditsBalance?: string;
}

export interface Quota {
    fiveHour?: QuotaWindow;
    weekly?: QuotaWindow;
    activePool?: string;
    pools?: QuotaPool[];
    authoritativePools?: boolean;
    account?: QuotaAccount;
    updatedAt: number;
    source: 'local' | 'codex' | 'agy' | 'claude';
}

export interface LiveUsageBreakdown {
    inputTokens?: number;
    cachedInputTokens?: number;
    outputTokens?: number;
    reasoningOutputTokens?: number;
    cacheCreationTokens?: number;
    totalTokens?: number;
    costUsd?: number;
    apiDurationMs?: number;
}

export interface ThroughputMetric {
    tps: number;
    mode: 'api' | 'stream' | 'step';
    updatedAt: number;
    outputTokens?: number;
    durationMs?: number;
}

export function roundThroughput(tps: number): number | undefined {
    if (!Number.isFinite(tps) || tps < 0.1 || tps > 2000) return undefined;
    return Math.round(tps * 10) / 10;
}

export function formatThroughputTps(tps: number): string {
    if (!Number.isFinite(tps) || tps <= 0) return '';
    return `${tps.toFixed(1)} t/s`;
}

interface ThroughputTrackerState {
    stepStartAt: number;
    stepOutputBase: number;
    stepApiBase?: number;
    anchorTrusted: boolean;
    hadFlatWait: boolean;
    wasGenerating: boolean;
    lastMetric?: ThroughputMetric;
    lastEmittedAt: number;
    lastOutputTokens: number;
    lastApiDurationMs?: number;
}

/**
 * Computes step-anchored throughput (tokens/sec) for live status bridges
 * (Claude Code pure API duration & Antigravity status.json).
 * - Requires a trusted step start anchor (never computes wall-clock TPS when joining mid-turn).
 * - Keeps stepStartAt locked across flat thinking pings so lump-sum output jumps
 *   divide by the full step duration, then re-anchors cleanly after a lump-sum flush.
 * - Excludes idle and tool_use periods while allowing long deep-thinking turns up to 30 minutes.
 */
export class LiveThroughputTracker {
    private readonly states = new Map<string, ThroughputTrackerState>();

    reset(key: string): void {
        this.states.delete(key);
    }

    record(
        key: string,
        sample: { outputTokens?: number; apiDurationMs?: number; at: number; active: boolean; inTool?: boolean; fallback?: ThroughputMetric },
    ): ThroughputMetric | undefined {
        const out = sample.outputTokens;
        if (typeof out !== 'number' || !Number.isFinite(out) || out < 0) {
            return this.states.get(key)?.lastMetric ?? sample.fallback;
        }
        const apiMs = typeof sample.apiDurationMs === 'number' && Number.isFinite(sample.apiDurationMs) && sample.apiDurationMs >= 0
            ? sample.apiDurationMs : undefined;
        const generating = sample.active && !sample.inTool;
        let state = this.states.get(key);
        if (!state || out < state.lastOutputTokens || (apiMs !== undefined && state.lastApiDurationMs !== undefined && apiMs < state.lastApiDurationMs)) {
            state = {
                stepStartAt: sample.at,
                stepOutputBase: out,
                stepApiBase: apiMs,
                // If the first push arrives while already generating (e.g. Tabby restarted mid-turn),
                // the true start time of this in-flight step is unknown; wait for a clean boundary.
                anchorTrusted: !generating,
                hadFlatWait: false,
                wasGenerating: generating,
                lastMetric: sample.fallback,
                lastEmittedAt: sample.fallback ? sample.at : 0,
                lastOutputTokens: out,
                lastApiDurationMs: apiMs,
            };
            this.states.set(key, state);
            return state.lastMetric;
        }

        const deltaOut = out - state.lastOutputTokens;
        state.lastOutputTokens = out;
        state.lastApiDurationMs = apiMs;

        // No new output tokens yet.
        if (deltaOut <= 0) {
            if (!generating) {
                state.stepStartAt = sample.at;
                state.stepOutputBase = out;
                state.stepApiBase = apiMs;
                state.anchorTrusted = true;
                state.hadFlatWait = false;
            } else if (sample.at - state.stepStartAt >= 3_500) {
                state.hadFlatWait = true;
            }
            state.wasGenerating = generating;
            return state.lastMetric ?? sample.fallback;
        }

        let computed: ThroughputMetric | undefined;
        // Tier 1: Pure API duration delta (Claude Code / statuslines reporting cost.total_api_duration_ms)
        if (apiMs !== undefined && state.stepApiBase !== undefined) {
            const dOut = out - state.stepOutputBase;
            const dApi = apiMs - state.stepApiBase;
            if (dOut >= 1 && dApi >= 200) {
                const instant = roundThroughput((dOut * 1000) / dApi);
                if (instant !== undefined) {
                    const smoothed = state.lastMetric && state.lastMetric.mode === 'api' && sample.at - state.lastMetric.updatedAt <= 25_000
                        ? roundThroughput(state.lastMetric.tps * 0.5 + instant * 0.5) ?? instant
                        : instant;
                    computed = { tps: smoothed, mode: 'api', updatedAt: sample.at, outputTokens: dOut, durationMs: dApi };
                }
            }
        }

        // Tier 2: Step-anchored wall-clock duration (only when step start anchor is trusted)
        if (!computed && state.anchorTrusted) {
            const dOut = out - state.stepOutputBase;
            const dWall = sample.at - state.stepStartAt;
            if (dOut >= 1 && dWall >= 1_000 && dWall <= 1_800_000) {
                const instant = roundThroughput((dOut * 1000) / dWall);
                if (instant !== undefined) {
                    const smoothed = state.lastMetric && state.lastMetric.mode === 'stream' && sample.at - state.lastMetric.updatedAt <= 20_000
                        ? roundThroughput(state.lastMetric.tps * 0.5 + instant * 0.5) ?? instant
                        : instant;
                    computed = { tps: smoothed, mode: 'stream', updatedAt: sample.at, outputTokens: dOut, durationMs: dWall };
                }
            }
        }

        // Re-anchor cleanly when exiting generation, finishing an untrusted mid-turn step, or completing a lump-sum post-thinking flush.
        if (!generating || !state.anchorTrusted || state.hadFlatWait) {
            state.stepStartAt = sample.at;
            state.stepOutputBase = out;
            state.stepApiBase = apiMs;
            state.anchorTrusted = true;
            state.hadFlatWait = false;
        }
        state.wasGenerating = generating;

        if (!computed) return state.lastMetric ?? sample.fallback;
        if (state.lastMetric && generating && sample.at - state.lastEmittedAt < 1_500) {
            return state.lastMetric;
        }
        state.lastMetric = computed;
        state.lastEmittedAt = sample.at;
        return computed;
    }
}

export interface SessionDetails {
    updatedAt?: number;
    title?: string;
    summary?: string;
    model?: string;
    effort?: string;
    tokens?: number;
    quota?: Quota;
    liveUsage?: LiveUsageBreakdown;
    throughput?: ThroughputMetric;
    localUsage?: boolean;
    hasError?: boolean;
    promptCount?: number;
    context?: { tokens?: number; window?: number; percent?: number };
}

export interface SessionPrompt { text: string; at?: number; }

const abortTextPattern = /^(?:(?:[│┃▌⎿✖✗×!●•■▪]\s*)*(?:error|api\s*error)\s*[:：]\s*|(?:[│┃▌⎿✖✗×!●•■▪]\s+))?(?:\[?\s*(?:operation\s+aborted|request\s+(?:was\s+)?aborted|request\s+interrupted(?:\s+by\s+user(?:\s+for\s+tool\s+use)?)?|conversation\s+interrupted(?:\s*[-–—]\s*use\s+\/feedback\b.*)?|interrupted(?:\s+by\s+user)?|user\s+(?:aborted|cancell?ed|interrupted)|(?:turn|execution|stream)\s+(?:aborted|cancell?ed|interrupted)|cancell?ed(?:\s+by\s+user)?|aborted(?:\s+by\s+user)?|aborted|client\s+cancelled|messageabortederror|aborterror)\s*\]?)(?:[.!。]|$)/i;

export function isAbortMessage(value: unknown): boolean {
    return typeof value === 'string' && abortTextPattern.test(value.trim());
}
export interface UsageEntry {
    date: number;
    model: string;
    input: number;
    cached: number;
    output: number;
}

export interface UsageRow {
    model: string;
    requests: number;
    sessions: number;
    input: number;
    cached: number;
    output: number;
}

export interface UsageDay { date: string; requests: number; }
export interface UsageReport { rows: UsageRow[]; days: UsageDay[]; }

export const sessionIdPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const string = (value: unknown): string => typeof value === 'string' ? value : '';
const number = (value: unknown): number => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
const ansiEscapePattern = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[PX^_][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-?]*[ -/]*[@-~]|\x9b[0-?]*[ -/]*[@-~]|\x1b[@-Z\\-_]/g;
const ansiEscapeTestPattern = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[PX^_][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-?]*[ -/]*[@-~]|\x9b[0-?]*[ -/]*[@-~]|\x1b[@-Z\\-_]/;
const unprintableTitlePattern = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u200b\ufeff\ufffd\ue000-\uf8ff\u{f0000}-\u{ffffd}\u{100000}-\u{10fffd}]/gu;
const unprintableTitleTestPattern = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u200b\ufeff\ufffd\ue000-\uf8ff\u{f0000}-\u{ffffd}\u{100000}-\u{10fffd}]/u;

export function hasUnprintableTitleChars(value: unknown): boolean {
    const text = string(value);
    return Boolean(text) && (ansiEscapeTestPattern.test(text) || unprintableTitleTestPattern.test(text));
}

export const clip = (value: unknown): string => string(value)
    .replace(ansiEscapePattern, ' ')
    .replace(unprintableTitlePattern, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);

export function codexPrompt(value: unknown): string {
    let text = string(value).trim();
    const prefix = /^(?:<(recommended_plugins|environment_context|permissions instructions|collaboration_mode|skills_instructions)>[\s\S]*?<\/\1>|# AGENTS\.md instructions for [^\r\n]+\s*<INSTRUCTIONS>[\s\S]*?<\/INSTRUCTIONS>)\s*/i;
    let size;
    do {
        size = text.length;
        text = text.replace(prefix, '');
    } while (text.length !== size);
    return text;
}

export function json(line: string): Json | undefined {
    try {
        const value: unknown = JSON.parse(line);
        return value && typeof value === 'object' && !Array.isArray(value) ? value as Json : undefined;
    } catch { return undefined; }
}

function userText(event: Json): string {
    if (event.type === 'event_msg' && event.payload?.type === 'user_message') return codexPrompt(event.payload.message);
    if (event.type !== 'response_item' || event.payload?.type !== 'message' || event.payload?.role !== 'user') return '';
    const content = event.payload.content;
    const text = Array.isArray(content) ? content.filter(item => item?.type === 'input_text').map(item => string(item.text)).join(' ') : '';
    return codexPrompt(text);
}

export async function* jsonLines(file: string): AsyncGenerator<Json> {
    const reader = createReadStream(file);
    const input = file.endsWith('.zst') && zlib.createZstdDecompress ? reader.pipe(zlib.createZstdDecompress()) : reader;
    if (input !== reader) reader.on('error', error => input.destroy(error));
    try {
        for await (const line of createInterface({ input, crlfDelay: Infinity })) {
            const record = json(line);
            if (record) yield record;
        }
    } catch { /* The file may have been removed or rotated. */ }
    finally { reader.destroy(); }
}

export async function localPrompts(file: string): Promise<SessionPrompt[]> {
    const prompts: SessionPrompt[] = [];
    const messages: SessionPrompt[] = [];
    for await (const event of jsonLines(file)) {
        const text = userText(event);
        if (!text) continue;
        const at = Date.parse(event.timestamp);
        (event.type === 'event_msg' ? prompts : messages).push({ text, at: Number.isFinite(at) ? at : undefined });
    }
    return prompts.length ? prompts : messages;
}

async function countLocalPrompts(file: string): Promise<number> {
    let eventPromptCount = 0;
    let responsePromptCount = 0;
    const reader = createReadStream(file);
    const input = file.endsWith('.zst') && zlib.createZstdDecompress ? reader.pipe(zlib.createZstdDecompress()) : reader;
    if (input !== reader) reader.on('error', error => input.destroy(error));
    try {
        for await (const raw of createInterface({ input, crlfDelay: Infinity })) {
            if (!raw.includes('user_message') && !raw.includes('"user"')) continue;
            const event = json(raw);
            if (!event) continue;
            if (!userText(event)) continue;
            if (event.type === 'event_msg') eventPromptCount++;
            else responsePromptCount++;
        }
    } catch { /* The file may have been removed or rotated. */ }
    finally { reader.destroy(); }
    return eventPromptCount || responsePromptCount;
}

async function readSlice(file: string, bytes: number, tail = false): Promise<string[]> {
    const handle = await open(file, 'r');
    try {
        const size = (await handle.stat()).size;
        const buffer = Buffer.alloc(Math.min(size, bytes));
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, tail ? size - buffer.length : 0);
        const lines = buffer.subarray(0, bytesRead).toString('utf8').split('\n');
        if (tail && size > buffer.length) lines.shift();
        return lines;
    } finally { await handle.close(); }
}

async function filesIn(directory: string, depth: number, limit = Infinity): Promise<string[]> {
    let entries;
    try { entries = await readdir(directory, { withFileTypes: true }); } catch { return []; }
    const matches = entries.filter(item => item.isFile() && /^rollout-.+\.jsonl(?:\.zst)?$/i.test(item.name))
        .map(item => join(directory, item.name)).sort().reverse();
    if (!depth) return matches.slice(0, limit);
    const folders = entries.filter(item => item.isDirectory() && /^\d+$/.test(item.name)).map(item => item.name).sort().reverse();
    for (const folder of folders) {
        if (matches.length >= limit) break;
        matches.push(...await filesIn(join(directory, folder), depth - 1, limit - matches.length));
    }
    return matches.slice(0, limit);
}

export async function findRollout(home: string, id: string): Promise<string | undefined> {
    if (!sessionIdPattern.test(id)) return;
    const suffix = `-${id.toLowerCase()}.jsonl`;
    for (const name of ['sessions', 'archived_sessions']) {
        const match = (await filesIn(join(home, name), 4)).find(file => file.toLowerCase().endsWith(suffix) || file.toLowerCase().endsWith(suffix + '.zst'));
        if (match) return match;
    }
}

function lruSet<K, V>(map: Map<K, V>, key: K, value: V, max: number): void {
    if (map.has(key)) map.delete(key);
    else if (map.size >= max) map.delete(map.keys().next().value!);
    map.set(key, value);
}

const titleIndexCache = new Map<string, { mtimeMs: number; size: number; titles: Map<string, string> }>();

export async function titlesAt(home: string): Promise<Map<string, string>> {
    const file = join(home, 'session_index.jsonl');
    try {
        const info = await stat(file);
        const cached = titleIndexCache.get(file);
        if (cached && cached.mtimeMs === info.mtimeMs && cached.size === info.size) return cached.titles;
        const result = new Map<string, string>();
        for (const line of (await readFile(file, 'utf8')).split('\n')) {
            const entry = json(line);
            const title = entry ? clip(entry.thread_name) : '';
            if (entry && sessionIdPattern.test(string(entry.id)) && title) result.set(entry.id.toLowerCase(), title);
        }
        lruSet(titleIndexCache, file, { mtimeMs: info.mtimeMs, size: info.size, titles: result }, 32);
        return result;
    } catch { /* Older Codex has no title index. */ }
    return new Map<string, string>();
}

export async function sessionTitleAt(home: string, id: string): Promise<string | undefined> {
    if (!sessionIdPattern.test(id)) return undefined;
    return (await titlesAt(home)).get(id.toLowerCase());
}

interface RolloutMetaCacheEntry {
    mtimeMs: number;
    meta: { id: string; cwd: string; firstPrompt?: string } | null;
}

const rolloutMetaCache = new Map<string, RolloutMetaCacheEntry>();
const localDetailCache = new Map<string, { mtimeMs: number; size: number; ino: number; detail: SessionDetails }>();

export function clearLocalHistoryCache(): void {
    rolloutMetaCache.clear();
    titleIndexCache.clear();
    localDetailCache.clear();
}

export async function localHistory(home: string, limit = 200, acceptsDirectory?: (cwd: string) => boolean): Promise<CodexSession[]> {
    const maxFiles = acceptsDirectory
        ? Math.min(Math.max(limit * 6, 120), 320)
        : Math.min(Math.max(limit * 3, 36), 96);
    const [files, titles] = await Promise.all([filesIn(join(home, 'sessions'), 4, maxFiles), titlesAt(home)]);
    const sessions = new Map<string, CodexSession>();
    let scanned = 0;
    for (const file of files) {
        if (file.endsWith('.zst')) continue;
        const cached = rolloutMetaCache.get(file);
        if (cached?.meta && acceptsDirectory && !acceptsDirectory(cached.meta.cwd)) continue;
        if (++scanned % 8 === 0) await new Promise(resolve => setTimeout(resolve, 0));
        try {
            const info = await stat(file);
            let metaEntry: { id: string; cwd: string; firstPrompt?: string; mtimeMs: number } | undefined;
            if (cached && cached.mtimeMs === info.mtimeMs) {
                if (!cached.meta) continue;
                metaEntry = { ...cached.meta, mtimeMs: info.mtimeMs };
            } else if (cached?.meta && cached.meta.firstPrompt) {
                cached.mtimeMs = info.mtimeMs;
                metaEntry = { ...cached.meta, mtimeMs: info.mtimeMs };
            } else {
                const rawLines = await readSlice(file, 24 * 1024);
                const first = json(rawLines[0] ?? '');
                const meta = (first?.type === 'session_meta' ? first : rawLines.slice(0, 6).map(json).find(line => line?.type === 'session_meta'))?.payload;
                const id = string(meta?.id);
                const cwd = string(meta?.cwd);
                if (!sessionIdPattern.test(id) || !cwd || (meta.source && typeof meta.source !== 'string')) {
                    lruSet(rolloutMetaCache, file, { mtimeMs: info.mtimeMs, meta: null }, 512);
                    continue;
                }
                let firstPrompt: string | undefined;
                for (const raw of rawLines) {
                    const parsed = json(raw);
                    const text = parsed && userText(parsed);
                    if (text) { firstPrompt = clip(text); break; }
                }
                const stored = { id, cwd, firstPrompt };
                lruSet(rolloutMetaCache, file, { mtimeMs: info.mtimeMs, meta: stored }, 512);
                metaEntry = { ...stored, mtimeMs: info.mtimeMs };
            }
            if (acceptsDirectory && !acceptsDirectory(metaEntry.cwd)) continue;
            const indexedTitle = titles.get(metaEntry.id.toLowerCase());
            const title = indexedTitle || metaEntry.firstPrompt || metaEntry.cwd.split(/[\\/]/).filter(Boolean).pop() || 'Codex 会话';
            const previous = sessions.get(metaEntry.id);
            if (!previous || previous.updatedAt < metaEntry.mtimeMs) {
                sessions.set(metaEntry.id, { id: metaEntry.id, cwd: metaEntry.cwd, title, hasTitle: Boolean(indexedTitle), updatedAt: metaEntry.mtimeMs, file });
            }
            if (acceptsDirectory && sessions.size >= limit) break;
        } catch { /* A rotation may remove a file during a refresh. */ }
    }
    return [...sessions.values()].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, limit);
}

function parseCodexPool(snapshot: Json | undefined, fallbackId = 'codex', updatedAt?: number): QuotaPool | undefined {
    if (!snapshot) return;
    const rawId = string(snapshot.limitId ?? snapshot.limit_id) || fallbackId;
    const pool: QuotaPool = {
        id: rawId,
        label: rawId === 'codex' ? 'Codex' : rawId,
        ...(updatedAt && Number.isFinite(updatedAt) ? { updatedAt } : {}),
    };
    for (const window of [snapshot.primary, snapshot.secondary]) {
        const used = window?.usedPercent ?? window?.used_percent;
        if (typeof used !== 'number' || !Number.isFinite(used)) continue;
        const duration = window.windowDurationMins ?? window.windowMinutes ?? window.window_minutes;
        const reset = window.resetsAt ?? window.resets_at;
        const remaining = Math.round(Math.min(100, Math.max(0, 100 - used)) * 10) / 10;
        const rawResetsAt = typeof reset === 'number' && reset > 0 ? reset * 1000 : undefined;
        const resetsAt = rawResetsAt && remaining === 100 && updatedAt && rawResetsAt <= updatedAt ? undefined : rawResetsAt;
        const value: QuotaWindow = { remaining, resetsAt };
        if (duration === 300) pool.fiveHour = value;
        else if (duration === 10080) pool.weekly = value;
    }
    return pool.fiveHour || pool.weekly ? pool : undefined;
}

function buildCodexQuota(pools: QuotaPool[], fallbackUpdatedAt: number, source: Quota['source'], authoritativePools = false): Quota | undefined {
    if (!pools.length) return;
    const cloned = pools.map(item => ({ ...item, active: false }));
    cloned.sort((a, b) => (a.id === 'codex' ? -1 : b.id === 'codex' ? 1 : a.id.localeCompare(b.id)));
    const primary = cloned.find(item => item.id === 'codex') ?? cloned[0];
    primary.active = true;
    const updatedAt = cloned.reduce((max, item) => Math.max(max, item.updatedAt ?? 0), fallbackUpdatedAt);
    return {
        fiveHour: primary.fiveHour,
        weekly: primary.weekly,
        activePool: primary.id,
        pools: cloned,
        ...(authoritativePools ? { authoritativePools: true } : {}),
        updatedAt,
        source,
    };
}

export function isCodexWindowFresh(quota: Quota | undefined, window: QuotaWindow, key: 'fiveHour' | 'weekly', now = Date.now()): boolean {
    const spanMs = (key === 'fiveHour' ? 5 : 168) * 3600000;
    const fallbackExpiry = (quota?.updatedAt ?? 0) + spanMs;
    if (window.remaining === 100) return fallbackExpiry > now;
    const expiry = window.resetsAt ?? fallbackExpiry;
    return expiry > now;
}

export function hasStaleActiveCodexWindow(quota?: Quota, now = Date.now()): boolean {
    if (!quota) return false;
    if (quota.fiveHour || quota.weekly) {
        if (quota.fiveHour && !isCodexWindowFresh(quota, quota.fiveHour, 'fiveHour', now)) return true;
        if (quota.weekly && !isCodexWindowFresh(quota, quota.weekly, 'weekly', now)) return true;
        return false;
    }
    const active = quota.pools?.find(pool => pool.active);
    if (!active) return false;
    if (active.fiveHour && !isCodexWindowFresh(quota, active.fiveHour, 'fiveHour', now)) return true;
    if (active.weekly && !isCodexWindowFresh(quota, active.weekly, 'weekly', now)) return true;
    return false;
}

export function hasStaleCodexWindow(quota?: Quota, now = Date.now()): boolean {
    if (!quota) return false;
    if (quota.fiveHour && !isCodexWindowFresh(quota, quota.fiveHour, 'fiveHour', now)) return true;
    if (quota.weekly && !isCodexWindowFresh(quota, quota.weekly, 'weekly', now)) return true;
    for (const pool of quota.pools ?? []) {
        if (pool.fiveHour && !isCodexWindowFresh(quota, pool.fiveHour, 'fiveHour', now)) return true;
        if (pool.weekly && !isCodexWindowFresh(quota, pool.weekly, 'weekly', now)) return true;
    }
    return false;
}

function mergeQuotaAccountInfo(primary?: QuotaAccount, fallback?: QuotaAccount): QuotaAccount | undefined {
    if (!primary) return fallback;
    if (!fallback) return primary;
    const email = primary.email ?? fallback.email;
    const plan = primary.plan ?? fallback.plan;
    const workspace = primary.workspace ?? fallback.workspace;
    const creditsBalance = primary.creditsBalance ?? fallback.creditsBalance;
    if (!email && !plan && !workspace && !creditsBalance) return undefined;
    return {
        ...(email ? { email } : {}),
        ...(plan ? { plan } : {}),
        ...(workspace ? { workspace } : {}),
        ...(creditsBalance ? { creditsBalance } : {}),
    };
}

export function mergeCodexQuotas(...candidates: (Quota | undefined)[]): Quota | undefined {
    const valid = candidates.filter((item): item is Quota => Boolean(item && Number.isFinite(item.updatedAt)));
    if (!valid.length) return undefined;
    const sorted = [...valid].sort((a, b) => a.updatedAt - b.updatedAt);
    const newest = sorted[sorted.length - 1];
    let bestAccount: QuotaAccount | undefined;
    for (let i = sorted.length - 1; i >= 0; i--) {
        bestAccount = mergeQuotaAccountInfo(bestAccount, sorted[i].account);
    }
    // Replace the full pool list when a live Codex RPC snapshot explicitly carries an authoritative rateLimitsByLimitId map.
    if (newest.source === 'codex' && newest.authoritativePools && (newest.pools?.length ?? 0) > 0) {
        const account = mergeQuotaAccountInfo(newest.account, bestAccount);
        return account ? { ...newest, account } : newest;
    }
    const poolsById = new Map<string, { pool: QuotaPool; updatedAt: number; source: Quota['source'] }>();
    for (const candidate of sorted) {
        const list: QuotaPool[] = candidate.pools?.length
            ? candidate.pools
            : (candidate.fiveHour || candidate.weekly
                ? [{ id: candidate.activePool ?? 'codex', label: (candidate.activePool ?? 'codex') === 'codex' ? 'Codex' : candidate.activePool!, fiveHour: candidate.fiveHour, weekly: candidate.weekly, updatedAt: candidate.updatedAt }]
                : []);
        for (const pool of list) {
            const poolAt = pool.updatedAt ?? candidate.updatedAt;
            const prev = poolsById.get(pool.id);
            if (!prev || poolAt > prev.updatedAt || (poolAt === prev.updatedAt && candidate.source === 'codex')) {
                poolsById.set(pool.id, { pool: { ...pool, updatedAt: poolAt }, updatedAt: poolAt, source: candidate.source });
            }
        }
    }
    if (!poolsById.size) return newest;
    const entries = [...poolsById.values()];
    const primaryEntry = entries.find(item => item.pool.id === 'codex')
        ?? entries.sort((a, b) => a.pool.id.localeCompare(b.pool.id))[0];
    const merged = buildCodexQuota(
        entries.map(item => item.pool),
        newest.updatedAt,
        primaryEntry.source,
    );
    return merged && bestAccount ? { ...merged, account: bestAccount } : merged;
}

export function quotaFrom(snapshot: Json | undefined, updatedAt: number, source: Quota['source']): Quota | undefined {
    if (!snapshot || !updatedAt || !Number.isFinite(updatedAt)) return;
    const pool = parseCodexPool(snapshot, 'codex', updatedAt);
    if (!pool) return;
    return buildCodexQuota([pool], updatedAt, source, false);
}

export function quotasFromLimits(limits: Json | undefined, updatedAt: number, source: Quota['source']): Quota | undefined {
    if (!limits || !updatedAt || !Number.isFinite(updatedAt)) return;
    const map = limits.rateLimitsByLimitId && typeof limits.rateLimitsByLimitId === 'object'
        ? limits.rateLimitsByLimitId as Record<string, Json>
        : undefined;
    const pools: QuotaPool[] = [];
    let authoritative = false;
    if (map) {
        const entries = Object.entries(map);
        if (entries.length) authoritative = true;
        for (const [key, item] of entries) {
            const parsed = parseCodexPool(item, key, updatedAt);
            if (parsed) pools.push(parsed);
        }
    }
    if (!pools.length && limits.rateLimits) {
        authoritative = false;
        const parsed = parseCodexPool(limits.rateLimits, 'codex', updatedAt);
        if (parsed) pools.push(parsed);
    }
    return buildCodexQuota(pools, updatedAt, source, authoritative);
}

export async function localDetails(file: string): Promise<SessionDetails> {
    const result: SessionDetails = {};
    const poolsById = new Map<string, { pool: QuotaPool; updatedAt: number }>();
    try {
        const info = await stat(file);
        const ino = Number(info.ino ?? 0);
        const cached = localDetailCache.get(file);
        if (cached && cached.mtimeMs === info.mtimeMs && cached.size === info.size && cached.ino === ino) {
            return { ...cached.detail };
        }
        let eventPromptCount = 0;
        let responsePromptCount = 0;
        let stepStartAt: number | undefined;
        let lastToolOutputAt = 0;
        let sawTokenUsageRecord = false;
        const sliceLimit = 512 * 1024;
        for (const text of await readSlice(file, sliceLimit, true)) {
            const line = json(text);
            if (!line) continue;
            const at = Date.parse(line.timestamp);
            if (Number.isFinite(at)) result.updatedAt = Math.max(result.updatedAt ?? 0, at);
            const message = userText(line);
            if (message) {
                result.summary = clip(message);
                if (line.type === 'event_msg') eventPromptCount++;
                else responsePromptCount++;
                if (Number.isFinite(at)) stepStartAt = at;
            }
            const data = line.payload;
            if (line.type === 'turn_context') {
                result.model = string(data?.model) || result.model;
                result.effort = string(data?.effort) || result.effort;
                if (Number.isFinite(at)) stepStartAt = at;
            }
            if (line.type === 'event_msg' && (data?.type === 'task_started' || data?.type === 'user_message')) {
                if (Number.isFinite(at)) stepStartAt = at;
            }
            if (line.type === 'response_item' && (data?.type === 'function_call_output' || data?.type === 'custom_tool_call_output')) {
                if (Number.isFinite(at)) {
                    stepStartAt = at;
                    lastToolOutputAt = at;
                }
            }
            if (line.type === 'token_usage_record') {
                sawTokenUsageRecord = true;
                const recOut = typeof data?.usage?.output_tokens === 'number' && Number.isFinite(data.usage.output_tokens)
                    ? data.usage.output_tokens : 0;
                if (recOut >= 1 && stepStartAt !== undefined && Number.isFinite(at)) {
                    const durationMs = at - stepStartAt;
                    if (durationMs >= 500 && durationMs <= 1_800_000) {
                        const tps = roundThroughput((recOut * 1000) / durationMs);
                        if (tps !== undefined) {
                            result.throughput = { tps, mode: 'step', updatedAt: at, outputTokens: recOut, durationMs };
                        }
                    }
                }
                if (Number.isFinite(at)) stepStartAt = at;
            }
            if (line.type === 'error' || (line.type === 'event_msg' && (data?.type === 'error' || (data?.type === 'turn_aborted' && data?.reason === 'error')))) {
                result.hasError = !isAbortMessage(data?.message ?? line.message);
            } else if (line.type === 'response_item' || (line.type === 'event_msg' && (data?.type === 'user_message' || data?.type === 'task_started' || data?.type === 'agent_message' || data?.type === 'task_complete' || data?.type === 'turn_aborted'))) {
                result.hasError = false;
            }
            if (line.type === 'event_msg' && data?.type === 'token_count') {
                const lastUsage = data.info?.last_token_usage;
                const active = lastUsage?.total_tokens;
                const size = data.info?.model_context_window;
                if (typeof active === 'number' && Number.isFinite(active) && active >= 0) {
                    const window = typeof size === 'number' && Number.isFinite(size) && size > 0 ? size : undefined;
                    const baseline = 12000;
                    const percent = window && (window <= baseline ? 100 : Math.round(Math.min(1, Math.max(0, (active - baseline) / (window - baseline))) * 100));
                    result.context = { tokens: active, window, percent };
                }
                const lastOut = typeof lastUsage?.output_tokens === 'number' && Number.isFinite(lastUsage.output_tokens)
                    ? lastUsage.output_tokens : 0;
                const isPostToolEcho = Number.isFinite(at) && lastToolOutputAt > 0 && at - lastToolOutputAt < 500;
                if (!sawTokenUsageRecord && !isPostToolEcho && lastOut >= 1 && stepStartAt !== undefined && Number.isFinite(at)) {
                    const durationMs = at - stepStartAt;
                    if (durationMs >= 500 && durationMs <= 1_800_000) {
                        const tps = roundThroughput((lastOut * 1000) / durationMs);
                        if (tps !== undefined) {
                            result.throughput = { tps, mode: 'step', updatedAt: at, outputTokens: lastOut, durationMs };
                        }
                    }
                }
                if (Number.isFinite(at) && !isPostToolEcho) stepStartAt = at;
                const totalUsage = data.info?.total_token_usage;
                const tokens = totalUsage?.total_tokens;
                if (typeof tokens === 'number' && Number.isFinite(tokens)) {
                    result.tokens = tokens;
                    result.localUsage = true;
                    result.liveUsage = {
                        inputTokens: typeof totalUsage.input_tokens === 'number' ? totalUsage.input_tokens : undefined,
                        cachedInputTokens: typeof totalUsage.cached_input_tokens === 'number' ? totalUsage.cached_input_tokens : undefined,
                        outputTokens: typeof totalUsage.output_tokens === 'number' ? totalUsage.output_tokens : undefined,
                        reasoningOutputTokens: typeof totalUsage.reasoning_output_tokens === 'number' ? totalUsage.reasoning_output_tokens : undefined,
                        totalTokens: tokens,
                    };
                }
                const rateLimits = data.rate_limits;
                const parsedQuota = rateLimits ? quotaFrom(rateLimits, Date.parse(line.timestamp), 'local') : undefined;
                if (parsedQuota?.pools?.length) {
                    for (const pool of parsedQuota.pools) {
                        const poolAt = pool.updatedAt ?? parsedQuota.updatedAt;
                        const prev = poolsById.get(pool.id);
                        if (!prev || poolAt >= prev.updatedAt) {
                            poolsById.set(pool.id, { pool: { ...pool, updatedAt: poolAt }, updatedAt: poolAt });
                        }
                    }
                }
            }
        }
        const countedPrompts = info.size > sliceLimit
            ? await countLocalPrompts(file)
            : (eventPromptCount || responsePromptCount);
        if (countedPrompts > 0) result.promptCount = countedPrompts;
        if (poolsById.size) {
            result.quota = buildCodexQuota(
                [...poolsById.values()].map(item => item.pool),
                0,
                'local',
            );
        }
        lruSet(localDetailCache, file, { mtimeMs: info.mtimeMs, size: info.size, ino, detail: result }, 128);
    } catch { /* Missing or temporarily unreadable rollout. */ }
    return { ...result };
}

export async function localQuota(home: string): Promise<Quota | undefined> {
    const files = (await filesIn(join(home, 'sessions'), 4, 12)).filter(file => !file.endsWith('.zst'));
    const snapshots = await Promise.all(files.map(localDetails));
    return mergeCodexQuotas(...snapshots.map(item => item.quota));
}

export class LocalUsage {
    private cache = new Map<string, { mtime: number; size: number; session: string; entries: UsageEntry[] }>();

    async session(file: string): Promise<UsageEntry[]> {
        return (await this.load(file, 0))?.entries ?? [];
    }

    async report(home: string, now = new Date()): Promise<UsageReport> {
        const week = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        week.setDate(week.getDate() - (week.getDay() + 6) % 7);
        const start = new Date(week);
        start.setDate(start.getDate() - 25 * 7);
        const days = new Map<string, UsageDay>();
        for (const day = new Date(start); +day <= +now; day.setDate(day.getDate() + 1)) {
            const date = this.dateKey(day);
            days.set(date, { date, requests: 0 });
        }
        const files = (await Promise.all([filesIn(join(home, 'sessions'), 4), filesIn(join(home, 'archived_sessions'), 1)])).flat();
        const rows = new Map<string, UsageRow>();
        const sessions = new Set<string>();
        for (const file of files) {
            const item = await this.load(file, +start);
            if (!item || sessions.has(item.session)) continue;
            sessions.add(item.session);
            const counted = new Set<string>();
            for (const entry of item.entries) {
                const day = days.get(this.dateKey(new Date(entry.date)));
                if (!day || entry.date > +now) continue;
                day.requests += 1;
                if (entry.date < +week) continue;
                const row = rows.get(entry.model) ?? { model: entry.model, requests: 0, sessions: 0, input: 0, output: 0, cached: 0 };
                if (!counted.has(entry.model)) row.sessions += 1;
                counted.add(entry.model);
                row.requests += 1;
                row.input += entry.input;
                row.output += entry.output;
                row.cached += entry.cached;
                rows.set(entry.model, row);
            }
        }
        return { rows: [...rows.values()].sort((a, b) => b.input + b.output + b.cached - a.input - a.output - a.cached), days: [...days.values()] };
    }

    private dateKey(date: Date): string {
        return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(value => String(value).padStart(2, '0')).join('-');
    }

    private async load(file: string, start: number) {
        try {
            const { mtimeMs, size } = await stat(file);
            if (mtimeMs < start) return;
            const cached = this.cache.get(file);
            if (cached?.mtime === mtimeMs && cached.size === size) return cached;
            let model = '未知模型';
            let session = file.match(/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}(?=\.jsonl)/i)?.[0] ?? file;
            let lastTotal = -1;
            const entries: UsageEntry[] = [];
            if (file.endsWith('.zst') && !zlib.createZstdDecompress) return;
            const reader = createReadStream(file);
            const input = file.endsWith('.zst') ? reader.pipe(zlib.createZstdDecompress()) : reader;
            if (input !== reader) reader.on('error', error => input.destroy(error));
            try {
                for await (const text of createInterface({ input, crlfDelay: Infinity })) {
                    const event = json(text);
                    if (!event) continue;
                    const payload = event.payload;
                    if (event.type === 'session_meta' && sessionIdPattern.test(string(payload?.id))) session = payload.id;
                    if (event.type === 'turn_context' && string(payload?.model)) model = payload.model;
                    if (event.type !== 'event_msg' || payload?.type !== 'token_count') continue;
                    const totals = payload.info?.total_token_usage?.total_tokens;
                    const usage = payload.info?.last_token_usage;
                    const date = Date.parse(event.timestamp);
                    if (!usage || !Number.isFinite(totals) || totals === lastTotal || !Number.isFinite(date)) continue;
                    lastTotal = totals;
                    const input = number(usage.input_tokens);
                    const cached = Math.min(input, number(usage.cached_input_tokens));
                    entries.push({ date, model, input: input - cached, cached, output: number(usage.output_tokens) });
                }
            } finally { reader.destroy(); }
            const result = { mtime: mtimeMs, size, session, entries };
            lruSet(this.cache, file, result, 128);
            return result;
        } catch { return undefined; }
    }
}
