import { Injectable } from '@angular/core';
import { randomUUID } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { join, posix, win32 } from 'node:path';
import { defaultCodexHome, ensureCodexHome, localReadPath } from './commands';
import { clearLocalHistoryCache, clip, codexPrompt, findRollout, hasStaleCodexWindow, localDetails, localHistory, localPrompts, localQuota, LocalUsage, mergeCodexQuotas, quotaFrom, quotasFromLimits, sessionIdPattern, sessionTitleAt } from './codex-data';
import type { CodexSession, Quota, SessionDetails, SessionPrompt, UsageReport } from './codex-data';
import type { CliSession } from './cli-history';
import { codexRead, codexReadDetailed } from './codex-rpc';
import { t } from './i18n';

interface Account { id: string; name: string; directory: string; distro?: string; }
export interface CodexScope extends Account { key: string; home: string; }
export interface HistoryEntry extends CodexSession { scope: CodexScope; cli?: CliSession; }
export interface AccountUsage extends UsageReport { scope: CodexScope; }
export interface CodexRefreshResult {
    ok: boolean;
    quota?: Quota;
    reason?: 'timeout' | 'network' | 'empty';
}
type Reply = Record<string, any>;

const accountsKey = 'tabby-oneai.codex.accounts.v1';
const preferredKey = 'tabby-oneai.codex.preferred.v1';
export const defaultAccount = 'default';
export const codexTitleOption = 'tui.terminal_title=["session-id","status","spinner"]';
export const isCodex = (executable: string) => /^(?:codex|codex\.exe|codex\.cmd|codex\.ps1)$/i.test(executable);

function stored<T>(key: string, fallback: T): T {
    try { return JSON.parse(localStorage.getItem(key) ?? 'null') ?? fallback; }
    catch { return fallback; }
}

function cleanWindowsPath(value: string): string {
    return value.replace(/^\\\\\?\\/, '');
}

export function equalPath(left: string, right: string, distro?: string): boolean {
    return distro ? posix.resolve(left) === posix.resolve(right)
        : win32.resolve(cleanWindowsPath(left)).toLowerCase() === win32.resolve(cleanWindowsPath(right)).toLowerCase();
}

export function withinProject(cwd: string, root: string, distro?: string): boolean {
    const path = distro ? posix : win32;
    const cleanCwd = distro ? cwd : cleanWindowsPath(cwd);
    const cleanRoot = distro ? root : cleanWindowsPath(root);
    if (!path.isAbsolute(cleanCwd) || !path.isAbsolute(cleanRoot)) return false;
    if (equalPath(cleanCwd, cleanRoot, distro)) return true;
    const relative = distro
        ? posix.relative(posix.resolve(cleanRoot), posix.resolve(cleanCwd))
        : win32.relative(win32.resolve(cleanRoot).toLowerCase(), win32.resolve(cleanCwd).toLowerCase());
    return Boolean(relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative));
}

export type CodexActivity = 'ready' | 'working' | 'confirm' | 'error';

export function codexTerminalTitle(text: string): { id?: string; activity?: CodexActivity } {
    const value = text.trim();
    const id = value.match(/(?:^|[|·]\s*)([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{4,12})(?:…|\.\.\.)?(?=\s|$)/i)?.[1].toLowerCase();
    if (/^(?:●\s*)?\[[ !.]+\]\s+(?:Action|Approval|Input|Confirmation)\s+Required\b/i.test(value)
        || /\b(?:Action Required|Approval Required|Input Required|Confirmation Required|Waiting for (?:approval|confirmation|input|answers?))\b/i.test(value)) {
        return { id, activity: 'confirm' };
    }
    const state = value.match(/(?:^|\s)(Ready|Working|Thinking|Waiting|Error|Failed)(?=\s|$)/i)?.[1].toLowerCase();
    const activity = state === 'ready' ? 'ready'
        : state === 'error' || state === 'failed' ? 'error'
        : state === 'working' || state === 'thinking' || state === 'waiting' ? 'working' : undefined;
    return { id, activity };
}

function asSession(value: any): CodexSession | undefined {
    if (!value || !sessionIdPattern.test(value.id) || typeof value.cwd !== 'string' || !value.cwd || value.ephemeral || value.parentThreadId) return;
    const updatedAt = Number(value.updatedAt ?? value.createdAt) * 1000;
    if (!Number.isFinite(updatedAt)) return;
    const named = clip(value.name);
    return {
        id: value.id,
        cwd: value.cwd,
        title: named || clip(value.preview) || t('Codex 会话', 'Codex Session'),
        hasTitle: Boolean(named),
        updatedAt,
        model: clip(value.model) || undefined,
        effort: clip(value.reasoningEffort) || undefined,
    };
}

@Injectable()
export class CodexService {
    accounts: Account[] = stored(accountsKey, []);
    private readonly defaults = new Map<string, Promise<string>>();
    private readonly readPaths = new Map<string, Promise<string>>();
    private readonly recent = new Map<string, { time: number; promise: Promise<CodexSession[]> }>();
    private readonly sessionFiles = new Map<string, string>();
    private readonly nativeHistoryCache = new Map<string, { time: number; sessions: CodexSession[] }>();
    private readonly nativeHistoryPending = new Map<string, Promise<CodexSession[]>>();
    private cacheGen = 0;
    private readonly accountQuota = new Map<string, { checked: number; quota?: Quota }>();
    private readonly accountProfile = new Map<string, { checked: number; info?: Quota['account'] }>();
    private readonly accountProfilePending = new Map<string, Promise<Quota['account'] | undefined>>();
    private readonly refreshPending = new Map<string, Promise<CodexRefreshResult>>();
    private readonly serverUsage = new Map<string, number>();
    private readonly serverSummary = new Map<string, { time: number; value: SessionDetails }>();
    private readonly usage = new LocalUsage();

    private lruSet<K, V>(map: Map<K, V>, key: K, value: V, max: number): void {
        if (map.has(key)) map.delete(key);
        else if (map.size >= max) map.delete(map.keys().next().value!);
        map.set(key, value);
    }

    preferred(distro?: string): string {
        const id = stored<Record<string, string>>(preferredKey, {})[distro ?? ''];
        return this.accounts.some(account => account.id === id && account.distro === distro) ? id : defaultAccount;
    }

    setPreferred(scope: CodexScope): void {
        const data = stored<Record<string, string>>(preferredKey, {});
        localStorage.setItem(preferredKey, JSON.stringify({ ...data, [scope.distro ?? '']: scope.id }));
    }

    reloadDefault(distro?: string): void { this.defaults.delete(distro ?? ''); }

    clearHistoryCache(distro?: string): void {
        clearLocalHistoryCache();
        this.cacheGen++;
        this.defaults.delete(distro ?? '');
        const prefix = `${distro ?? 'windows'}|`;
        const matchesDistro = (key: string) => (!distro ? !key.includes('|') || key.startsWith(prefix) : key.startsWith(prefix) || key.includes(distro));
        for (const key of [...this.recent.keys()]) {
            if (matchesDistro(key)) this.recent.delete(key);
        }
        for (const key of [...this.nativeHistoryCache.keys()]) {
            if (matchesDistro(key)) this.nativeHistoryCache.delete(key);
        }
        for (const key of [...this.nativeHistoryPending.keys()]) {
            if (matchesDistro(key)) this.nativeHistoryPending.delete(key);
        }
        for (const key of [...this.sessionFiles.keys()]) {
            if (matchesDistro(key)) this.sessionFiles.delete(key);
        }
    }

    async scope(distro?: string, accountId = defaultAccount): Promise<CodexScope> {
        let account: Account;
        if (accountId === defaultAccount) {
            const key = distro ?? '';
            let value = this.defaults.get(key);
            if (!value) {
                value = defaultCodexHome(distro).catch(error => { this.defaults.delete(key); throw error; });
                this.defaults.set(key, value);
            }
            account = { id: defaultAccount, name: t('默认账号', 'Default account'), directory: await value, distro };
        } else {
            const found = this.accounts.find(item => item.id === accountId && item.distro === distro);
            if (!found) throw new Error(t('原 Codex 目录配置不存在，请在「CLI 环境与目录」中检查。', 'Original Codex directory config not found. Check CLI Environments.'));
            account = found;
        }
        return this.withPath(account);
    }

    async scopes(distros: (string | undefined)[]): Promise<CodexScope[]> {
        const result = await Promise.all([...new Set([...distros, ...this.accounts.map(item => item.distro)])].map(async distro => {
            const extras = await Promise.all(this.accounts.filter(item => item.distro === distro).map(item => this.withPath(item)));
            try { return [await this.scope(distro), ...extras]; }
            catch { return extras; }
        }));
        return result.flat();
    }

    async addAccount(name: string, directory: string, distro?: string): Promise<void> {
        const paths = distro ? posix : win32;
        if (!name || !paths.isAbsolute(directory)) throw new Error(t('请填写名称和当前运行环境的绝对路径。', 'Please enter a name and an absolute path for this environment.'));
        const resolved = paths.resolve(directory);
        const own = await this.scope(distro);
        const accounts = stored<Account[]>(accountsKey, []);
        if ([own, ...accounts].some(account => account.distro === distro && equalPath(account.directory, resolved, distro))) {
            throw new Error(t('该目录已用于当前环境的 Codex 账号。', 'This directory is already configured for a Codex account in this environment.'));
        }
        await ensureCodexHome(resolved, distro);
        const latest = stored<Account[]>(accountsKey, []);
        if (latest.some(account => account.distro === distro && equalPath(account.directory, resolved, distro))) return;
        this.accounts = [...latest, { id: randomUUID(), name, directory: resolved, distro }];
        localStorage.setItem(accountsKey, JSON.stringify(this.accounts));
    }

    async history(scope: CodexScope, cwd?: string, limit = 200, includeSubdirectories = false): Promise<HistoryEntry[]> {
        const acceptsDirectory = cwd ? (path: string) => includeSubdirectories ? withinProject(path, cwd, scope.distro) : equalPath(path, cwd, scope.distro) : undefined;
        const [local, native] = await Promise.all([
            localHistory(scope.home, limit, acceptsDirectory),
            this.nativeHistory(scope, cwd, includeSubdirectories),
        ]);
        const sessions = new Map(local.map(session => [session.id.toLowerCase(), session]));
        for (const session of native) {
            if (acceptsDirectory && !acceptsDirectory(session.cwd)) continue;
            const previous = sessions.get(session.id.toLowerCase());
            const title = session.hasTitle ? session.title : (previous?.hasTitle ? previous.title : session.title);
            sessions.set(session.id.toLowerCase(), { ...previous, ...session, title, hasTitle: Boolean(session.hasTitle || previous?.hasTitle) });
        }
        return [...sessions.values()].map(session => ({ ...session, scope })).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, limit);
    }

    async report(scope: CodexScope): Promise<AccountUsage> {
        return { ...await this.usage.report(scope.home), scope };
    }

    async prompts(entry: HistoryEntry): Promise<SessionPrompt[]> {
        const file = entry.file ?? await findRollout(entry.scope.home, entry.id);
        const local = file ? await localPrompts(file) : [];
        if (local.length) return local;
        const prompts: SessionPrompt[] = [];
        let cursor: string | undefined;
        do {
            const [history] = await codexRead<Reply>(entry.scope.directory, entry.scope.distro, [
                { method: 'thread/turns/list', params: { threadId: entry.id, limit: 100, sortDirection: 'asc', itemsView: 'full', cursor } },
            ]);
            if (!Array.isArray(history?.data)) break;
            for (const turn of history.data) for (const item of Array.isArray(turn.items) ? turn.items : []) {
                if (item?.type !== 'userMessage' || !Array.isArray(item.content)) continue;
                const text = codexPrompt(item.content.filter((part: Reply) => part.type === 'text' && typeof part.text === 'string').map((part: Reply) => part.text).join('\n'));
                if (text) prompts.push({ text });
            }
            if (typeof history.nextCursor !== 'string' || history.nextCursor === cursor) break;
            cursor = history.nextCursor;
        } while (cursor);
        return prompts;
    }

    async sessionUsage(entry: HistoryEntry) {
        const file = entry.file ?? await findRollout(entry.scope.home, entry.id);
        return file ? this.usage.session(file) : [];
    }

    async match(scope: CodexScope, cwd: string, prefix: string): Promise<string | undefined> {
        const recent = await this.recentSessions(scope);
        let sessions = recent.filter(session => session.id.toLowerCase().startsWith(prefix) && equalPath(session.cwd, cwd, scope.distro));
        if (!sessions.length) {
            sessions = (await this.nativeHistory(scope, cwd)).filter(session => session.id.toLowerCase().startsWith(prefix) && equalPath(session.cwd, cwd, scope.distro));
        }
        return sessions.length === 1 ? sessions[0].id : undefined;
    }

    async details(scope: CodexScope, sessionId?: string, allowAutoRefresh = false): Promise<SessionDetails> {
        const sessionKey = sessionId ? `${scope.key}:${sessionId}` : undefined;
        let file = sessionKey ? this.sessionFiles.get(sessionKey) : undefined;
        const fromCache = Boolean(file);
        if (!file && sessionId) {
            const sessions = await this.recentSessions(scope);
            const local = sessions.find(item => item.id === sessionId);
            file = local?.file ?? await findRollout(scope.home, sessionId);
            if (file && sessionKey) this.lruSet(this.sessionFiles, sessionKey, file, 128);
        }
        let [detail, indexedTitle] = await Promise.all([
            file ? localDetails(file) : Promise.resolve({} as SessionDetails),
            sessionId ? sessionTitleAt(scope.home, sessionId) : Promise.resolve(undefined),
        ]);
        if (fromCache && file && sessionId && sessionKey && Object.keys(detail).length === 0) {
            const exists = await stat(file).then(() => true, () => false);
            if (!exists) {
                this.sessionFiles.delete(sessionKey);
                const relocated = await findRollout(scope.home, sessionId);
                if (relocated) {
                    this.lruSet(this.sessionFiles, sessionKey, relocated, 128);
                    detail = await localDetails(relocated);
                }
            }
        }
        if (indexedTitle) detail.title = indexedTitle;
        if (sessionId && (!detail.summary || !detail.model)) {
            const native = await this.nativeDetails(scope, sessionId);
            detail.title ??= native.title;
            detail.summary ??= native.summary;
            detail.model ??= native.model;
            detail.effort ??= native.effort;
        }
        if (sessionId) detail.tokens ??= this.serverUsage.get(`${scope.key}:${sessionId}`);
        detail.quota = await this.quota(scope, detail.quota, allowAutoRefresh);
        return detail;
    }

    private extractAccountInfo(accountReply: Reply | undefined, limitsReply?: Reply): Quota['account'] | undefined {
        const acct = accountReply?.account;
        const email = typeof acct?.email === 'string' && acct.email.trim() ? acct.email.trim().slice(0, 120) : undefined;
        const rawPlan = typeof acct?.planType === 'string' && acct.planType.trim()
            ? acct.planType.trim()
            : (typeof limitsReply?.rateLimits?.planType === 'string' && limitsReply.rateLimits.planType.trim()
                ? limitsReply.rateLimits.planType.trim()
                : undefined);
        const plan = rawPlan ? (rawPlan.charAt(0).toUpperCase() + rawPlan.slice(1)).slice(0, 32) : undefined;
        const workspace = typeof acct?.workspaceName === 'string' && acct.workspaceName.trim() ? acct.workspaceName.trim().slice(0, 80) : undefined;
        const credits = limitsReply?.rateLimits?.credits;
        const creditsBalance = credits?.hasCredits
            ? (credits.unlimited ? 'Unlimited' : (typeof credits.balance === 'string' || typeof credits.balance === 'number' ? String(credits.balance).trim() : undefined))
            : undefined;
        if (!email && !plan && !workspace && !creditsBalance) return undefined;
        return {
            ...(email ? { email } : {}),
            ...(plan ? { plan } : {}),
            ...(workspace ? { workspace } : {}),
            ...(creditsBalance ? { creditsBalance } : {}),
        };
    }

    cachedQuota(scopeKey: string): Quota | undefined {
        return this.accountQuota.get(scopeKey)?.quota;
    }

    hasPendingRefresh(scopeKey: string): boolean {
        return this.refreshPending.has(scopeKey);
    }

    private ensureAccountProfile(scope: CodexScope): Promise<Quota['account'] | undefined> {
        const cached = this.accountProfile.get(scope.key);
        const ttl = cached?.info ? 600_000 : 60_000;
        if (cached && Date.now() - cached.checked < ttl) return Promise.resolve(cached.info);
        let pending = this.accountProfilePending.get(scope.key);
        if (!pending) {
            pending = codexRead<Reply>(scope.directory, scope.distro, [
                { method: 'account/read', params: { refreshToken: false } },
            ], { timeoutMs: 20_000 }).then(([acct]) => {
                const freshInfo = this.extractAccountInfo(acct);
                const info = freshInfo || cached?.info ? { ...cached?.info, ...freshInfo } : undefined;
                this.accountProfile.set(scope.key, { checked: Date.now(), info });
                if (info) {
                    const cachedQuota = this.accountQuota.get(scope.key);
                    if (cachedQuota?.quota) {
                        cachedQuota.quota = {
                            ...cachedQuota.quota,
                            account: { ...cachedQuota.quota.account, ...info },
                        };
                    }
                }
                return info;
            }).catch(() => {
                this.accountProfile.set(scope.key, { checked: Date.now(), info: cached?.info });
                return cached?.info;
            }).finally(() => {
                if (this.accountProfilePending.get(scope.key) === pending) {
                    this.accountProfilePending.delete(scope.key);
                }
            });
            this.accountProfilePending.set(scope.key, pending);
        }
        return pending;
    }

    private refreshSessionUsage(scope: CodexScope, sessionId: string): void {
        void codexRead<Reply>(scope.directory, scope.distro, [
            { method: 'account/usage/read', params: { threadId: sessionId } },
        ], { timeoutMs: 12_000 }).then(([usage]) => {
            const thread = usage?.threadUsage;
            if (thread?.threadId === sessionId && Array.isArray(thread.groups)) {
                const values = thread.groups.map((group: Reply) => group.totalTokens);
                if (values.length && values.every((value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0)) {
                    this.lruSet(this.serverUsage, `${scope.key}:${sessionId}`, values.reduce((total: number, value: number) => total + value, 0), 128);
                }
            }
        }).catch(() => undefined);
    }

    async refresh(scope: CodexScope, sessionId?: string): Promise<CodexRefreshResult> {
        if (sessionId) this.refreshSessionUsage(scope, sessionId);
        const inflight = this.refreshPending.get(scope.key);
        if (inflight) return inflight;
        const request = (async (): Promise<CodexRefreshResult> => {
            const startedAt = Date.now();
            let [outcome] = await codexReadDetailed<Reply>(scope.directory, scope.distro, [
                { method: 'account/rateLimits/read' },
            ], { timeoutMs: 25_000 });
            if (!outcome?.result && !outcome?.timedOut && Date.now() - startedAt < 12_000) {
                [outcome] = await codexReadDetailed<Reply>(scope.directory, scope.distro, [
                    { method: 'account/rateLimits/read' },
                ], { timeoutMs: 15_000 });
            }
            const limits = outcome?.result;
            const cachedProfile = this.accountProfile.get(scope.key)?.info;
            const limitsAccount = this.extractAccountInfo(undefined, limits);
            const accountInfo = cachedProfile || limitsAccount
                ? { ...cachedProfile, ...limitsAccount }
                : undefined;
            if (accountInfo) this.accountProfile.set(scope.key, { checked: Date.now(), info: accountInfo });
            if (!accountInfo?.email) void this.ensureAccountProfile(scope).catch(() => undefined);
            const now = Date.now();
            const rawRefreshed = quotasFromLimits(limits, now, 'codex')
                ?? quotaFrom(limits?.rateLimitsByLimitId?.codex ?? limits?.rateLimits, now, 'codex');
            const refreshed = rawRefreshed && accountInfo ? { ...rawRefreshed, account: accountInfo } : rawRefreshed;
            if (refreshed) {
                const merged = mergeCodexQuotas(this.accountQuota.get(scope.key)?.quota, refreshed) ?? refreshed;
                this.accountQuota.set(scope.key, { checked: now, quota: merged });
                return { ok: true, quota: merged };
            }
            const reason: CodexRefreshResult['reason'] = outcome?.timedOut
                ? 'timeout'
                : outcome?.error
                    ? (/timed?\s*out/i.test(outcome.error) ? 'timeout' : 'network')
                    : 'empty';
            return { ok: false, reason };
        })().finally(() => {
            if (this.refreshPending.get(scope.key) === request) {
                this.refreshPending.delete(scope.key);
            }
        });
        this.refreshPending.set(scope.key, request);
        return request;
    }

    private async withPath(account: Account): Promise<CodexScope> {
        const directoryKey = `${account.distro ?? 'windows'}|${account.directory}`;
        let readable = this.readPaths.get(directoryKey);
        if (!readable) {
            readable = localReadPath(account.directory, account.distro);
            this.readPaths.set(directoryKey, readable);
        }
        return { ...account, key: `${account.distro ?? 'windows'}|${account.id}`, home: await readable };
    }

    private recentSessions(scope: CodexScope): Promise<CodexSession[]> {
        const cache = this.recent.get(scope.key);
        if (cache && Date.now() - cache.time < 25_000) return cache.promise;
        const promise = localHistory(scope.home, 32);
        this.recent.set(scope.key, { time: Date.now(), promise });
        return promise;
    }

    private async quota(scope: CodexScope, sessionQuota?: Quota, allowAutoRefresh = false): Promise<Quota | undefined> {
        const cached = this.accountQuota.get(scope.key);
        const now = Date.now();
        const cachedStale = hasStaleCodexWindow(cached?.quota, now);
        const cacheTtl = cachedStale ? 5_000 : 30_000;
        let quota: Quota | undefined;
        if (cached && now - cached.checked < cacheTtl) {
            quota = mergeCodexQuotas(cached.quota, sessionQuota);
            // Keep original `checked` timestamp during TTL hit so an old snapshot never renews cache age to 0.
            if (quota) {
                this.accountQuota.set(scope.key, { checked: cached.checked, quota });
            }
        } else if (sessionQuota && !hasStaleCodexWindow(sessionQuota, now) && now - sessionQuota.updatedAt < 60_000) {
            const prior = cached?.quota;
            quota = mergeCodexQuotas(prior, sessionQuota);
            this.accountQuota.set(scope.key, { checked: now, quota });
        } else {
            const local = await localQuota(scope.home);
            const prior = this.accountQuota.get(scope.key)?.quota;
            quota = mergeCodexQuotas(prior, local, sessionQuota);
            this.accountQuota.set(scope.key, { checked: now, quota });
        }
        if (quota && !quota.account?.email) {
            const profile = this.accountProfile.get(scope.key);
            if (profile?.info) {
                quota = { ...quota, account: { ...quota.account, ...profile.info } };
            } else if (allowAutoRefresh) {
                void this.ensureAccountProfile(scope).catch(() => undefined);
            }
        }
        return quota;
    }

    private async nativeHistory(scope: CodexScope, cwd?: string, includeSubdirectories = false): Promise<CodexSession[]> {
        const cacheKey = `${scope.key}|${cwd ?? '*'}|${includeSubdirectories ? '1' : '0'}`;
        const cached = this.nativeHistoryCache.get(cacheKey);
        if (cached && Date.now() - cached.time < 60_000) return cached.sessions;
        let pending = this.nativeHistoryPending.get(cacheKey);
        if (!pending) {
            const gen = this.cacheGen;
            pending = (async () => {
                try { if (!(await stat(scope.home)).isDirectory()) return []; } catch { return []; }
                const base = { limit: 100, sortKey: 'updated_at', archived: false, useStateDbOnly: true, modelProviders: [] };
                const requests = cwd && includeSubdirectories
                    ? [
                        { method: 'thread/list', params: { ...base, cwd } },
                        { method: 'thread/list', params: base },
                    ]
                    : [{ method: 'thread/list', params: { ...base, ...(cwd ? { cwd } : {}) } }];
                const replies = await codexRead<Reply>(scope.directory, scope.distro, requests);
                const sessions = new Map<string, CodexSession>();
                for (const reply of replies) {
                    if (!Array.isArray(reply?.data)) continue;
                    for (const raw of reply.data) {
                        const session = asSession(raw);
                        if (session) sessions.set(session.id.toLowerCase(), session);
                    }
                }
                const list = [...sessions.values()];
                if (this.cacheGen === gen) {
                    this.lruSet(this.nativeHistoryCache, cacheKey, { time: Date.now(), sessions: list }, 32);
                }
                return list;
            })().finally(() => {
                if (this.nativeHistoryPending.get(cacheKey) === pending) {
                    this.nativeHistoryPending.delete(cacheKey);
                }
            });
            this.nativeHistoryPending.set(cacheKey, pending);
        }
        return pending;
    }

    private async nativeDetails(scope: CodexScope, threadId: string): Promise<SessionDetails> {
        const key = `${scope.key}:${threadId}`;
        const cached = this.serverSummary.get(key);
        if (cached && Date.now() - cached.time < 120_000) return cached.value;
        const [metadata, history] = await codexRead<Reply>(scope.directory, scope.distro, [
            { method: 'thread/read', params: { threadId, includeTurns: false } },
            { method: 'thread/turns/list', params: { threadId, limit: 2, sortDirection: 'desc', itemsView: 'summary' } },
        ]);
        const thread = asSession(metadata?.thread);
        const turns = Array.isArray(history?.data) ? history.data : [];
        const user = turns.flatMap(turn => Array.isArray(turn.items) ? [...turn.items].reverse() : []).find(item => item.type === 'userMessage');
        const title = clip(metadata?.thread?.name) || undefined;
        const summary = Array.isArray(user?.content) ? clip(user.content.filter((item: Reply) => item.type === 'text').map((item: Reply) => item.text).join(' ')) : '';
        const value = { title, summary: summary || clip(metadata?.thread?.preview) || undefined, model: thread?.model, effort: thread?.effort };
        this.lruSet(this.serverSummary, key, { time: Date.now(), value }, 128);
        return value;
    }
}
