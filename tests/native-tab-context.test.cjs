'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { resolveNativeTabContext, shellProfileFor } = require('../dist/commands.js');

const projects = [
    { id: 'win-app', name: 'Tabby-OneAI-Workbench', directory: 'E:\\Project\\Tabby-OneAI-Workbench' },
    { id: 'wsl-mv', name: 'KnowVideo', directory: '/home/Project/KnowVideo', distro: 'Ubuntu-24.04' },
    { id: 'wsl-nested', name: 'KnowVideo-Sub', directory: '/home/Project/KnowVideo/sub', distro: 'Ubuntu-24.04' },
];

test('welcome page or empty tab returns undefined so header stays blank', () => {
    assert.equal(resolveNativeTabContext(null, projects), undefined);
    assert.equal(resolveNativeTabContext({ title: 'Welcome' }, projects), undefined);
});

test('project-opened WSL console resolves matched project and WSL kind', () => {
    const profile = shellProfileFor(projects[1]);
    const ctx = resolveNativeTabContext({ title: 'root@Happiness:/home/Project/KnowVideo', profile }, projects);
    assert.ok(ctx);
    assert.equal(ctx.project?.id, 'wsl-mv');
    assert.equal(ctx.kind, 'WSL');
    assert.equal(ctx.isWsl, true);
    assert.equal(ctx.runtimeTag, 'WSL');
});

test('standalone WSL tab outside projects shows WSL distro without fake project', () => {
    const ctx = resolveNativeTabContext({
        title: 'root@Happiness:/tmp',
        profile: {
            id: 'local:wsl',
            type: 'local',
            name: 'WSL / Ubuntu-24.04',
            options: { command: 'wsl.exe', args: ['-d', 'Ubuntu-24.04'] },
        },
    }, projects);
    assert.ok(ctx);
    assert.equal(ctx.project, undefined);
    assert.equal(ctx.kind, 'WSL');
    assert.equal(ctx.headerLabel, 'WSL · Ubuntu-24.04');
    assert.equal(ctx.detail, '/tmp');
});

test('standalone WSL tab cd-ing into nested project matches longest project path', () => {
    const ctx = resolveNativeTabContext({
        title: 'root@Happiness:/home/Project/KnowVideo/sub/src',
        profile: {
            id: 'local:wsl',
            type: 'local',
            name: 'WSL / Ubuntu-24.04',
            options: { command: 'wsl.exe', args: ['-d', 'Ubuntu-24.04'] },
        },
    }, projects);
    assert.ok(ctx);
    assert.equal(ctx.project?.id, 'wsl-nested');
    assert.equal(ctx.kind, 'WSL');
});

test('Windows PowerShell 7 tab resolves PowerShell 7 and matches Windows project by cwd', () => {
    const ctx = resolveNativeTabContext({
        title: 'PowerShell 7',
        profile: {
            id: 'local:pwsh',
            type: 'local',
            name: 'PowerShell 7',
            options: { command: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe', cwd: 'e:\\project\\tabby-oneai-workbench\\src' },
        },
    }, projects);
    assert.ok(ctx);
    assert.equal(ctx.project?.id, 'win-app');
    assert.equal(ctx.kind, 'PowerShell 7');
    assert.equal(ctx.runtimeTag, 'PS7');
});

test('Windows PowerShell 5.1, CMD, Git Bash, SSH, and standalone CLI resolve distinct labels', () => {
    const ps = resolveNativeTabContext({
        profile: { id: 'p1', type: 'local', name: 'PowerShell', options: { command: 'powershell.exe', cwd: 'C:\\Users\\admin' } },
    }, projects);
    assert.equal(ps?.kind, 'PowerShell');
    assert.equal(ps?.headerLabel, 'PowerShell');
    assert.equal(ps?.project, undefined);

    const cmd = resolveNativeTabContext({
        profile: { id: 'p2', type: 'local', name: 'Command Prompt', options: { command: 'cmd.exe' } },
    }, projects);
    assert.equal(cmd?.kind, 'CMD');
    assert.equal(cmd?.headerLabel, 'CMD');

    const gitBash = resolveNativeTabContext({
        profile: { id: 'p3', type: 'local', name: 'Git Bash', options: { command: 'C:\\Program Files\\Git\\bin\\bash.exe' } },
    }, projects);
    assert.equal(gitBash?.kind, 'Git Bash');
    assert.equal(gitBash?.headerLabel, 'Git Bash');

    const ssh = resolveNativeTabContext({
        profile: { id: 'p4', type: 'ssh', name: 'Prod API', options: { user: 'root', host: '10.0.0.8' } },
    }, projects);
    assert.equal(ssh?.kind, 'SSH');
    assert.equal(ssh?.headerLabel, 'SSH · Prod API');
    assert.equal(ssh?.detail, 'root@10.0.0.8');

    const cli = resolveNativeTabContext({
        profile: { id: 'p5', type: 'local', name: 'Codex Standalone', options: { command: 'codex' } },
    }, projects);
    assert.equal(cli?.kind, 'Codex');
    assert.equal(cli?.headerLabel, 'Codex');
});

test('split tab unwraps focused pane context', () => {
    const focusedPane = {
        title: 'PowerShell 7',
        profile: { id: 'p1', type: 'local', name: 'PowerShell 7', options: { command: 'pwsh.exe', cwd: 'C:\\Temp' } },
    };
    const ctx = resolveNativeTabContext({ getFocusedTab: () => focusedPane }, projects);
    assert.equal(ctx?.kind, 'PowerShell 7');
    assert.equal(ctx?.headerLabel, 'PowerShell 7');
});
