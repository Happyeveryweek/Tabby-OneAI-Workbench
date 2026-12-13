'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { localDetails, formatThroughputTps, roundThroughput, LiveThroughputTracker } = require('../dist/codex-data.js');
const { parseClaudeStatus } = require('../dist/claude-status.js');
const { parseAgyStatus } = require('../dist/agy-status.js');

test('formatThroughputTps and roundThroughput format and clamp bounds cleanly', () => {
    assert.equal(roundThroughput(68.44), 68.4);
    assert.equal(roundThroughput(0.4), 0.4);
    assert.equal(roundThroughput(0.04), undefined);
    assert.equal(roundThroughput(5000), undefined);
    assert.equal(formatThroughputTps(68.4), '68.4 t/s');
    assert.equal(formatThroughputTps(8.46), '8.5 t/s');
});

test('Claude Code statusline parses cost.total_api_duration_ms into Tier-1 API throughput', () => {
    const payload = JSON.stringify({
        session_id: '12345678-1234-4123-8123-123456789abc',
        model: { display_name: 'Sonnet 4.6' },
        context_window: { used_percentage: 42, total_input_tokens: 12000, total_output_tokens: 1500 },
        cost: { total_cost_usd: 0.42, total_duration_ms: 120000, total_api_duration_ms: 20000 },
    });
    const parsed = parseClaudeStatus(payload, 1_700_000_000_000);
    assert.ok(parsed);
    assert.equal(parsed.detail.liveUsage?.apiDurationMs, 20000);
    assert.equal(parsed.detail.liveUsage?.outputTokens, 1500);
    assert.equal(parsed.detail.throughput?.mode, 'api');
    assert.equal(parsed.detail.throughput?.tps, 75);
});

test('Antigravity statusline preserves optional total_api_duration_ms in liveUsage', () => {
    const payload = JSON.stringify({
        product: 'antigravity',
        model: { display_name: 'Gemini 4 Neon', effort: 'high' },
        context_window: { total_input_tokens: 5000, total_output_tokens: 800, context_window_size: 1048576, used_percentage: 25 },
        cost: { total_api_duration_ms: 10000 },
    });
    const parsed = parseAgyStatus(payload, 1_700_000_000_000);
    assert.ok(parsed);
    assert.equal(parsed.detail.liveUsage?.apiDurationMs, 10000);
    assert.equal(parsed.detail.liveUsage?.outputTokens, 800);
});

test('LiveThroughputTracker anchors across long thinking pings (no 537 t/s spike) and excludes tool_use time', () => {
    const tracker = new LiveThroughputTracker();
    const base = 1_700_000_000_000;

    // Idle baseline
    assert.equal(tracker.record('agy-1', { outputTokens: 10000, at: base, active: false }), undefined);
    // Idle 60s later before user submits -> anchor slides forward to base + 60_000
    assert.equal(tracker.record('agy-1', { outputTokens: 10000, at: base + 60_000, active: false }), undefined);

    // Turn begins thinking ("Thought for 54.5s"): flat pings every 5s must NOT move stepStartAt forward!
    for (let s = 5; s <= 50; s += 5) {
        assert.equal(tracker.record('agy-1', { outputTokens: 10000, at: base + 60_000 + s * 1000, active: true, inTool: false }), undefined);
    }

    // At +54.5s, Antigravity flushes +3379 output tokens in one lump sum -> 3379 / 54.5s = 62.0 t/s (NOT 537 t/s!)
    const r1 = tracker.record('agy-1', { outputTokens: 13379, at: base + 114_500, active: true, inTool: true });
    assert.ok(r1);
    assert.equal(r1.mode, 'stream');
    assert.equal(r1.tps, 62);

    // Local tool runs for 30s (inTool: true, no token growth) -> preserves 62.0 t/s and slides anchor to +144.5s
    const rTool = tracker.record('agy-1', { outputTokens: 13379, at: base + 144_500, active: true, inTool: true });
    assert.equal(rTool?.tps, 62);

    // Next LLM step takes 10s (40s after r1, beyond 20s smoothing window) and outputs +640 tokens -> exact 64.0 t/s
    tracker.record('agy-1', { outputTokens: 13379, at: base + 149_500, active: true, inTool: false });
    const r2 = tracker.record('agy-1', { outputTokens: 14019, at: base + 154_500, active: false });
    assert.ok(r2);
    assert.equal(r2.tps, 64);
});

test('LiveThroughputTracker ignores untrusted mid-turn restart joins instead of producing 500+ t/s spikes', () => {
    const tracker = new LiveThroughputTracker();
    const base = 1_700_000_000_000;
    // Tabby restarts while Antigravity is already 50s into thinking (active: true on very first sample)
    assert.equal(tracker.record('mid-1', { outputTokens: 10000, at: base, active: true, inTool: false }), undefined);
    // 4s later, the 54s step finishes and dumps +3200 tokens -> must NOT emit 3200 / 4s = 800 t/s!
    assert.equal(tracker.record('mid-1', { outputTokens: 13200, at: base + 4_000, active: true, inTool: false }), undefined);
    // Next clean step (anchor now trusted at base + 4_000): 10s later +650 tokens -> accurate 65.0 t/s!
    const next = tracker.record('mid-1', { outputTokens: 13850, at: base + 14_000, active: false });
    assert.ok(next);
    assert.equal(next.tps, 65);

    // Genuinely slow step (after 25s idle): 10s later +25 tokens -> must NOT be dropped, reports 2.5 t/s!
    tracker.record('mid-1', { outputTokens: 13850, at: base + 40_000, active: false });
    const slow = tracker.record('mid-1', { outputTokens: 13875, at: base + 50_000, active: false });
    assert.ok(slow);
    assert.equal(slow.tps, 2.5);

    // Fast model (>300 t/s, e.g. Flash) and long deep-thinking step (>5 min) must NOT be dropped!
    tracker.record('mid-1', { outputTokens: 13875, at: base + 80_000, active: false });
    const fast = tracker.record('mid-1', { outputTokens: 14595, at: base + 82_000, active: false });
    assert.ok(fast);
    assert.equal(fast.tps, 360);

    tracker.record('mid-1', { outputTokens: 14595, at: base + 120_000, active: false });
    const longThink = tracker.record('mid-1', { outputTokens: 30595, at: base + 540_000, active: false });
    assert.ok(longThink);
    assert.equal(longThink.tps, 38.1);
});

test('LiveThroughputTracker prefers pure API duration delta when apiDurationMs advances', () => {
    const tracker = new LiveThroughputTracker();
    const base = 1_700_000_000_000;
    tracker.record('claude-1', { outputTokens: 1000, apiDurationMs: 10_000, at: base, active: true });
    // Even if 30s wall clock elapsed (local pytest), API duration only grew 2000ms for +140 tokens -> 70 t/s!
    const res = tracker.record('claude-1', { outputTokens: 1140, apiDurationMs: 12_000, at: base + 30_000, active: true });
    assert.ok(res);
    assert.equal(res.mode, 'api');
    assert.equal(res.tps, 70);
});

test('Codex localDetails computes step TPS from real token_usage_record sequence without 3ms post-tool echo bug', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oneai-tps-codex-'));
    const rollout = path.join(tmpDir, 'rollout-test.jsonl');
    const lines = [
        JSON.stringify({ timestamp: '2026-12-13T03:42:14.858Z', type: 'response_item', payload: { type: 'custom_tool_call_output', output: 'ok' } }),
        // Real Codex emits delayed token_count 5ms after custom_tool_call_output
        JSON.stringify({
            timestamp: '2026-12-13T03:42:14.863Z',
            type: 'event_msg',
            payload: { type: 'token_count', info: { last_token_usage: { total_tokens: 50000, output_tokens: 79 } } },
        }),
        // Next LLM step finishes 10.0s later via token_usage_record with 520 output tokens -> 52.0 t/s
        JSON.stringify({
            timestamp: '2026-12-13T03:42:24.858Z',
            type: 'token_usage_record',
            payload: { model: 'gpt-6.3-astra', usage: { input_tokens: 50000, output_tokens: 520, reasoning_output_tokens: 100 } },
        }),
        // Tool finishes 0.6s later and emits delayed token_count 3ms later -> must NOT wipe the 52.0 t/s reading!
        JSON.stringify({ timestamp: '2026-12-13T03:42:25.458Z', type: 'response_item', payload: { type: 'custom_tool_call_output', output: 'done' } }),
        JSON.stringify({
            timestamp: '2026-12-13T03:42:25.461Z',
            type: 'event_msg',
            payload: {
                type: 'token_count',
                info: {
                    last_token_usage: { total_tokens: 51000, output_tokens: 520 },
                    total_token_usage: { total_tokens: 51000, input_tokens: 50480, output_tokens: 520 },
                    model_context_window: 272000,
                },
            },
        }),
    ];
    fs.writeFileSync(rollout, lines.join('\n') + '\n', 'utf8');
    try {
        const detail = await localDetails(rollout);
        assert.ok(detail.throughput);
        assert.equal(detail.throughput.mode, 'step');
        assert.equal(detail.throughput.tps, 52);
        assert.equal(detail.throughput.outputTokens, 520);
        assert.equal(detail.throughput.durationMs, 10000);
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});
