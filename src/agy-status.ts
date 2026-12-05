import { json } from './codex-data';
import type { LiveUsageBreakdown, Quota, QuotaPool, QuotaWindow, SessionDetails } from './codex-data';
import type { CodexActivity } from './codex';

export interface AgyStatus {
    detail: SessionDetails;
    activity?: CodexActivity;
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

    const bucket = (id: string): QuotaWindow | undefined => {
        const item = data.quota?.[id];
        const fraction = count(item?.remaining_fraction);
        if (item?.disabled || fraction === undefined || fraction > 1) return;
        const seconds = count(item?.reset_in_seconds);
        const reset = typeof item?.reset_time === 'string' ? Date.parse(item.reset_time) : NaN;
        return {
            remaining: Math.round(fraction * 1000) / 10,
            resetsAt: Number.isFinite(reset) ? reset : seconds === undefined ? undefined : now + seconds * 1000,
        };
    };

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
    if (data.quota && typeof data.quota === 'object') {
        const extraMap = new Map<string, QuotaPool>();
        for (const key of Object.keys(data.quota)) {
            if (knownKeys.has(key)) continue;
            const win = bucket(key);
            if (!win) continue;
            const is5h = /-5h$/i.test(key);
            const isWeekly = /-weekly$/i.test(key);
            const baseId = key.replace(/-(?:5h|weekly)$/i, '');
            const existing = extraMap.get(baseId) ?? { id: baseId, label: baseId };
            if (is5h) existing.fiveHour = win;
            else if (isWeekly) existing.weekly = win;
            else if (!existing.fiveHour) existing.fiveHour = win;
            else existing.weekly = win;
            extraMap.set(baseId, existing);
        }
        pools.push(...extraMap.values());
    }

    const modelIdentity = [modelName, typeof data.model?.id === 'string' ? data.model.id : ''].join(' ').trim();
    const rawQuota: Quota | undefined = pools.length
        ? { pools, source: 'agy', updatedAt: now }
        : undefined;
    const quota = rawQuota ? agyQuotaForModel(rawQuota, modelIdentity) : undefined;

    const liveUsage: LiveUsageBreakdown | undefined = (input !== undefined || output !== undefined || cacheRead !== undefined || costUsd !== undefined)
        ? {
            inputTokens: input,
            outputTokens: output,
            cachedInputTokens: cacheRead,
            cacheCreationTokens: cacheCreate,
            totalTokens: input === undefined && output === undefined ? undefined : (input ?? 0) + (output ?? 0),
            costUsd,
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
    const waitingState = Boolean(
        data.tool_confirmation_pending
        || data.confirmation_pending
        || data.question_pending
        || data.awaiting_confirmation
        || ['waiting', 'waiting_for_input', 'waiting_for_confirmation', 'confirmation_required', 'blocked'].includes(agentState),
    );
    const activity = waitingState ? 'waiting'
        : (['thinking', 'working', 'tool_use'].includes(agentState) || bgTasks > 0) ? 'working'
        : agentState === 'idle' ? 'ready' : undefined;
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
        sessionId,
    };
}
