'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const { classifyGitProbeError, gitStatusProbe, parseGitPorcelain, parseGitNumstat } = require('../dist/commands.js');

test('classifyGitProbeError distinguishes permanent not-repo from transient timeout/buffer/WSL errors', () => {
    assert.equal(
        classifyGitProbeError({ code: 128, stderr: 'fatal: not a git repository (or any of the parent directories): .git\n' }),
        'not-repo',
    );
    assert.equal(
        classifyGitProbeError({ killed: true, signal: 'SIGTERM', message: 'Command failed' }),
        'error',
    );
    assert.equal(
        classifyGitProbeError({ code: 'ETIMEDOUT', message: 'timed out' }),
        'error',
    );
    assert.equal(
        classifyGitProbeError({ code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER', message: 'stdout maxBuffer length exceeded' }),
        'error',
    );
    assert.equal(
        classifyGitProbeError({ code: 128, stderr: 'fatal: detected dubious ownership in repository at \'/home/Project/audio-ai\'' }),
        'error',
    );
});

test('parseGitPorcelain and parseGitNumstat handle ahead/behind, untracked, unborn, and detached HEAD', () => {
    const basic = parseGitPorcelain('## main...origin/main [ahead 1, behind 2]\n M a.ts\n?? b.png\n');
    assert.deepEqual(basic, { branch: 'main', changed: 2, ahead: 1, behind: 2 });

    const unborn = parseGitPorcelain('## No commits yet on feat/init\n?? README.md\n');
    assert.deepEqual(unborn, { branch: 'feat/init', changed: 1, ahead: 0, behind: 0 });

    const detached = parseGitPorcelain('## HEAD (no branch)\n');
    assert.deepEqual(detached, { branch: 'HEAD', changed: 0, ahead: 0, behind: 0 });

    const diff = parseGitNumstat('12\t3\tsrc/a.ts\n-\t-\tassets/logo.png\n5\t0\tsrc/b.ts\n');
    assert.deepEqual(diff, { added: 17, deleted: 3 });
});

test('gitStatusProbe returns ok on current workspace repo and not-repo on OS temp directory', async () => {
    const repoRes = await gitStatusProbe({
        id: 'self',
        name: 'Tabby-OneAI-Workbench',
        directory: path.resolve(__dirname, '..'),
    });
    assert.equal(repoRes.kind, 'ok');
    assert.ok(repoRes.status.branch.length > 0);

    const nonRepoRes = await gitStatusProbe({
        id: 'tmp',
        name: 'tmp',
        directory: os.tmpdir(),
    });
    assert.equal(nonRepoRes.kind, 'not-repo');
});
