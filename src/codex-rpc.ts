import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { commandFor, runtimeProject } from './commands';
import { json } from './codex-data';

interface Request { method: string; params?: object; }

export interface CodexRpcOptions {
    timeoutMs?: number;
}

export interface CodexRpcOutcome<T> {
    result?: T;
    error?: string;
    timedOut?: boolean;
}

// The installed Codex handles authentication and all protocol I/O. Its stdout is never logged.
export async function codexReadDetailed<T>(
    directory: string,
    distro: string | undefined,
    requests: Request[],
    options?: CodexRpcOptions,
): Promise<CodexRpcOutcome<T>[]> {
    const timeoutMs = options?.timeoutMs && options.timeoutMs > 0 ? options.timeoutMs : 15_000;
    const plan = commandFor(runtimeProject(distro), { executable: 'codex', codexHome: directory, args: ['app-server', '--listen', 'stdio://'] });
    const child = spawn(plan.command, plan.args, { cwd: plan.cwd, env: { ...process.env, ...plan.env }, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    const promises = new Map<number, (outcome: CodexRpcOutcome<any>) => void>();
    let next = 0;
    let closed = false;
    let timedOut = false;
    let closeError: string | undefined;
    const finish = (reason?: CodexRpcOutcome<any>) => {
        if (closed) return;
        closed = true;
        if (reason?.timedOut) timedOut = true;
        if (reason?.error && !closeError) closeError = reason.error;
        const fallback: CodexRpcOutcome<any> = timedOut
            ? { timedOut: true }
            : (closeError ? { error: closeError } : {});
        for (const resolve of promises.values()) resolve(fallback);
        promises.clear();
    };
    const timeout = setTimeout(() => {
        finish({ timedOut: true });
        try { child.kill(); } catch { /* Process may have already exited. */ }
    }, timeoutMs);
    child.on('error', err => finish({ error: err?.message || 'spawn error' }));
    child.on('close', () => finish());
    child.stdin.on('error', err => finish({ error: err?.message || 'stdin error' }));
    child.stdout.on('error', err => finish({ error: err?.message || 'stdout error' }));
    lines.on('error', err => finish({ error: err?.message || 'read error' }));
    lines.on('line', line => {
        const reply = json(line);
        if (typeof reply?.id !== 'number' || !('result' in reply || 'error' in reply)) return;
        const resolve = promises.get(reply.id);
        promises.delete(reply.id);
        if (!resolve) return;
        if ('error' in reply && reply.error) {
            const msg = typeof reply.error?.message === 'string' && reply.error.message.trim()
                ? reply.error.message.trim()
                : 'RPC error';
            resolve({ error: msg });
            return;
        }
        resolve({ result: reply.result });
    });
    const call = (request: Request) => new Promise<CodexRpcOutcome<any>>(resolve => {
        if (closed) {
            return resolve(timedOut ? { timedOut: true } : (closeError ? { error: closeError } : {}));
        }
        const id = ++next;
        promises.set(id, resolve);
        try {
            child.stdin.write(JSON.stringify({ id, ...request }) + '\n');
        } catch (err) {
            promises.delete(id);
            resolve({ error: err instanceof Error ? err.message : 'write error' });
        }
    });
    try {
        const ready = await call({
            method: 'initialize',
            params: { clientInfo: { name: 'tabby-oneai', title: 'Tabby OneAI', version: require('../package.json').version }, capabilities: null },
        });
        if (!ready.result || closed) {
            const fail: CodexRpcOutcome<T> = ready.timedOut || timedOut
                ? { timedOut: true }
                : { error: ready.error ?? closeError };
            return requests.map(() => ({ ...fail }));
        }
        child.stdin.write('{"method":"initialized"}\n');
        return await Promise.all(requests.map(call));
    } finally {
        clearTimeout(timeout);
        lines.close();
        try { child.stdin.end(); } catch { /* Ignore closed pipe. */ }
        const kill = setTimeout(() => { try { child.kill(); } catch { /* Ignore exit race. */ } }, 1200);
        child.once('close', () => clearTimeout(kill));
    }
}

export async function codexRead<T>(
    directory: string,
    distro: string | undefined,
    requests: Request[],
    options?: CodexRpcOptions,
): Promise<(T | undefined)[]> {
    const outcomes = await codexReadDetailed<T>(directory, distro, requests, options);
    return outcomes.map(item => item.result);
}
