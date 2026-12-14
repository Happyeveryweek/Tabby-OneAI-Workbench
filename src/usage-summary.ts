import type { UsageEntry } from './codex-data';
import type { WorkbenchLanguage } from './i18n';

export type UsagePeriod = 'year' | 'month' | 'week';

export interface SessionUsageRows {
    id: string;
    entries: UsageEntry[];
}

export interface ModelPricing {
    /** USD per 1M uncached input tokens. */
    input: number;
    /** USD per 1M cached input read tokens. */
    cached: number;
    /** USD per 1M output tokens (including reasoning/thinking tokens). */
    output: number;
}

export interface UsageTotals {
    input: number;
    cached: number;
    output: number;
    tokens: number;
    costUsd: number;
    pricedTokens: number;
}

export interface ModelUsageRow extends UsageTotals {
    model: string;
    share: number;
    color: string;
    priced: boolean;
    pricing?: ModelPricing;
}

export interface SessionUsageSummaryRow extends UsageTotals {
    id: string;
    share: number;
    latestAt: number;
    models: string[];
    priced: boolean;
}

export interface DailyUsageCell extends UsageTotals {
    date: string;
    level: number;
    visible: boolean;
}

export interface DailySeriesBar extends UsageTotals {
    date: string;
    label: string;
    showLabel: boolean;
    percent: number;
}

export const usagePeriods: { id: UsagePeriod; label: string; enLabel: string }[] = [
    { id: 'year', label: '近 12 个月', enLabel: 'Last 12 Months' },
    { id: 'month', label: '本月', enLabel: 'This Month' },
    { id: 'week', label: '本周', enLabel: 'This Week' },
];

/**
 * Reference public API list prices (USD per 1M tokens) for equivalent-value estimation.
 * Ordered from most specific to most general within each model family.
 */
const pricingRules: ReadonlyArray<{ pattern: RegExp; pricing: ModelPricing }> = [
    // OpenAI / Codex (Standard API list prices, USD per 1M tokens)
    { pattern: /\bgpt-6(?:\.\d+)?-astra\b/, pricing: { input: 8.0, cached: 0.4, output: 40.0 } },
    { pattern: /\bgpt-6(?:\.\d+)?-sol\b/, pricing: { input: 2.0, cached: 0.1, output: 10.0 } },
    { pattern: /\bgpt-6\.3\b/, pricing: { input: 8.0, cached: 0.4, output: 40.0 } },
    { pattern: /\bgpt-5(?:\.\d+)?-nano\b/, pricing: { input: 0.05, cached: 0.005, output: 0.4 } },
    { pattern: /\b(?:gpt-5(?:\.\d+)?(?:-codex)?-mini|codex-mini)\b/, pricing: { input: 0.25, cached: 0.025, output: 2.0 } },
    { pattern: /\bgpt-(?:5\.4|6(?:\.\d+)?)\b/, pricing: { input: 2.5, cached: 0.25, output: 15.0 } },
    { pattern: /\bgpt-5(?:\.\d+)?(?:-[a-z0-9.]+)?\b/, pricing: { input: 1.25, cached: 0.125, output: 10.0 } },
    { pattern: /\bgpt-4\.1-nano\b/, pricing: { input: 0.1, cached: 0.025, output: 0.4 } },
    { pattern: /\bgpt-4\.1-mini\b/, pricing: { input: 0.4, cached: 0.1, output: 1.6 } },
    { pattern: /\bgpt-4\.1\b/, pricing: { input: 2.0, cached: 0.5, output: 8.0 } },
    { pattern: /\bgpt-4o-mini\b/, pricing: { input: 0.15, cached: 0.075, output: 0.6 } },
    { pattern: /\bgpt-4o\b/, pricing: { input: 2.5, cached: 1.25, output: 10.0 } },
    { pattern: /\bo(?:3|4)-mini\b/, pricing: { input: 1.1, cached: 0.275, output: 4.4 } },
    { pattern: /\bo3\b/, pricing: { input: 2.0, cached: 0.5, output: 8.0 } },
    { pattern: /\bo1-mini\b/, pricing: { input: 1.1, cached: 0.55, output: 4.4 } },
    { pattern: /\bo1\b/, pricing: { input: 15.0, cached: 7.5, output: 60.0 } },

    // Google Gemini / Antigravity
    { pattern: /\bgemini-(?:2\.5|2\.0)-flash-lite\b/, pricing: { input: 0.1, cached: 0.01, output: 0.4 } },
    { pattern: /\bgemini-(?:4(?:\.\d+)?|3(?:\.\d+)?|2\.5)-flash\b/, pricing: { input: 0.3, cached: 0.03, output: 2.5 } },
    { pattern: /\bgemini-2\.0-flash\b/, pricing: { input: 0.1, cached: 0.025, output: 0.4 } },
    { pattern: /\bgemini-2\.5-pro\b/, pricing: { input: 1.25, cached: 0.125, output: 10.0 } },
    { pattern: /\bgemini-(?:4(?:-[a-z0-9.]+)?|3(?:\.\d+)?-pro)\b/, pricing: { input: 2.0, cached: 0.2, output: 12.0 } },

    // Anthropic Claude
    { pattern: /\bclaude-(?:opus-4[.-][5-9]|4[.-][5-9]-opus|opus-5)\b/, pricing: { input: 5.0, cached: 0.5, output: 25.0 } },
    { pattern: /\bclaude-(?:opus-4(?:[.-][0-4])?|4(?:[.-][0-4])?-opus|3-opus)\b/, pricing: { input: 15.0, cached: 1.5, output: 75.0 } },
    { pattern: /\bclaude-(?:sonnet|3[.-][57]-sonnet|4[.-]?\d?-sonnet)\b/, pricing: { input: 3.0, cached: 0.3, output: 15.0 } },
    { pattern: /\bclaude-(?:haiku-4|4[.-]?\d?-haiku)\b/, pricing: { input: 1.0, cached: 0.1, output: 5.0 } },
    { pattern: /\bclaude-(?:3[.-]5-haiku|haiku)\b/, pricing: { input: 0.8, cached: 0.08, output: 4.0 } },

    // xAI Grok
    { pattern: /\bgrok-(?:4-fast|code-fast|3-mini)\b/, pricing: { input: 0.2, cached: 0.05, output: 0.5 } },
    { pattern: /\bgrok-[34]\b/, pricing: { input: 3.0, cached: 0.75, output: 15.0 } },

    // Moonshot Kimi
    { pattern: /\bkimi-k2(?:\.\d+)?\b/, pricing: { input: 0.6, cached: 0.15, output: 2.5 } },

    // DeepSeek / Qwen / GLM (commonly used via OpenCode / Pi)
    { pattern: /\bdeepseek-(?:r1|reasoner)\b/, pricing: { input: 0.55, cached: 0.14, output: 2.19 } },
    { pattern: /\bdeepseek-(?:v3|chat)\b/, pricing: { input: 0.28, cached: 0.028, output: 0.42 } },
    { pattern: /\bqwen(?:3-coder|-max|-plus)\b/, pricing: { input: 0.3, cached: 0.06, output: 1.2 } },
    { pattern: /\bglm-4(?:\.\d+)?\b/, pricing: { input: 0.5, cached: 0.1, output: 1.5 } },
];

export function normalizePricingModel(model: string): string {
    return model
        .trim()
        .toLowerCase()
        .replace(/^[a-z0-9_.-]+\//, '')
        .replace(/\s+/g, '-')
        .replace(/-(?:xhigh|high|medium|low|minimal|preview|latest|exp)$/g, '')
        .replace(/-\d{8}$/, '')
        .replace(/-(?:xhigh|high|medium|low|minimal|preview|latest|exp)$/g, '');
}

export function resolveModelPricing(model: string): ModelPricing | undefined {
    const normalized = normalizePricingModel(model);
    if (!normalized) return undefined;
    for (const rule of pricingRules) {
        if (rule.pattern.test(normalized)) return rule.pricing;
    }
    return undefined;
}

export function estimateUsageCost(
    model: string,
    usage: Pick<UsageTotals, 'input' | 'cached' | 'output'>,
): number | undefined {
    const pricing = resolveModelPricing(model);
    if (!pricing) return undefined;
    return (usage.input * pricing.input + usage.cached * pricing.cached + usage.output * pricing.output) / 1_000_000;
}

export function formatUsd(cost: number | undefined, priced = true): string {
    if (!priced || cost === undefined || !Number.isFinite(cost)) return '—';
    if (cost <= 0) return '$0.00';
    if (cost < 0.01) return `$${cost.toFixed(4)}`;
    if (cost < 1) return `$${cost.toFixed(3)}`;
    return `$${cost.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

const modelPalette = ['#6ea5ce', '#74b484', '#9d8ec4', '#c9986b', '#c77c8f', '#7c9ec9', '#c9b06b', '#6ea8a2'];
const shortWeekdays = ['日', '一', '二', '三', '四', '五', '六'];
const shortWeekdaysEn = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const shortMonthsEn = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const dateKey = (date: Date) => [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map(value => String(value).padStart(2, '0')).join('-');
const emptyTotals = (): UsageTotals => ({ input: 0, cached: 0, output: 0, tokens: 0, costUsd: 0, pricedTokens: 0 });

function colorForModel(model: string, index: number): string {
    return modelPalette[index % modelPalette.length];
}

export function summarizeUsage(rows: SessionUsageRows[], model: string, period: UsagePeriod, now = new Date(), lang: WorkbenchLanguage = 'zh') {
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const year = new Date(today);
    year.setDate(year.getDate() - 364);
    const week = new Date(today);
    week.setDate(week.getDate() - (week.getDay() + 6) % 7);
    const starts: Record<UsagePeriod, Date> = {
        year,
        month: new Date(today.getFullYear(), today.getMonth(), 1),
        week,
    };
    const models = new Map<string, UsageTotals>();
    const daily = new Map<string, UsageTotals>();
    const perSession = new Map<string, UsageTotals & { latestAt: number; models: Set<string> }>();
    const periodTotals = emptyTotals();
    const summaries = usagePeriods.map(item => ({
        ...item,
        start: starts[item.id],
        sessions: new Set<string>(),
        days: new Set<string>(),
        tokens: 0,
        costUsd: 0,
    }));

    const pricingMemo = new Map<string, ModelPricing | undefined>();
    const pricingFor = (name: string) => {
        if (!pricingMemo.has(name)) pricingMemo.set(name, resolveModelPricing(name));
        return pricingMemo.get(name);
    };

    for (const { id, entries } of rows) {
        for (const entry of entries) {
            if (entry.date > +now || entry.date < +year || (model && entry.model !== model)) continue;
            const tokens = entry.input + entry.cached + entry.output;
            const pricing = pricingFor(entry.model);
            const costUsd = pricing
                ? (entry.input * pricing.input + entry.cached * pricing.cached + entry.output * pricing.output) / 1_000_000
                : 0;
            const pricedTokens = pricing ? tokens : 0;
            const key = dateKey(new Date(entry.date));
            for (const summary of summaries) {
                if (entry.date < +summary.start) continue;
                summary.tokens += tokens;
                summary.costUsd += costUsd;
                summary.sessions.add(id);
                summary.days.add(key);
            }
            if (entry.date < +starts[period]) continue;
            periodTotals.input += entry.input;
            periodTotals.cached += entry.cached;
            periodTotals.output += entry.output;
            periodTotals.tokens += tokens;
            periodTotals.costUsd += costUsd;
            periodTotals.pricedTokens += pricedTokens;

            const dayTotal = daily.get(key) ?? emptyTotals();
            dayTotal.input += entry.input;
            dayTotal.cached += entry.cached;
            dayTotal.output += entry.output;
            dayTotal.tokens += tokens;
            dayTotal.costUsd += costUsd;
            dayTotal.pricedTokens += pricedTokens;
            daily.set(key, dayTotal);

            const modelTotal = models.get(entry.model) ?? emptyTotals();
            modelTotal.input += entry.input;
            modelTotal.cached += entry.cached;
            modelTotal.output += entry.output;
            modelTotal.tokens += tokens;
            modelTotal.costUsd += costUsd;
            modelTotal.pricedTokens += pricedTokens;
            models.set(entry.model, modelTotal);

            const sessTotal = perSession.get(id) ?? { ...emptyTotals(), latestAt: 0, models: new Set<string>() };
            sessTotal.input += entry.input;
            sessTotal.cached += entry.cached;
            sessTotal.output += entry.output;
            sessTotal.tokens += tokens;
            sessTotal.costUsd += costUsd;
            sessTotal.pricedTokens += pricedTokens;
            if (entry.date > sessTotal.latestAt) sessTotal.latestAt = entry.date;
            if (entry.model) sessTotal.models.add(entry.model);
            perSession.set(id, sessTotal);
        }
    }

    const start = starts[period];
    const peak = Math.max(0, ...[...daily.values()].map(item => item.tokens));
    const cursor = new Date(start);
    cursor.setDate(cursor.getDate() - (cursor.getDay() + 6) % 7);
    const weeks: { date: string; month: string; days: DailyUsageCell[] }[] = [];
    let lastMonthWeek = -99;
    while (cursor <= today) {
        const weekIndex = weeks.length;
        const date = dateKey(cursor);
        let month = '';
        const days = Array.from({ length: 7 }, (_, dayIndex) => {
            const isVisible = cursor >= start && cursor <= today;
            if (isVisible && ((weekIndex === 0 && dayIndex === 0) || cursor.getDate() === 1) && weekIndex - lastMonthWeek >= 3) {
                month = lang === 'en' ? (shortMonthsEn[cursor.getMonth()] ?? String(cursor.getMonth() + 1)) : `${cursor.getMonth() + 1}月`;
                lastMonthWeek = weekIndex;
            }
            const key = dateKey(cursor);
            const rec = isVisible ? (daily.get(key) ?? emptyTotals()) : emptyTotals();
            const level = rec.tokens && peak > 0 ? Math.min(4, Math.ceil(4 * Math.sqrt(rec.tokens / peak))) : 0;
            cursor.setDate(cursor.getDate() + 1);
            return { date: key, ...rec, level, visible: isVisible };
        });
        weeks.push({ date, month, days });
    }

    const rawSeries: Omit<DailySeriesBar, 'showLabel'>[] = [];
    const dayCursor = new Date(start);
    while (dayCursor <= today) {
        const key = dateKey(dayCursor);
        const rec = daily.get(key) ?? emptyTotals();
        const label = period === 'week'
            ? (lang === 'en' ? `${shortWeekdaysEn[dayCursor.getDay()]} ${dayCursor.getMonth() + 1}/${dayCursor.getDate()}` : `周${shortWeekdays[dayCursor.getDay()]} ${dayCursor.getMonth() + 1}/${dayCursor.getDate()}`)
            : (lang === 'en' ? String(dayCursor.getDate()) : `${dayCursor.getDate()}日`);
        const percent = peak > 0 && rec.tokens > 0 ? Math.max(7, Math.round((rec.tokens / peak) * 100)) : 0;
        rawSeries.push({ date: key, label, ...rec, percent });
        dayCursor.setDate(dayCursor.getDate() + 1);
    }
    const seriesLen = rawSeries.length;
    const daySeries: DailySeriesBar[] = rawSeries.map((item, idx) => ({
        ...item,
        showLabel: seriesLen <= 10 || idx === 0 || idx === seriesLen - 1 || idx % 3 === 0,
    }));

    const mappedSummaries = summaries.map(item => ({
        id: item.id,
        label: lang === 'en' ? item.enLabel : item.label,
        tokens: item.tokens,
        costUsd: item.costUsd,
        sessions: item.sessions.size,
        days: item.days.size,
        range: lang === 'en' ? `${dateKey(item.start)} to ${dateKey(today)}` : `${dateKey(item.start)} 至 ${dateKey(today)}`,
    }));
    const activeSummary = mappedSummaries.find(item => item.id === period) ?? mappedSummaries[0];
    const sortedModels: ModelUsageRow[] = [...models]
        .map(([name, usage]) => {
            const pricing = pricingFor(name);
            return { model: name, ...usage, priced: Boolean(pricing), pricing };
        })
        .sort((a, b) => b.tokens - a.tokens)
        .map((item, idx) => ({
            ...item,
            share: periodTotals.tokens > 0 ? (item.tokens / periodTotals.tokens) * 100 : 0,
            color: colorForModel(item.model, idx),
        }));

    const sortedSessions: SessionUsageSummaryRow[] = [...perSession]
        .map(([id, usage]) => ({
            id,
            input: usage.input,
            cached: usage.cached,
            output: usage.output,
            tokens: usage.tokens,
            costUsd: usage.costUsd,
            pricedTokens: usage.pricedTokens,
            share: periodTotals.tokens > 0 ? (usage.tokens / periodTotals.tokens) * 100 : 0,
            latestAt: usage.latestAt,
            models: [...usage.models],
            priced: usage.pricedTokens > 0,
        }))
        .sort((a, b) => (b.latestAt - a.latestAt) || (b.tokens - a.tokens) || (b.costUsd - a.costUsd));

    const pricedModelsCount = sortedModels.filter(item => item.priced).length;

    return {
        weeks,
        daySeries,
        peak,
        totals: periodTotals,
        hasPricedCost: periodTotals.pricedTokens > 0,
        pricedModelsCount,
        totalModelsCount: sortedModels.length,
        cacheRate: periodTotals.tokens > 0 ? (periodTotals.cached / periodTotals.tokens) * 100 : 0,
        activeSessions: activeSummary.sessions,
        activeDays: activeSummary.days,
        dailyAverage: activeSummary.days > 0 ? Math.round(periodTotals.tokens / activeSummary.days) : 0,
        range: activeSummary.range,
        summaries: mappedSummaries,
        models: sortedModels,
        sessions: sortedSessions,
    };
}
