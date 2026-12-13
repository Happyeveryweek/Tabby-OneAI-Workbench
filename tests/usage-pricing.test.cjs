'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { resolveModelPricing, estimateUsageCost } = require('../dist/usage-summary.js');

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
