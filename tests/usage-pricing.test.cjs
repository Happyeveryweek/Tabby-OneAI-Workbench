'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { resolveModelPricing, estimateUsageCost, summarizeUsage } = require('../dist/usage-summary.js');

test('GPT-6.3 Astra, GPT-6.2 Astra, and GPT-6.2 Sol resolve exact OpenAI standard API pricing', () => {
    assert.deepEqual(resolveModelPricing('gpt-6.3-astra'), { input: 8.0, cached: 0.4, output: 40.0 });
    assert.deepEqual(resolveModelPricing('GPT-6.3-Astra high'), { input: 8.0, cached: 0.4, output: 40.0 });
    assert.deepEqual(resolveModelPricing('openai/gpt-6.3-astra-20261210'), { input: 8.0, cached: 0.4, output: 40.0 });
    assert.deepEqual(resolveModelPricing('gpt-6.3'), { input: 8.0, cached: 0.4, output: 40.0 });
    assert.deepEqual(resolveModelPricing('gpt-6.2-astra'), { input: 8.0, cached: 0.4, output: 40.0 });
    assert.deepEqual(resolveModelPricing('gpt-6.2-sol'), { input: 2.0, cached: 0.1, output: 10.0 });
    assert.deepEqual(resolveModelPricing('gpt-5.4'), { input: 2.5, cached: 0.25, output: 15.0 });
});

test('estimateUsageCost computes expected USD for gpt-6.3-astra token breakdown', () => {
    const cost = estimateUsageCost('gpt-6.3-astra', {
        input: 1_000_000,
        cached: 10_000_000,
        output: 500_000,
    });
    // 1M * $8 + 10M * $0.4 + 0.5M * $40 = $8 + $4 + $20 = $32
    assert.equal(cost, 32);
});

test('summarizeUsage sorts session breakdown by latest active time descending', () => {
    const now = new Date(2026, 11, 13, 21, 0, 0);
    const oldExpensive = new Date(2026, 7, 14, 14, 58, 0).getTime();
    const midTime = new Date(2026, 11, 5, 11, 20, 0).getTime();
    const latestSmall = new Date(2026, 11, 13, 20, 15, 0).getTime();
    const report = summarizeUsage([
        {
            id: 'old-expensive',
            entries: [{ date: oldExpensive, model: 'gpt-6.3-astra', input: 50_000_000, cached: 100_000_000, output: 10_000_000 }],
        },
        {
            id: 'mid-smaller',
            entries: [{ date: midTime, model: 'gpt-6.2-sol', input: 100_000, cached: 0, output: 20_000 }],
        },
        {
            id: 'mid-larger-tie',
            entries: [{ date: midTime, model: 'gpt-6.2-sol', input: 500_000, cached: 0, output: 100_000 }],
        },
        {
            id: 'latest-small',
            entries: [{ date: latestSmall, model: 'gpt-6.2-sol', input: 10_000, cached: 0, output: 2_000 }],
        },
    ], '', 'year', now, 'zh');

    assert.deepEqual(
        report.sessions.map(item => item.id),
        ['latest-small', 'mid-larger-tie', 'mid-smaller', 'old-expensive'],
    );
});
