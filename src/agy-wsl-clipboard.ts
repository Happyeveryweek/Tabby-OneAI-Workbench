import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { Command, Project } from './commands';
import { runtimeProject } from './commands';

const exec = promisify(execFile);
const wsl = 'wsl.exe';
const probeOptions = { timeout: 12000, windowsHide: true };
const preparedByDistro = new Map<string, Promise<string>>();

const clipboardShim = `#!/bin/bash
set -eu
tool="\${0##*/}"
PATH="\${TABBY_ONEAI_CLIP_PATH:-/usr/local/bin:/usr/bin:/bin}"

clip_mode() {
    list=0 out=0 type='' selection=''
    while [ "$#" -gt 0 ]; do
        case "$tool:$1" in
            wl-paste:-l|wl-paste:--list-types) list=1 ;;
            wl-paste:-t|wl-paste:--type|xclip:-t|xclip:-target)
                [ "$#" -gt 1 ] || return 1
                shift; type="$1" ;;
            wl-paste:--type=*) type="\${1#--type=}" ;;
            wl-paste:-t?*) type="\${1#-t}" ;;
            wl-paste:-n|wl-paste:--no-newline) ;;
            xclip:-o|xclip:-out) out=1 ;;
            xclip:-sel|xclip:-selection)
                [ "$#" -gt 1 ] || return 1
                shift; selection="$1" ;;
            *) return 1 ;;
        esac
        shift
    done
    if [ "$tool" = xclip ]; then
        [ "$out" = 1 ] || return 1
        case "$selection" in c|clipboard) ;; *) return 1 ;; esac
        [ "$type" = TARGETS ] && list=1
    fi
    if [ "$list" = 1 ]; then
        printf list
    else
        case "$tool:$type" in
            wl-paste:) command -v wl-paste >/dev/null && return 1; printf png ;;
            *:image/png|*:image|*:'image/*') printf png ;;
            *) return 1 ;;
        esac
    fi
}

if ! mode=$(clip_mode "$@"); then
    exec "$tool" "$@"
fi

reader=$(readlink -f -- "\${0%/*}/../clipboard-image.exe") || exec "$tool" "$@"
[ -x "$reader" ] || exec "$tool" "$@"

# Preserve native MIME types (including video) and prefer a native image when available.
if [ "$mode" = list ]; then
    types=$(timeout -k 0.1s 0.5s "$tool" "$@" 2>/dev/null) || types=''
    if [ -n "$types" ]; then
        printf '%s\\n' "$types"
        if printf '%s\\n' "$types" | grep -qi '^image/'; then exit 0; fi
    fi
    if (cd / && timeout -k 0.1s 1s "$reader" list 2>/dev/null); then
        printf 'image/png\\n'
    else
        [ -n "$types" ] || exit 1
    fi
    exit 0
fi

# Once a native tool starts streaming, never append a second image on timeout.
windows_png() {
    cd /
    exec timeout -k 0.2s 4s "$reader" png 2>/dev/null
}
command -v "$tool" >/dev/null || windows_png
timeout -k 0.2s 2s "$tool" "$@" 2>/dev/null | {
    LC_ALL=C IFS= read -r -N 1 first || windows_png
    printf '%s' "$first"
    cat
}
`;

const install = `set -eu
umask 077
base="$HOME/.cache/tabby-oneai/clip-bin-v3"
mkdir -p "$base/agy" "$base/pi"
reader=$(wslpath -a -u "$2")
if [ -x "$reader" ]; then
    ln -sfn -- "$reader" "$base/clipboard-image.exe"
    for tool in agy/wl-paste agy/xclip pi/wl-paste; do
        tmp=$(mktemp "$base/$tool.XXXXXX")
        printf "%s" "$1" | base64 -d > "$tmp" && chmod 700 "$tmp" && mv -f -- "$tmp" "$base/$tool" || { rm -f -- "$tmp"; exit 1; }
    done
fi
ps=$(wslpath -a -u "$3") || ps=''
if [ -x "$ps" ]; then ln -sfn -- "$ps" "$base/pi/powershell.exe"; fi
printf "%s\\n" "$base"
`;

function prepareShims(distro: string): Promise<string> {
    const key = distro.toLowerCase();
    const cached = preparedByDistro.get(key);
    if (cached) return cached;
    const task = (async (): Promise<string> => {
        const runtime = runtimeProject(distro);
        const reader = join(__dirname, 'clipboard-image.exe');
        const ps = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
        const { stdout } = await exec(wsl, [
            '--distribution', distro, '--cd', runtime.directory, '--exec', 'bash', '-lc', install, '--',
            Buffer.from(clipboardShim, 'utf8').toString('base64'), reader, ps,
        ], probeOptions);
        const binDir = stdout.trimEnd().split(/\r?\n/).pop();
        if (!binDir?.startsWith('/') || /[:\x00-\x1f\x7f]/.test(binDir)) {
            throw new Error('Invalid WSL clipboard tool directory');
        }
        return binDir;
    })().catch(error => {
        preparedByDistro.delete(key);
        throw error;
    });
    preparedByDistro.set(key, task);
    return task;
}

export async function prepareWslClipboard(project: Project, command: Command, cli: string | undefined): Promise<Command> {
    if (!project.distro || (cli !== 'agy' && cli !== 'pi')) return command;
    try {
        const base = await prepareShims(project.distro);
        return { ...command, wslClipBin: base + '/' + cli };
    } catch {
        return command;
    }
}
