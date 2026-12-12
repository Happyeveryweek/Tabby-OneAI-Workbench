'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

// Stub Tabby / Angular / RxJS host modules so compiled dist/* modules load cleanly under Node.
const originalLoad = Module._load;
Module._load = function patchedLoad(request, parent, isMain) {
    if (request.startsWith('tabby-') || request === 'rxjs' || request.startsWith('@angular/')) {
        return new Proxy({}, {
            get(_target, prop) {
                if (prop === '__esModule') return true;
                if (prop === 'Injectable' || prop === 'Component' || prop === 'Inject' || prop === 'Optional') {
                    return () => () => {};
                }
                return class Stub {};
            },
        });
    }
    return originalLoad.apply(this, arguments);
};

const workspace = require('../dist/workspace.js');
const { supportedCli } = require('../dist/cli-icons.js');
const appearance = require('../dist/appearance.js');
const codex = require('../dist/codex.js');
const codexData = require('../dist/codex-data.js');
const { CliHistory } = require('../dist/cli-history.js');

const fixturePath = path.join(__dirname, 'fixtures', 'cli-protocol-baselines.json');
const fixtures = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));

function makeScreen(lines, options = {}) {
    const rows = options.rows ?? lines.length;
    const type = options.type ?? 'normal';
    const baseY = options.baseY ?? 0;
    const cursorY = options.cursorY ?? Math.max(0, lines.length - 1);
    return {
        rows,
        buffer: {
            active: {
                type,
                baseY,
                cursorY,
                getLine(y) {
                    const idx = y - baseY;
                    if (idx < 0 || idx >= lines.length) return undefined;
                    return { translateToString: () => lines[idx] };
                },
            },
        },
    };
}

function readActivityForCli(cli, screen) {
    if (cli === 'grok') return workspace.grokActivity(screen);
    if (cli === 'copilot') return workspace.copilotActivity(screen);
    if (cli === 'opencode') return workspace.openCodeActivity(screen);
    if (cli === 'agy' || cli === 'claude' || cli === 'kimi' || cli === 'pi') {
        return workspace.terminalEditorActivity(screen);
    }
    return undefined;
}

test('baseline fixtures cover the exact 8 supported CLIs without adding new CLIs', () => {
    const expected = [...fixtures.clis].sort();
    const actual = supportedCli.map(item => item.executable).sort();
    assert.deepEqual(actual, expected);

    const coveredScreenClis = [...new Set(fixtures.screenBaselines.map(item => item.cli))].sort();
    assert.deepEqual(coveredScreenClis, expected);
});

test('multi-CLI terminal screen baseline fixtures', async t => {
    for (const entry of fixtures.screenBaselines) {
        await t.test(`${entry.cli} :: ${entry.id}`, () => {
            const screen = makeScreen(entry.lines);
            const exp = entry.expect;

            if ('activity' in exp) {
                assert.equal(readActivityForCli(entry.cli, screen), exp.activity);
            }
            if ('interrupt' in exp) {
                assert.equal(workspace.hasScreenInterrupt(screen), exp.interrupt);
            }
            if ('idle' in exp) {
                assert.equal(workspace.codexScreenIsIdle(screen), exp.idle);
            }
            if ('confirm' in exp) {
                assert.equal(workspace.hasScreenConfirmPrompt(screen), exp.confirm);
            }
            if ('auth' in exp) {
                assert.equal(workspace.hasScreenAuthPrompt(screen), exp.auth);
            }
            if ('abort' in exp) {
                assert.equal(workspace.hasScreenAbort(screen), exp.abort);
            }
            if ('codexError' in exp) {
                assert.equal(workspace.codexScreenHasError(screen), exp.codexError);
            }
            if ('footerTasks' in exp) {
                assert.equal(workspace.hasActiveFooterTasks(screen), exp.footerTasks);
            }
            if (exp.piFooter) {
                const detail = workspace.piFooterDetails(screen);
                assert.ok(detail, 'expected piFooterDetails to parse footer');
                assert.equal(detail.model, exp.piFooter.model);
                assert.equal(detail.effort, exp.piFooter.effort);
                assert.equal(detail.tokens, exp.piFooter.tokens);
                assert.equal(detail.context?.percent, exp.piFooter.contextPercent);
                assert.equal(detail.context?.window, exp.piFooter.contextWindow);
            }
        });
    }
});

test('terminal title protocol baseline fixtures (Codex & Grok)', async t => {
    for (const entry of fixtures.titleBaselines.codex) {
        await t.test(`codex title :: ${entry.title}`, () => {
            const parsed = codex.codexTerminalTitle(entry.title);
            if ('id' in entry.expect) assert.equal(parsed.id, entry.expect.id);
            assert.equal(parsed.activity, entry.expect.activity);
        });
    }
    for (const entry of fixtures.titleBaselines.grok) {
        await t.test(`grok title :: ${entry.title}`, () => {
            assert.equal(workspace.grokTerminalTitle(entry.title) ?? null, entry.expect);
        });
    }
});

test('OSC protocol baseline fixtures (OSC 7501 & OSC 9;4)', async t => {
    for (const entry of fixtures.oscBaselines.osc7501) {
        await t.test(`OSC 7501 :: ${entry.id}`, () => {
            assert.equal(workspace.parseProgramStatusOsc(entry.chunk) ?? null, entry.expect);
        });
    }
    for (const entry of fixtures.oscBaselines.osc9_4) {
        await t.test(`OSC 9;4 :: ${entry.id}`, () => {
            assert.equal(workspace.parseProgressOsc(entry.chunk) ?? null, entry.expect);
        });
    }
});

test('stale local ledger error guard baselines (resolveLedgerHasError)', async t => {
    for (const entry of fixtures.ledgerGuardBaselines) {
        await t.test(entry.id, () => {
            const actual = workspace.resolveLedgerHasError(
                entry.ledgerHasError,
                entry.ledgerUpdatedAt ?? undefined,
                entry.guard ?? undefined,
                entry.currentActivity,
                entry.screenHasAbort,
            );
            assert.equal(actual, entry.expect);
        });
    }
});

test('TUI prompt readiness gate blocks startup loading, OSC 7501 busy/blocked, and 650 ms settle window', () => {
    const t0 = 1_700_000_000_000;
    assert.equal(workspace.promptGateSettleMs, 650);

    // Codex cold-start footer still says Starting
    const codexStarting = makeScreen([
        '> Ask Codex to do anything',
        'GPT-6.2-Sol high · Context 0% used · Starting',
    ]);
    assert.equal(workspace.hasScreenStartupLoading(codexStarting), true);
    assert.equal(workspace.isPromptGateReady({
        now: t0 + 2000,
        lastVisibleOutputAt: t0,
        oscState: 'ready',
        screenStarting: workspace.hasScreenStartupLoading(codexStarting),
    }), false);

    // Generic TUI loading banner without ready prompt
    const loadingScreen = makeScreen(['⠋ Loading session history...']);
    assert.equal(workspace.hasScreenStartupLoading(loadingScreen), true);

    // Settled idle Codex screen (even with background terminal running)
    const settledCodex = makeScreen([
        'Worked for 10s • 13:18',
        '1 background terminal running · /ps to view · /stop to close',
        '> Ask Codex to do anything',
        'GPT-6.2-Sol high · Context 44% used · Ready',
    ]);
    assert.equal(workspace.hasScreenStartupLoading(settledCodex), false);

    // Blocked during 650 ms settle window
    assert.equal(workspace.isPromptGateReady({
        now: t0 + 400,
        lastVisibleOutputAt: t0,
        oscState: 'ready',
        screenStarting: false,
    }), false);

    // Blocked when OSC 7501 reports working or confirm (blocked)
    assert.equal(workspace.isPromptGateReady({
        now: t0 + 2000,
        lastVisibleOutputAt: t0,
        oscState: 'working',
        screenStarting: false,
    }), false);
    assert.equal(workspace.isPromptGateReady({
        now: t0 + 2000,
        lastVisibleOutputAt: t0,
        oscState: 'confirm',
        screenStarting: false,
    }), false);

    // Ready once settled >= 650 ms, not starting, and OSC 7501 is idle/ready
    assert.equal(workspace.isPromptGateReady({
        now: t0 + 650,
        lastVisibleOutputAt: t0,
        oscState: 'ready',
        screenStarting: false,
    }), true);
});

test('appearance palettes include 6 dark + 3 light themes with complete 22 roles and light ANSI maps', () => {
    const dark = appearance.palettes.filter(p => p.group === 'dark' && p.mode === 'dark');
    const light = appearance.palettes.filter(p => p.group === 'light' && p.mode === 'light');
    assert.equal(dark.length, 6);
    assert.deepEqual(light.map(p => p.id), ['catppuccin-latte', 'solarized-light', 'silver']);
    for (const p of appearance.palettes) {
        assert.equal(p.colors.length, 22, `palette ${p.id} must define 22 roles`);
        assert.ok(appearance.paletteStyles.includes(`data-oneai-theme="${p.id}"`));
        assert.ok(appearance.tabbySyncStyles.includes(`data-oneai-sync-tabby="${p.id}"`));
    }
    for (const p of light) {
        assert.ok(p.ansi, `light palette ${p.id} must define ANSI colors`);
        for (const key of appearance.terminalAnsiKeys) {
            assert.match(p.ansi[key], /^#[0-9a-f]{6}$/i, `${p.id}.ansi.${key} must be hex`);
        }
    }
});

test('local ledger readers populate updatedAt for stale-error guard across CLIs', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tabby-oneai-baseline-'));
    try {
        const cliHistory = new CliHistory();
        const turn1Ts = Date.parse('2026-12-11T05:00:00.000Z');
        const turn2Start = turn1Ts + 30_000;

        // Claude local JSONL fixture with Turn 1 error
        const claudeFile = path.join(tempDir, 'claude-session.jsonl');
        fs.writeFileSync(claudeFile, [
            JSON.stringify({ type: 'user', timestamp: new Date(turn1Ts - 5000).toISOString(), message: { role: 'user', content: 'run check' } }),
            JSON.stringify({ type: 'system', subtype: 'api_error', timestamp: new Date(turn1Ts).toISOString() }),
        ].join('\n') + '\n');
        fs.utimesSync(claudeFile, new Date(turn1Ts), new Date(turn1Ts));

        const claudeDetail = await cliHistory.details({
            id: 'claude-test-1',
            cwd: tempDir,
            title: 'Claude Test',
            updatedAt: turn1Ts,
            executable: 'claude',
            args: ['--resume', 'claude-test-1'],
            promptFile: claudeFile,
        });
        assert.equal(claudeDetail.hasError, true);
        assert.equal(claudeDetail.updatedAt, turn1Ts);
        // Once Turn 2 begins and completes before disk flush, stale Turn 1 error must NOT override ready!
        assert.equal(
            workspace.resolveLedgerHasError(
                claudeDetail.hasError,
                claudeDetail.updatedAt,
                { turnStartedAt: turn2Start, clearedLedgerUpdatedAt: turn1Ts },
                'ready',
                false,
            ),
            false,
        );

        // Codex local rollout fixture with Turn 1 error
        const codexFile = path.join(tempDir, 'rollout-2026-12-11-019c5f2a-1234-7abc-8def-0123456789ab.jsonl');
        fs.writeFileSync(codexFile, [
            JSON.stringify({ type: 'event_msg', timestamp: new Date(turn1Ts - 5000).toISOString(), payload: { type: 'user_message', message: 'hello' } }),
            JSON.stringify({ type: 'event_msg', timestamp: new Date(turn1Ts).toISOString(), payload: { type: 'error', message: 'Upstream 502' } }),
        ].join('\n') + '\n');
        const codexDetail = await codexData.localDetails(codexFile);
        assert.equal(codexDetail.hasError, true);
        assert.equal(codexDetail.updatedAt, turn1Ts);
        assert.equal(
            workspace.resolveLedgerHasError(
                codexDetail.hasError,
                codexDetail.updatedAt,
                { turnStartedAt: turn2Start, clearedLedgerUpdatedAt: turn1Ts },
                'ready',
                false,
            ),
            false,
        );
    } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
    }
});
