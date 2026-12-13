import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { win32, posix } from 'node:path';
import { promisify } from 'node:util';
import { cliBrand, cliIcon } from './cli-icons';
import type { LocalProfile } from './host';
import { t } from './i18n';

export interface Project {
    id: string;
    name: string;
    directory: string;
    distro?: string;
}

function stripOuterQuotes(value: string): string {
    const trimmed = value.trim();
    if (trimmed.length >= 2) {
        const quote = trimmed[0];
        if ((quote === '"' || quote === "'") && trimmed[trimmed.length - 1] === quote) {
            return trimmed.slice(1, -1).trim();
        }
    }
    return trimmed;
}

function normalizePosixPath(value: string): string {
    const normalized = posix.normalize((value || '/').replace(/\\/g, '/'));
    return normalized.length > 1 ? normalized.replace(/\/+$/, '') : normalized;
}

function normalizeWindowsPath(value: string): string {
    const normalized = win32.normalize(value.replace(/\//g, '\\'));
    if (/^[a-zA-Z]:\\$/.test(normalized) || /^\\\\[^\\]+\\[^\\]+\\?$/.test(normalized)) return normalized;
    return normalized.replace(/\\+$/, '');
}

export function projectLocation(directory: string, distro?: string): { directory: string; distro?: string } {
    const cleaned = stripOuterQuotes(directory);
    if (!cleaned) return { directory: '', distro };
    const share = cleaned.match(/^(?:\\\\|\/\/)(?:wsl\.localhost|wsl\$)[\\/]([^\\/]+)(.*)$/i);
    if (share) return { distro: share[1], directory: normalizePosixPath(share[2] || '/') };
    if (distro) {
        if (/^[a-zA-Z]:(?:[\\/]|$)/.test(cleaned)) {
            const drive = cleaned[0].toLowerCase();
            const rest = cleaned.slice(2).replace(/\\/g, '/');
            return { distro, directory: normalizePosixPath(`/mnt/${drive}${rest.startsWith('/') ? rest : `/${rest}`}`) };
        }
        return { distro, directory: normalizePosixPath(cleaned) };
    }
    return { directory: normalizeWindowsPath(cleaned), distro: undefined };
}

export async function resolveProjectLocation(directory: string, distro?: string): Promise<{ directory: string; distro?: string }> {
    const cleaned = stripOuterQuotes(directory);
    const base = projectLocation(cleaned, distro);
    if (distro && /^[a-zA-Z]:(?:[\\/]|$)/.test(cleaned) && !/^(?:\\\\|\/\/)(?:wsl\.localhost|wsl\$)[\\/]/i.test(cleaned)) {
        try {
            const winArg = normalizeWindowsPath(cleaned);
            const { stdout } = await exec(wsl, linuxArgs(runtimeProject(distro), 'wslpath', ['-a', '-u', winArg]), probeOptions);
            const converted = stdout.trim();
            if (converted && posix.isAbsolute(converted)) {
                return { distro, directory: normalizePosixPath(converted) };
            }
        } catch { /* Fall back to synchronous drive mapping when WSL translation is unavailable. */ }
    }
    return base;
}

export interface Command {
    executable: string;
    args: string[];
    codexHome?: string;
    env?: Record<string, string>;
    wslClipBin?: string;
}

export const profilePrefix = 'tabby-oneai:';
const powershell = 'pwsh.exe';
const wsl = 'wsl.exe';
const exec = promisify(execFile);
const probeOptions = { timeout: 12000, windowsHide: true };
const quotePS = (value: string) => `'${value.replace(/'/g, "''")}'`;

function encoded(script: string): string[] {
    return ['-NoLogo', '-NoProfile', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')];
}

function linuxArgs(project: Project, command: string, args: string[]): string[] {
    return ['--distribution', project.distro!, '--cd', project.directory, '--exec', command, ...args];
}

export function environment(project: Project): string {
    return project.distro ? `WSL · ${project.distro}` : 'PowerShell 7';
}

export async function distributions(): Promise<string[]> {
    try {
        const { stdout } = await exec(wsl, ['--list', '--quiet'], { ...probeOptions, encoding: 'buffer' });
        const text = stdout.includes(0) ? stdout.toString('utf16le') : stdout.toString('utf8');
        return text.replace(/\uFEFF/g, '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    } catch {
        return [];
    }
}

export async function checkDirectory(project: Project): Promise<void> {
    if (project.distro) {
        if (!posix.isAbsolute(project.directory)) throw new Error(t('请输入 Linux 绝对路径。', 'Please enter a Linux absolute path.'));
        await exec(wsl, linuxArgs(project, 'test', ['-d', project.directory]), probeOptions);
    } else if (!win32.isAbsolute(project.directory) || !(await stat(project.directory)).isDirectory()) {
        throw new Error(t('请选择有效的 Windows 项目目录。', 'Please choose a valid Windows project folder.'));
    }
}

export async function cliDataPathExists(path: string, distro?: string, file = false): Promise<boolean | undefined> {
    if (distro && posix.isAbsolute(path)) {
        try {
            const args = ['-c', 'test "$1" "$2"; printf "%s" "$?"', '--', file ? '-f' : '-d', path];
            const { stdout } = await exec(wsl, linuxArgs(runtimeProject(distro), 'bash', args), probeOptions);
            if (stdout === '0' || stdout === '1') return stdout === '0';
        } catch { /* WSL may be temporarily unavailable. */ }
        return undefined;
    }
    try {
        const entry = await stat(path);
        return file ? entry.isFile() : entry.isDirectory();
    } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        return code === 'ENOENT' || code === 'ENOTDIR' ? false : undefined;
    }
}

const linuxPathPrefix = 'for d in "$HOME/.opencode/bin" "$HOME/.local/bin" "$HOME/.bun/bin" "$HOME/.cargo/bin" "$HOME/bin" "$HOME/.npm-global/bin"; do [ -d "$d" ] && PATH="$d:$PATH"; done; export PATH=$(printf "%s" "$PATH" | awk -v RS=: -v ORS=: \'$0 !~ "^/mnt/[a-zA-Z](/|$)"\' | sed "s/:$//"); ';

export async function detect(project: Project, executable: string): Promise<boolean> {
    try {
        if (project.distro) {
            const linuxCheck = `${linuxPathPrefix}p=$(type -P -- "$1" 2>/dev/null) && [ -n "$p" ] && case "$p" in /mnt/*|*copilot-shim*) exit 1;; esac`;
            await exec(wsl, linuxArgs(project, 'bash', ['-lc', linuxCheck, '--', executable]), probeOptions);
        } else {
            const script = `$cmd = Get-Command -Name ${quotePS(executable)} -CommandType Application,ExternalScript -ErrorAction Stop | Where-Object { $_.Source -notmatch '[\\\\/]copilot-shim[\\\\/]' } | Select-Object -First 1; if (-not $cmd) { throw 'not found' }`;
            await exec(powershell, encoded(script), { ...probeOptions, cwd: project.directory });
        }
        return true;
    } catch {
        return false;
    }
}

export async function detectAvailableCli(distro: string | undefined, executables: readonly string[]): Promise<string[]> {
    const probe = 'tabby-oneai:';
    const windowsScript = `foreach ($name in @(${executables.map(quotePS).join(', ')})) {
        $cmd = Get-Command -Name $name -CommandType Application,ExternalScript -ErrorAction SilentlyContinue | Where-Object { $_.Source -notmatch '[\\\\/]copilot-shim[\\\\/]' } | Select-Object -First 1
        if ($cmd) {
            [Console]::WriteLine('${probe}' + $name)
        }
    }
    exit 0`;
    const linuxScript = `${linuxPathPrefix}for name in "$@"; do
        p=$(type -P -- "$name" 2>/dev/null) || continue
        case "$p" in /mnt/*|*copilot-shim*) continue;; esac
        printf '${probe}%s\\n' "$name"
    done`;
    const { stdout } = distro
        ? await exec(wsl, linuxArgs(runtimeProject(distro), 'bash', ['-lc', linuxScript, '--', ...executables]), probeOptions)
        : await exec(powershell, encoded(windowsScript), { ...probeOptions, cwd: homedir() });
    const matches = new Set(stdout.split(/\r?\n/));
    return executables.filter(name => matches.has(probe + name));
}

export interface GitStatus {
    branch: string;
    changed: number;
    added: number;
    deleted: number;
    ahead: number;
    behind: number;
}

export function parseGitPorcelain(output: string): Pick<GitStatus, 'branch' | 'changed' | 'ahead' | 'behind'> {
    const lines = output.split(/\r?\n/);
    let branch = '';
    let ahead = 0;
    let behind = 0;
    let changed = 0;
    for (const line of lines) {
        if (!line) continue;
        if (line.startsWith('## ')) {
            const header = line.slice(3).trim();
            const bracket = header.match(/\[([^\]]+)\]\s*$/);
            if (bracket) {
                const a = bracket[1].match(/\bahead\s+(\d+)/i);
                const b = bracket[1].match(/\bbehind\s+(\d+)/i);
                if (a) ahead = Number(a[1]) || 0;
                if (b) behind = Number(b[1]) || 0;
            }
            const clean = header.replace(/\s*\[[^\]]+\]\s*$/, '').trim();
            const unborn = clean.match(/^(?:No commits yet on|Initial commit on)\s+(.+)$/i);
            if (unborn) {
                branch = unborn[1].trim();
            } else if (/^HEAD\s*\(no branch\)/i.test(clean)) {
                branch = 'HEAD';
            } else {
                branch = clean.split('...')[0].trim();
            }
            continue;
        }
        if (line.length >= 3) changed++;
    }
    return { branch, changed, ahead, behind };
}

export function parseGitNumstat(output: string): { added: number; deleted: number } {
    let added = 0;
    let deleted = 0;
    for (const line of output.split(/\r?\n/)) {
        const match = /^(\d+)\t(\d+)\t/.exec(line);
        if (!match) continue;
        added += Number(match[1]) || 0;
        deleted += Number(match[2]) || 0;
    }
    return { added, deleted };
}

export type GitProbeResult =
    | { kind: 'ok'; status: GitStatus }
    | { kind: 'not-repo' }
    | { kind: 'error'; reason: string };

export function classifyGitProbeError(error: unknown): 'not-repo' | 'error' {
    const err = error as { killed?: boolean; signal?: string; code?: string | number; stderr?: string | Buffer; stdout?: string | Buffer; message?: string } | null | undefined;
    if (!err) return 'error';
    if (err.killed || err.signal || err.code === 'ETIMEDOUT') return 'error';
    const text = [
        typeof err.stderr === 'string' ? err.stderr : Buffer.isBuffer(err.stderr) ? err.stderr.toString('utf8') : '',
        typeof err.stdout === 'string' ? err.stdout : Buffer.isBuffer(err.stdout) ? err.stdout.toString('utf8') : '',
        typeof err.message === 'string' ? err.message : '',
    ].join('\n');
    if (/maxBuffer/i.test(text)) return 'error';
    if (/not a git repository/i.test(text)) return 'not-repo';
    return 'error';
}

const gitStatusMarker = '---ONEAI-DIFF---';
const gitSafeConfig = ['-c', 'safe.directory=*'];
const gitProbeOptions = { timeout: 12000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 };

export async function gitStatusProbe(project: Project): Promise<GitProbeResult> {
    try {
        if (project.distro) {
            const script = [
                "s=$(git -c 'safe.directory=*' --no-optional-locks status --porcelain=v1 -b 2>&1)",
                'rc=$?',
                'if [ "$rc" -ne 0 ]; then printf "%s\\n" "$s" >&2; exit "$rc"; fi',
                'printf "%s\\n" "$s"',
                `if [ "$(printf '%s\\n' "$s" | wc -l)" -gt 1 ]; then printf '%s\\n' '${gitStatusMarker}'; git -c 'safe.directory=*' --no-optional-locks diff --numstat HEAD 2>/dev/null || git -c 'safe.directory=*' --no-optional-locks diff --numstat 2>/dev/null || true; fi`,
            ].join('; ');
            const { stdout } = await exec(wsl, linuxArgs(project, 'sh', ['-c', script]), gitProbeOptions);
            const [statusPart, diffPart = ''] = stdout.split(gitStatusMarker);
            const base = parseGitPorcelain(statusPart);
            if (!base.branch && !base.changed && !base.ahead && !base.behind) return { kind: 'error', reason: 'empty-output' };
            const diff = base.changed > 0 ? parseGitNumstat(diffPart) : { added: 0, deleted: 0 };
            return { kind: 'ok', status: { ...base, ...diff } };
        }
        const { stdout } = await exec('git.exe', [...gitSafeConfig, '--no-optional-locks', 'status', '--porcelain=v1', '-b'], { ...gitProbeOptions, cwd: project.directory });
        const base = parseGitPorcelain(stdout);
        if (!base.branch && !base.changed && !base.ahead && !base.behind) return { kind: 'error', reason: 'empty-output' };
        let diff = { added: 0, deleted: 0 };
        if (base.changed > 0) {
            const numstat = await exec('git.exe', [...gitSafeConfig, '--no-optional-locks', 'diff', '--numstat', 'HEAD'], { ...gitProbeOptions, cwd: project.directory })
                .catch(() => exec('git.exe', [...gitSafeConfig, '--no-optional-locks', 'diff', '--numstat'], { ...gitProbeOptions, cwd: project.directory }))
                .then(res => res.stdout)
                .catch(() => '');
            diff = parseGitNumstat(numstat);
        }
        return { kind: 'ok', status: { ...base, ...diff } };
    } catch (error) {
        const kind = classifyGitProbeError(error);
        if (kind === 'not-repo') return { kind: 'not-repo' };
        const message = error instanceof Error ? error.message : String(error);
        return { kind: 'error', reason: message.slice(0, 200) };
    }
}

export async function gitStatus(project: Project): Promise<GitStatus | undefined> {
    const result = await gitStatusProbe(project);
    return result.kind === 'ok' ? result.status : undefined;
}

export async function gitBranch(project: Project): Promise<string> {
    try {
        const args = [...gitSafeConfig, '--no-optional-locks', 'branch', '--show-current'];
        const { stdout } = project.distro
            ? await exec(wsl, linuxArgs(project, 'git', args), gitProbeOptions)
            : await exec('git.exe', args, { ...gitProbeOptions, cwd: project.directory });
        return stdout.trim();
    } catch {
        return '';
    }
}

export function commandFor(project: Project, command: Command): LocalProfile['options'] {
    const invocation = [command.executable, ...command.args];
    const env = command.codexHome ? { ...command.env, CODEX_HOME: command.codexHome } : command.env;
    const variables = Object.entries(env ?? {}).map(([key, value]) => `${key}=${value}`);
    // Pi only needs missing tools. agy delegates through wrappers that try its native tools first.
    const wslScript = command.wslClipBin
        ? `${linuxPathPrefix}export TABBY_ONEAI_CLIP_PATH="$PATH"; case "$1" in */pi) export PATH="$PATH:$1" ;; *) export PATH="$1:$PATH" ;; esac; shift; exec "$@"`
        : `${linuxPathPrefix}exec "$@"`;
    return project.distro
        ? { command: wsl, args: linuxArgs(project, 'bash', ['-lc', wslScript, '--', ...(command.wslClipBin ? [command.wslClipBin] : []), ...(variables.length ? ['env', ...variables] : []), ...invocation]) }
        : {
            command: powershell,
            args: encoded(`& ${invocation.map(quotePS).join(' ')}; exit $LASTEXITCODE`),
            cwd: project.directory,
            env,
        };
}

export function terminalCommand(project: Project): Command {
    return project.distro ? { executable: 'bash', args: ['-l'] } : { executable: powershell, args: ['-NoLogo'] };
}

export function profileFor(
    id: string,
    title: string,
    project: Project,
    command: Command,
    color?: string,
    behaviorOnSessionEnd: LocalProfile['behaviorOnSessionEnd'] = 'close',
): LocalProfile {
    return {
        id: profilePrefix + id, type: 'local', name: title,
        icon: cliIcon(command.executable), color,
        disableDynamicTitle: true, behaviorOnSessionEnd, options: commandFor(project, command),
    };
}

export interface NativeTabContext {
    project?: Project;
    kind: string;
    headerLabel: string;
    runtimeTag?: string;
    isWsl?: boolean;
    detail?: string;
    tooltip: string;
}

const shellProfilePrefix = 'tabby-oneai-shell:';

function stripQuotes(value: string): string {
    const trimmed = value.trim();
    if (trimmed.length >= 2 && ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'")))) {
        return trimmed.slice(1, -1);
    }
    return trimmed;
}

function normalizeWinDir(value: string): string {
    const cleaned = stripQuotes(value).replace(/^\\\\\?\\/, '').replace(/\//g, '\\').replace(/\\+$/, '');
    return cleaned.length === 2 && cleaned[1] === ':' ? `${cleaned}\\` : cleaned;
}

function normalizePosixDir(value: string): string {
    const cleaned = stripQuotes(value).replace(/\/+$/, '');
    return cleaned || '/';
}

function parseArgValue(args: readonly string[], flags: readonly string[]): string | undefined {
    for (let i = 0; i < args.length; i++) {
        const arg = args[i];
        if (flags.includes(arg) && i + 1 < args.length) return stripQuotes(args[i + 1]);
        for (const flag of flags) {
            if (arg.startsWith(`${flag}=`)) return stripQuotes(arg.slice(flag.length + 1));
        }
    }
    return undefined;
}

function extractLivePosixPath(title: string): string | undefined {
    const match = title.match(/(?:^|[\s:])(\/(?:[^\s]+)?)$/);
    return match ? normalizePosixDir(match[1]) : undefined;
}

function extractLiveWinPath(title: string): string | undefined {
    const match = title.match(/([A-Za-z]:\\[^|<>?"*\r\n]*)/);
    return match ? normalizeWinDir(match[1].trim()) : undefined;
}

function extractWslDistroFromName(name: string): string | undefined {
    const slash = name.match(/^WSL\s*[/·:-]\s*(.+)$/i);
    if (slash) return slash[1].trim();
    const paren = name.match(/^(.+?)\s*\(WSL\)$/i);
    if (paren) return paren[1].trim();
    return undefined;
}

function matchProjectByPath(
    projects: readonly Project[],
    candidatePath: string | undefined,
    isWsl: boolean,
    distro?: string,
): Project | undefined {
    if (!candidatePath) return undefined;
    let best: Project | undefined;
    let bestLen = -1;
    if (isWsl) {
        const target = normalizePosixDir(candidatePath);
        for (const project of projects) {
            if (!project.distro) continue;
            if (distro && project.distro.toLowerCase() !== distro.toLowerCase()) continue;
            const base = normalizePosixDir(project.directory);
            const matches = base === '/' ? target.startsWith('/') : (target === base || target.startsWith(`${base}/`));
            if (matches && base.length > bestLen) {
                best = project;
                bestLen = base.length;
            }
        }
        return best;
    }
    const target = normalizeWinDir(candidatePath).toLowerCase();
    for (const project of projects) {
        if (project.distro) continue;
        const base = normalizeWinDir(project.directory).toLowerCase();
        const prefix = base.endsWith('\\') ? base : `${base}\\`;
        if ((target === base || target.startsWith(prefix)) && base.length > bestLen) {
            best = project;
            bestLen = base.length;
        }
    }
    return best;
}

type TabProfileLike = {
    id?: string;
    type?: string;
    name?: string;
    options?: Record<string, unknown>;
};

export function resolveNativeTabContext(
    tab: {
        title?: string;
        customTitle?: string;
        profile?: TabProfileLike;
        session?: unknown;
        getFocusedTab?: () => { title?: string; customTitle?: string; profile?: TabProfileLike; session?: unknown } | null;
    } | null | undefined,
    projects: readonly Project[],
    hasMultipleDistros = false,
): NativeTabContext | undefined {
    const focused = tab?.getFocusedTab?.() ?? tab;
    if (!focused) return undefined;
    const profile = focused.profile;
    if (!profile && !focused.session) return undefined;

    const profileId = typeof profile?.id === 'string' ? profile.id : '';
    const profileType = typeof profile?.type === 'string' ? profile.type.toLowerCase() : '';
    const profileName = typeof profile?.name === 'string' ? profile.name.trim() : '';
    const options = profile?.options;
    const command = typeof options?.command === 'string' ? options.command.trim() : '';
    const args = Array.isArray(options?.args) ? options.args.filter((item): item is string => typeof item === 'string') : [];
    const cwd = typeof options?.cwd === 'string' ? options.cwd.trim() : '';
    const tabTitle = (typeof focused.title === 'string' ? focused.title : '').trim();
    const cmdBase = command ? win32.basename(command.replace(/\//g, '\\')).replace(/\.(exe|cmd|bat)$/i, '').toLowerCase() : '';

    const shellProject = profileId.startsWith(shellProfilePrefix)
        ? projects.find(item => item.id === profileId.slice(shellProfilePrefix.length))
        : undefined;

    if (profileType === 'ssh' || cmdBase === 'ssh') {
        const host = typeof options?.host === 'string' ? options.host.trim() : '';
        const user = typeof options?.user === 'string' ? options.user.trim() : '';
        const target = user && host ? `${user}@${host}` : (host || profileName);
        const cleanName = profileName && profileName.toLowerCase() !== 'ssh' ? profileName : '';
        const headerLabel = cleanName ? `SSH · ${cleanName}` : (target ? `SSH · ${target}` : 'SSH');
        const detail = target || cleanName || undefined;
        return {
            kind: 'SSH',
            headerLabel,
            runtimeTag: 'SSH',
            detail,
            tooltip: detail ? `SSH · ${detail}` : 'SSH',
        };
    }

    if (profileType === 'serial' || profileType === 'telnet') {
        const kind = profileType === 'serial' ? 'Serial' : 'Telnet';
        const headerLabel = profileName || kind;
        return {
            kind,
            headerLabel,
            runtimeTag: kind,
            detail: profileName && profileName !== kind ? profileName : undefined,
            tooltip: headerLabel,
        };
    }

    const isWsl = cmdBase === 'wsl' || profileType.includes('wsl') || Boolean(shellProject?.distro) || /\bwsl\b/i.test(profileName);
    if (isWsl) {
        const distro = parseArgValue(args, ['-d', '--distribution'])
            || shellProject?.distro
            || extractWslDistroFromName(profileName);
        const wslCd = parseArgValue(args, ['--cd']);
        const livePosix = extractLivePosixPath(tabTitle);
        const candidatePath = livePosix || wslCd || (shellProject?.distro ? shellProject.directory : undefined);
        const matched = matchProjectByPath(projects, livePosix, true, distro)
            ?? shellProject
            ?? matchProjectByPath(projects, wslCd, true, distro);
        const runtimeTag = distro && hasMultipleDistros ? `WSL · ${distro}` : 'WSL';
        const headerLabel = distro ? `WSL · ${distro}` : 'WSL';
        const detail = candidatePath || distro || undefined;
        return {
            project: matched,
            kind: 'WSL',
            headerLabel,
            runtimeTag,
            isWsl: true,
            detail,
            tooltip: matched
                ? `${matched.name} · ${environment(matched)} · ${matched.directory}`
                : [headerLabel, candidatePath].filter(Boolean).join(' · '),
        };
    }

    let kind = 'Shell';
    let runtimeTag: string | undefined;
    let headerLabel = profileName || 'Shell';

    if (cmdBase === 'pwsh' || /\b(?:pwsh|powershell\s*7)\b/i.test(profileName)) {
        kind = 'PowerShell 7';
        runtimeTag = 'PS7';
        headerLabel = 'PowerShell 7';
    } else if (cmdBase === 'powershell' || /\bpowershell\b/i.test(profileName)) {
        kind = 'PowerShell';
        runtimeTag = 'PS';
        headerLabel = 'PowerShell';
    } else if (cmdBase === 'cmd' || /\bcmd\b|command prompt/i.test(profileName)) {
        kind = 'CMD';
        runtimeTag = 'CMD';
        headerLabel = 'CMD';
    } else if (cmdBase === 'git-bash' || (cmdBase === 'bash' && /[\\/]git[\\/]/i.test(command)) || /\bgit\s*bash\b/i.test(profileName)) {
        kind = 'Git Bash';
        runtimeTag = 'Bash';
        headerLabel = 'Git Bash';
    } else if (cmdBase === 'bash' || cmdBase === 'zsh' || cmdBase === 'fish' || cmdBase === 'nu') {
        kind = cmdBase === 'nu' ? 'Nushell' : cmdBase[0].toUpperCase() + cmdBase.slice(1);
        runtimeTag = kind;
        headerLabel = kind;
    } else {
        const cli = cmdBase ? cliBrand(cmdBase) : undefined;
        if (cli) {
            kind = cli.name;
            headerLabel = cli.name;
        } else if (profileName) {
            kind = profileName;
            headerLabel = profileName;
        } else if (cmdBase) {
            kind = cmdBase;
            headerLabel = cmdBase;
        }
    }

    const liveWin = extractLiveWinPath(tabTitle);
    const candidatePath = liveWin || (cwd ? normalizeWinDir(cwd) : undefined) || (!shellProject?.distro ? shellProject?.directory : undefined);
    const matched = matchProjectByPath(projects, liveWin, false)
        ?? shellProject
        ?? matchProjectByPath(projects, cwd, false);
    const detail = candidatePath || (profileName && profileName !== kind ? profileName : undefined);
    return {
        project: matched,
        kind,
        headerLabel,
        runtimeTag,
        isWsl: false,
        detail,
        tooltip: matched
            ? `${matched.name} · ${kind} · ${matched.directory}`
            : [headerLabel, candidatePath].filter(Boolean).join(' · '),
    };
}

export function shellProfileFor(project: Project): LocalProfile {
    if (project.distro) {
        return {
            id: `tabby-oneai-shell:${project.id}`,
            type: 'local',
            name: `${project.name} · WSL`,
            icon: 'fas fa-terminal',
            disableDynamicTitle: false,
            behaviorOnSessionEnd: 'close',
            options: {
                command: wsl,
                args: ['--distribution', project.distro, '--cd', project.directory],
            },
        };
    }
    return {
        id: `tabby-oneai-shell:${project.id}`,
        type: 'local',
        name: `${project.name} · PS7`,
        icon: 'fas fa-terminal',
        disableDynamicTitle: false,
        behaviorOnSessionEnd: 'close',
        options: {
            command: powershell,
            args: ['-NoLogo'],
            cwd: project.directory,
        },
    };
}

export function runtimeProject(distro?: string): Project {
    return { id: '', name: '', directory: distro ? '/' : homedir(), distro };
}

export async function cliSessionHomes(distro?: string): Promise<{ pi: string; kimi: string; kimiCode: string; agy: string; claude: string; grok: string; copilot: string }> {
    if (!distro) return {
        pi: win32.resolve(process.env.PI_CODING_AGENT_DIR || win32.join(homedir(), '.pi', 'agent')),
        kimi: win32.resolve(process.env.KIMI_SHARE_DIR || win32.join(homedir(), '.kimi')),
        kimiCode: win32.resolve(process.env.KIMI_CODE_HOME || win32.join(homedir(), '.kimi-code')),
        agy: win32.join(homedir(), '.gemini', 'antigravity-cli'),
        claude: win32.resolve(process.env.CLAUDE_CONFIG_DIR || win32.join(homedir(), '.claude')),
        grok: win32.resolve(process.env.GROK_HOME || win32.join(homedir(), '.grok')),
        copilot: win32.resolve(process.env.COPILOT_HOME || win32.join(homedir(), '.copilot')),
    };
    const script = 'printf "tabby-home\\t%s\\t%s\\t%s\\t%s\\t%s\\t%s\\t%s\\n" "${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}" "${KIMI_SHARE_DIR:-$HOME/.kimi}" "$HOME/.gemini/antigravity-cli" "${CLAUDE_CONFIG_DIR:-$HOME/.claude}" "${KIMI_CODE_HOME:-$HOME/.kimi-code}" "${GROK_HOME:-$HOME/.grok}" "${COPILOT_HOME:-$HOME/.copilot}"';
    const { stdout } = await exec(wsl, linuxArgs(runtimeProject(distro), 'bash', ['-lc', script]), probeOptions);
    const [, pi, kimi, agy, claude, kimiCode, grok, copilot] = stdout.split(/\r?\n/).find(line => line.startsWith('tabby-home\t'))?.split('\t') ?? [];
    if (![pi, kimi, agy, claude, kimiCode, grok, copilot].every(value => value && posix.isAbsolute(value))) throw new Error(t('无法读取 WSL 的 CLI 会话目录。', 'Unable to read WSL CLI session directories.'));
    return { pi, kimi, agy, claude, kimiCode, grok, copilot };
}

export async function localReadPath(path: string, distro?: string): Promise<string> {
    if (!distro) return path;
    try {
        const { stdout } = await exec(wsl, linuxArgs(runtimeProject(distro), 'wslpath', ['-w', path]), probeOptions);
        const translated = stdout.trim();
        if (win32.isAbsolute(translated)) return translated;
    } catch { /* Older WSL versions can still expose the distribution share. */ }
    return `\\\\wsl.localhost\\${distro}${path.replace(/\//g, '\\')}`;
}

const unsafeWindowsExecPattern = /\.(?:exe|bat|cmd|com|msi|ps1|vbs|vbe|js|jse|wsf|wsh|scr|lnk|pif|reg|hta)$/i;

function posixToWslWindowsPath(normalizedPosix: string, distro: string): string {
    const mnt = /^\/mnt\/([a-zA-Z])(?:\/(.*))?$/.exec(normalizedPosix);
    if (mnt) {
        const drive = mnt[1].toUpperCase();
        const rest = (mnt[2] ?? '').replace(/\//g, '\\');
        return rest ? `${drive}:\\${rest}` : `${drive}:\\`;
    }
    return `\\\\wsl.localhost\\${distro}${normalizedPosix.replace(/\//g, '\\')}`;
}

export function wslFileUriToWindowsPath(
    uri: string,
    distro: string,
    pathExists: (candidate: string) => boolean = existsSync,
): { path: string; unsafeExecutable: boolean } | undefined {
    const cleanDistro = distro.trim();
    if (!cleanDistro || /[\\/]/.test(cleanDistro)) return undefined;
    let url: URL;
    try {
        url = new URL(uri.trim());
    } catch {
        return undefined;
    }
    if (url.protocol !== 'file:') return undefined;
    // Only translate local file:// URIs (reject arbitrary remote SMB hosts).
    if (url.host && url.host.toLowerCase() !== 'localhost') return undefined;
    let decoded: string;
    try {
        decoded = decodeURIComponent(url.pathname);
    } catch {
        return undefined;
    }
    if (!decoded || decoded.includes('\0')) return undefined;
    // Leave native Windows drive file URIs (/C:/...) untouched.
    if (/^\/[a-zA-Z]:[\\/]/.test(decoded)) return undefined;
    const normalized = posix.normalize(decoded);
    if (!normalized.startsWith('/')) return undefined;

    let resolved = posixToWslWindowsPath(normalized, cleanDistro);
    const lineSuffix = /:\d+(?::\d+)?$/.exec(normalized);
    if (lineSuffix) {
        const withoutLine = normalized.slice(0, -lineSuffix[0].length);
        if (withoutLine.startsWith('/')) {
            const candidate = posixToWslWindowsPath(withoutLine, cleanDistro);
            try {
                if (!pathExists(resolved) && pathExists(candidate)) resolved = candidate;
            } catch { /* Keep original path when stat fails. */ }
        }
    }
    return { path: resolved, unsafeExecutable: unsafeWindowsExecPattern.test(resolved) };
}

export async function readCliOutput(project: Project, command: Command): Promise<string> {
    const plan = commandFor(project, command);
    const { stdout } = await exec(plan.command, plan.args, { ...probeOptions, cwd: plan.cwd,
        env: plan.env && { ...process.env, ...plan.env }, maxBuffer: 32 * 1024 * 1024 });
    return stdout.trim();
}

export async function readAgyUsage(project: Project, executable = 'agy', env?: Record<string, string>): Promise<string> {
    const mergedEnv = env ? { ...process.env, ...env } : undefined;
    const baseOptions = {
        timeout: 45_000,
        windowsHide: true,
        maxBuffer: 4 * 1024 * 1024,
    };
    if (!project.distro) {
        try {
            const { stdout } = await exec(executable, ['usage', '--json'], {
                ...baseOptions,
                cwd: project.directory,
                env: mergedEnv,
            });
            return stdout.trim();
        } catch {
            // Fall back to PowerShell when executable is a .cmd/.ps1 shim or alias.
        }
    }
    const plan = commandFor(project, { executable, args: ['usage', '--json'], env });
    const { stdout } = await exec(plan.command, plan.args, {
        ...baseOptions,
        cwd: plan.cwd,
        env: plan.env && { ...process.env, ...plan.env },
    });
    return stdout.trim();
}

export async function supportsAgyStatusSettings(project: Project, executable: string): Promise<boolean> {
    const plan = commandFor(project, { executable, args: ['--help'] });
    try {
        const result = await exec(plan.command, plan.args, { ...probeOptions, cwd: plan.cwd });
        return /(?:^|\s)--settings(?:\s|=)/m.test(result.stdout + '\n' + result.stderr);
    } catch (error) {
        const output = error as { stdout?: string; stderr?: string };
        return /(?:^|\s)--settings(?:\s|=)/m.test((output.stdout ?? '') + '\n' + (output.stderr ?? ''));
    }
}

export async function agyRuntimePaths(project: Project, paths: string[]): Promise<{ settings: string; native: string[] }> {
    const { distro } = project;
    if (!distro) return { settings: win32.join(homedir(), '.gemini', 'antigravity-cli', 'settings.json'), native: paths };
    const script = 'printf "%s\\n" "$HOME/.gemini/antigravity-cli/settings.json"; for path in "$@"; do wslpath -a -u "$path" || exit; done';
    const { stdout } = await exec(wsl, linuxArgs(project, 'bash', ['-lc', script, '--', ...paths]), probeOptions);
    const lines = stdout.trimEnd().split(/\r?\n/).slice(-paths.length - 1);
    const [settings, ...native] = lines;
    if (native.length !== paths.length || !lines.every(value => posix.isAbsolute(value))) throw new Error(t('无法定位 Antigravity 状态栏路径。', 'Unable to locate Antigravity status path.'));
    return { settings: await localReadPath(settings, distro), native };
}

export async function defaultCodexHome(distro?: string): Promise<string> {
    if (!distro) return win32.resolve(process.env.CODEX_HOME || win32.join(homedir(), '.codex'));
    const { stdout } = await exec(wsl, linuxArgs(runtimeProject(distro), 'bash', ['-lc', 'printf "\\n%s\\n" "${CODEX_HOME:-$HOME/.codex}"']), probeOptions);
    const home = stdout.trim().split(/\r?\n/).pop() ?? '';
    if (!posix.isAbsolute(home)) throw new Error(t('无法读取 WSL 的 Codex 默认目录。', 'Unable to read default WSL Codex directory.'));
    return posix.normalize(home);
}

export async function ensureCodexHome(directory: string, distro?: string): Promise<void> {
    if (distro) {
        await exec(wsl, linuxArgs(runtimeProject(distro), 'mkdir', ['-p', '--', directory]), probeOptions);
    } else {
        await mkdir(directory, { recursive: true });
    }
}
