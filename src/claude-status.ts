import { clip, json, roundThroughput, sessionIdPattern } from './codex-data';
import type { LiveUsageBreakdown, QuotaWindow, SessionDetails, ThroughputMetric } from './codex-data';

const count = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;

export function parseClaudeStatus(text: string, now = Date.now()) {
    const data = json(text);
    if (!data || typeof data.session_id !== 'string' || !sessionIdPattern.test(data.session_id)) return;
    const window = data.context_window;
    const used = count(window?.used_percentage);
    const input = count(window?.current_usage?.input_tokens);
    const totalInput = count(window?.total_input_tokens);
    const totalOutput = count(window?.total_output_tokens);
    const cacheRead = count(window?.current_usage?.cache_read_input_tokens);
    const cacheCreate = count(window?.current_usage?.cache_creation_input_tokens);
    const costUsd = count(data.cost?.total_cost_usd);
    const apiDurationMs = count(data.cost?.total_api_duration_ms);
    const limits = (item: { used_percentage?: number; resets_at?: number } | undefined): QuotaWindow | undefined => {
        const used = count(item?.used_percentage);
        const reset = count(item?.resets_at);
        return used === undefined ? undefined : { remaining: Math.max(0, Math.round((100 - used) * 10) / 10),
            resetsAt: reset ? reset * 1000 : undefined };
    };
    const fiveHour = limits(data.rate_limits?.five_hour);
    const weekly = limits(data.rate_limits?.seven_day);
    const liveUsage: LiveUsageBreakdown | undefined = (totalInput !== undefined || totalOutput !== undefined || costUsd !== undefined || apiDurationMs !== undefined)
        ? {
            inputTokens: totalInput,
            outputTokens: totalOutput,
            cachedInputTokens: cacheRead,
            cacheCreationTokens: cacheCreate,
            totalTokens: totalInput !== undefined || totalOutput !== undefined ? (totalInput ?? 0) + (totalOutput ?? 0) : undefined,
            costUsd,
            apiDurationMs,
        }
        : undefined;
    let throughput: ThroughputMetric | undefined;
    if (totalOutput !== undefined && totalOutput >= 1 && apiDurationMs !== undefined && apiDurationMs >= 300) {
        const tps = roundThroughput((totalOutput * 1000) / apiDurationMs);
        if (tps !== undefined) {
            throughput = { tps, mode: 'api', updatedAt: now, outputTokens: totalOutput, durationMs: apiDurationMs };
        }
    }
    const detail: SessionDetails = {
        model: clip(data.model?.display_name) || clip(data.model?.id) || undefined,
        effort: clip(data.effort?.level) || undefined,
        context: used === undefined && input === undefined ? undefined : {
            window: count(window?.context_window_size),
            percent: used === undefined ? undefined : Math.min(100, Math.round(used * 10) / 10),
            tokens: input === undefined ? undefined : input + (cacheRead ?? 0) + (cacheCreate ?? 0),
        },
        liveUsage,
        throughput,
        quota: fiveHour || weekly ? { fiveHour, weekly, source: 'claude', updatedAt: now } : undefined,
    };
    return { detail, sessionId: data.session_id, transcript: typeof data.transcript_path === 'string' ? data.transcript_path : undefined };
}
