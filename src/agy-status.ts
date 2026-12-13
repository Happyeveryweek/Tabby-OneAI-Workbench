import { json } from './codex-data';
import type { LiveUsageBreakdown, Quota, QuotaPool, QuotaWindow, SessionDetails } from './codex-data';
import type { CodexActivity } from './codex';

export interface AgyStatus {
    detail: SessionDetails;
    activity?: CodexActivity;
    toolUse?: boolean;
    sessionId?: string;
    transcript?: string;
}

function count(value: unknown): number | undefined {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

export function agyModelPoolId(modelIdentity?: string): string {
    const text = (modelIdentity ?? '').trim();
    if (!text) return 'gemini';
    if (/\bargon\b/i.test(text)) return 'gemini-argon';
    if (/\b(?:gemini|hydrogen|neon)\b/i.test(text)) return 'gemini';
    if (/\b(?:claude|gpt|sonnet|opus|haiku|o1|o3|o4|3p)\b/i.test(text)) return '3p';
    return '3p';
}

export function isAgyWindowFresh(quota: Quota | undefined, window: QuotaWindow, key: 'fiveHour' | 'weekly', now = Date.now()): boolean {
    const spanMs = (key === 'fiveHour' ? 5 : 168) * 3600000;
    const fallbackExpiry = (quota?.updatedAt ?? 0) + spanMs;
    if (window.remaining === 100) return fallbackExpiry > now;
    const expiry = window.resetsAt ?? fallbackExpiry;
    return expiry > now;
}

export function hasStaleActiveAgyWindow(quota?: Quota, now = Date.now()): boolean {
    if (!quota) return false;
    if (quota.fiveHour || quota.weekly) {
        if (quota.fiveHour && !isAgyWindowFresh(quota, quota.fiveHour, 'fiveHour', now)) return true;
        if (quota.weekly && !isAgyWindowFresh(quota, quota.weekly, 'weekly', now)) return true;
        return false;
    }
    const active = quota.pools?.find(pool => pool.active);
    if (!active) return false;
    if (active.fiveHour && !isAgyWindowFresh(quota, active.fiveHour, 'fiveHour', now)) return true;
    if (active.weekly && !isAgyWindowFresh(quota, active.weekly, 'weekly', now)) return true;
    return false;
}

export function hasStaleAgyWindow(quota?: Quota, now = Date.now()): boolean {
    if (!quota) return false;
    if (quota.fiveHour && !isAgyWindowFresh(quota, quota.fiveHour, 'fiveHour', now)) return true;
    if (quota.weekly && !isAgyWindowFresh(quota, quota.weekly, 'weekly', now)) return true;
    for (const pool of quota.pools ?? []) {
        if (pool.fiveHour && !isAgyWindowFresh(quota, pool.fiveHour, 'fiveHour', now)) return true;
        if (pool.weekly && !isAgyWindowFresh(quota, pool.weekly, 'weekly', now)) return true;
    }
    return false;
}

export function agyQuotaSignature(quota?: Quota): string {
    if (!quota) return '';
    const fmt = (win?: QuotaWindow) => win ? `${win.remaining}@${win.resetsAt ?? ''}` : '';
    if (quota.pools?.length) {
        return quota.pools
            .map(pool => `${pool.id}:${fmt(pool.fiveHour)}:${fmt(pool.weekly)}`)
            .sort()
            .join('|');
    }
    return `${fmt(quota.fiveHour)}:${fmt(quota.weekly)}`;
}

function mergeQuotaAccount(primary: Quota, fallback: Quota): Quota {
    if (!fallback.account) return primary;
    if (!primary.account) return { ...primary, account: fallback.account };
    const email = primary.account.email ?? fallback.account.email;
    const plan = primary.account.plan ?? fallback.account.plan;
    const workspace = primary.account.workspace ?? fallback.account.workspace;
    const creditsBalance = primary.account.creditsBalance ?? fallback.account.creditsBalance;
    if (email === primary.account.email
        && plan === primary.account.plan
        && workspace === primary.account.workspace
        && creditsBalance === primary.account.creditsBalance) {
        return primary;
    }
    return {
        ...primary,
        account: {
            ...(email ? { email } : {}),
            ...(plan ? { plan } : {}),
            ...(workspace ? { workspace } : {}),
            ...(creditsBalance ? { creditsBalance } : {}),
        },
    };
}

export function preferAgyQuota(
    existing: Quota | undefined,
    candidate: Quota | undefined,
    now = Date.now(),
    options?: { preferCandidateOnTie?: boolean },
): Quota | undefined {
    if (!existing) return candidate;
    if (!candidate) return existing;
    const existingStale = hasStaleAgyWindow(existing, now);
    const candidateStale = hasStaleAgyWindow(candidate, now);
    if (candidateStale && !existingStale) return mergeQuotaAccount(existing, candidate);
    if (!candidateStale && existingStale) return mergeQuotaAccount(candidate, existing);
    if (options?.preferCandidateOnTie) return mergeQuotaAccount(candidate, existing);
    return candidate.updatedAt > existing.updatedAt
        ? mergeQuotaAccount(candidate, existing)
        : mergeQuotaAccount(existing, candidate);
}

function parseQuotaBucket(item: any, now: number): QuotaWindow | undefined {
    const fraction = count(item?.remaining_fraction);
    if (item?.disabled || fraction === undefined || fraction > 1) return;
    const remaining = Math.round(fraction * 1000) / 10;
    const rawSeconds = typeof item?.reset_in_seconds === 'number' && Number.isFinite(item.reset_in_seconds)
        ? item.reset_in_seconds
        : undefined;
    const reset = typeof item?.reset_time === 'string' ? Date.parse(item.reset_time) : NaN;
    if (remaining === 100) {
        const futureReset = Number.isFinite(reset) && reset > now ? reset : undefined;
        const futureSeconds = rawSeconds !== undefined && rawSeconds > 0 ? now + rawSeconds * 1000 : undefined;
        return {
            remaining,
            resetsAt: futureReset ?? futureSeconds,
        };
    }
    const resetsAt = Number.isFinite(reset)
        ? reset
        : rawSeconds !== undefined
            ? now + rawSeconds * 1000
            : undefined;
    return {
        remaining,
        resetsAt,
    };
}

function buildAgyPools(bucketMap: Record<string, any> | undefined, now: number): QuotaPool[] {
    if (!bucketMap || typeof bucketMap !== 'object') return [];
    const bucket = (id: string): QuotaWindow | undefined => parseQuotaBucket(bucketMap[id], now);
    const pools: QuotaPool[] = [];
    const gemini5h = bucket('gemini-5h');
    const geminiWeekly = bucket('gemini-weekly');
    if (gemini5h || geminiWeekly) {
        pools.push({ id: 'gemini', label: 'Gemini', fiveHour: gemini5h, weekly: geminiWeekly });
    }
    const argonWeekly = bucket('gemini-argon-wtu-weekly');
    if (argonWeekly) {
        pools.push({ id: 'gemini-argon', label: 'Gemini Argon', weekly: argonWeekly });
    }
    const thirdParty5h = bucket('3p-5h');
    const thirdPartyWeekly = bucket('3p-weekly');
    if (thirdParty5h || thirdPartyWeekly) {
        pools.push({ id: '3p', label: '3P', fiveHour: thirdParty5h, weekly: thirdPartyWeekly });
    }

    // Preserve any additional non-disabled quota pools reported by newer agy builds.
    const knownKeys = new Set(['gemini-5h', 'gemini-weekly', 'gemini-argon-wtu-weekly', '3p-5h', '3p-weekly']);
    const extraMap = new Map<string, QuotaPool>();
    for (const key of Object.keys(bucketMap)) {
        if (knownKeys.has(key)) continue;
        const item = bucketMap[key];
        const win = parseQuotaBucket(item, now);
        if (!win) continue;
        const windowHint = typeof item?.window === 'string' ? item.window.trim().toLowerCase() : '';
        const is5h = windowHint === '5h' || /-5h$/i.test(key);
        const isWeekly = windowHint === 'weekly' || /-weekly$/i.test(key);
        const baseId = key.replace(/-(?:5h|weekly)$/i, '');
        const existing = extraMap.get(baseId) ?? { id: baseId, label: baseId };
        if (is5h) existing.fiveHour = win;
        else if (isWeekly) existing.weekly = win;
        else if (!existing.fiveHour) existing.fiveHour = win;
        else existing.weekly = win;
        extraMap.set(baseId, existing);
    }
    pools.push(...extraMap.values());
    return pools;
}

function extractUsageJson(text: string): any {
    const direct = json(text);
    if (direct) return direct;
    const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    for (let i = lines.length - 1; i >= 0; i--) {
        if (!lines[i].startsWith('{')) continue;
        const parsed = json(lines[i]);
        if (parsed) return parsed;
    }
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start >= 0 && end > start) return json(text.slice(start, end + 1));
    return undefined;
}

export function parseAgyUsage(text: string, now = Date.now(), modelIdentity?: string): Quota | undefined {
    const data = extractUsageJson(text);
    if (!data || typeof data !== 'object') return undefined;
    if (typeof data.status === 'string' && data.status.toUpperCase() !== 'SUCCESS') return undefined;
    const groups = data.command?.data?.groups ?? data.data?.groups ?? data.groups;
    if (!Array.isArray(groups)) return undefined;
    const bucketMap: Record<string, any> = {};
    for (const group of groups) {
        if (!Array.isArray(group?.buckets)) continue;
        for (const item of group.buckets) {
            if (typeof item?.id === 'string' && item.id.trim()) {
                bucketMap[item.id.trim()] = item;
            }
        }
    }
    const pools = buildAgyPools(bucketMap, now);
    if (!pools.length) return undefined;
    const rawQuota: Quota = { pools, source: 'agy', updatedAt: now };
    return agyQuotaForModel(rawQuota, modelIdentity);
}

export function agyQuotaForModel(quota: Quota, modelIdentity?: string): Quota {
    const pools = quota.pools;
    if (!pools?.length) return quota;
    const preferred = agyModelPoolId(modelIdentity);
    const matched = pools.find(pool => pool.id === preferred)
        ?? (preferred === 'gemini-argon' ? pools.find(pool => pool.id === 'gemini') : undefined)
        ?? pools[0];
    const nextPools = pools.map(pool => ({ ...pool, active: pool.id === matched.id }));
    return {
        ...quota,
        fiveHour: matched.fiveHour,
        weekly: matched.weekly,
        activePool: matched.id,
        pools: nextPools,
    };
}

export function parseAgyStatus(text: string, now = Date.now()): AgyStatus | undefined {
    const data = json(text);
    if (!data || data.product !== 'antigravity') return;
    const modelName = [data.model?.display_name, data.model?.id].find(value => typeof value === 'string' && value.trim())?.trim();
    const suffix = modelName?.match(/\s*\((low|medium|high|xhigh|max)\)$/i);
    const effort = typeof data.model?.effort === 'string' && /^(low|medium|high|xhigh|max)$/i.test(data.model.effort)
        ? data.model.effort.toLowerCase() : suffix?.[1].toLowerCase();
    const model = (suffix ? modelName.slice(0, suffix.index) : modelName)?.slice(0, 120);
    const ctx = data.context_window;
    const input = count(ctx?.total_input_tokens);
    const output = count(ctx?.total_output_tokens);
    const cacheRead = count(ctx?.current_usage?.cache_read_input_tokens);
    const cacheCreate = count(ctx?.current_usage?.cache_creation_input_tokens);
    const costUsd = count(data.cost?.total_cost_usd ?? data.cost_usd);
    const apiDurationMs = count(data.cost?.total_api_duration_ms ?? data.cost?.api_duration_ms);
    const window = count(ctx?.context_window_size) || undefined;
    const rawUsed = count(ctx?.used_percentage);
    const rawRemaining = count(ctx?.remaining_percentage);
    const current = count(ctx?.current_usage?.input_tokens);
    const currentTotal = current === undefined ? undefined
        : current + (cacheRead ?? 0) + (cacheCreate ?? 0);
    const used = rawUsed ?? (rawRemaining !== undefined ? Math.max(0, 100 - rawRemaining)
        : (window && currentTotal !== undefined ? (currentTotal * 100) / window : undefined));
    const percent = used === undefined ? undefined : Math.min(100, Math.round(used * 10) / 10);
    const context = percent !== undefined || currentTotal !== undefined ? {
        percent, window,
        tokens: window && used !== undefined ? Math.round(window * used / 100) : currentTotal,
    } : undefined;

    const pools = buildAgyPools(data.quota, now);

    const email = [data.email, data.user?.email, data.account?.email]
        .find(value => typeof value === 'string' && value.trim())?.trim().slice(0, 120);
    const plan = [data.plan_tier, data.plan, data.tier, data.account?.plan_tier, data.account?.tier]
        .find(value => typeof value === 'string' && value.trim())?.trim().slice(0, 48);
    const account = (email || plan) ? { ...(email ? { email } : {}), ...(plan ? { plan } : {}) } : undefined;

    const modelIdentity = [modelName, typeof data.model?.id === 'string' ? data.model.id : ''].join(' ').trim();
    const rawQuota: Quota | undefined = pools.length
        ? { pools, ...(account ? { account } : {}), source: 'agy', updatedAt: now }
        : undefined;
    const quota = rawQuota ? agyQuotaForModel(rawQuota, modelIdentity) : undefined;

    const liveUsage: LiveUsageBreakdown | undefined = (input !== undefined || output !== undefined || cacheRead !== undefined || costUsd !== undefined || apiDurationMs !== undefined)
        ? {
            inputTokens: input,
            outputTokens: output,
            cachedInputTokens: cacheRead,
            cacheCreationTokens: cacheCreate,
            totalTokens: input === undefined && output === undefined ? undefined : (input ?? 0) + (output ?? 0),
            costUsd,
            apiDurationMs,
        }
        : undefined;

    const runningSubagents = Array.isArray(data.subagents)
        ? data.subagents.filter(agent => {
            const st = typeof (agent as { status?: unknown } | null)?.status === 'string'
                ? ((agent as { status: string }).status).toLowerCase()
                : '';
            return st === 'running' || st === 'working' || st === 'thinking' || st === 'in_progress';
        }).length
        : (count(data.active_subagents) ?? count(data.running_subagents) ?? 0);
    const bgTasks = (count(data.task_count) ?? count(data.active_tasks) ?? count(data.background_tasks) ?? count(data.running_tasks) ?? 0)
        + runningSubagents;
    const agentState = typeof data.agent_state === 'string' ? data.agent_state.trim().toLowerCase() : '';
    const confirmState = Boolean(
        data.tool_confirmation_pending
        || data.confirmation_pending
        || data.approval_pending
        || data.question_pending
        || data.input_pending
        || data.awaiting_confirmation
        || data.needs_confirmation
        || data.needs_approval
        || [
            'confirm',
            'confirming',
            'waiting',
            'waiting_for_input',
            'waiting_for_confirmation',
            'waiting_for_approval',
            'awaiting_confirmation',
            'awaiting_approval',
            'awaiting_input',
            'confirmation_required',
            'approval_required',
            'action_required',
            'input_required',
            'permission_required',
            'blocked',
        ].includes(agentState),
    );
    const activity = confirmState ? 'confirm'
        : (['thinking', 'working', 'tool_use'].includes(agentState) || bgTasks > 0) ? 'working'
        : (['idle', 'ready', 'done', 'completed'].includes(agentState) || (!agentState && bgTasks === 0)) ? 'ready' : undefined;
    const toolUse = agentState === 'tool_use' || (!['thinking', 'working'].includes(agentState) && bgTasks > 0);
    const rawSessionId = [data.conversation_id, data.session_id].find(value => typeof value === 'string' && value.trim())?.trim();
    const sessionId = rawSessionId && /^[a-zA-Z0-9._-]+$/.test(rawSessionId) ? rawSessionId : undefined;
    return {
        detail: {
            model,
            effort,
            context,
            quota,
            liveUsage,
            tokens: input === undefined && output === undefined ? undefined : (input ?? 0) + (output ?? 0),
        },
        activity,
        ...(toolUse ? { toolUse: true } : {}),
        sessionId,
    };
}
