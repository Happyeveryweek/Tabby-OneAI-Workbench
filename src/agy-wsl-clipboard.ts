import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { Project } from './commands';
import { runtimeProject } from './commands';

const exec = promisify(execFile);
const wsl = 'wsl.exe';
const probeOptions = { timeout: 12000, windowsHide: true };

const preparedByDistro = new Map<string, Promise<string>>();

const wlPasteShim = `#!/bin/sh
set -eu
read_windows_image() {
    PS="/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe"
    [ -x "$PS" ] || return 1
    "$PS" -NoProfile -NonInteractive -STA -Command '& {
        param([string]$mode)
        $ErrorActionPreference = "Stop"
        Add-Type -AssemblyName System.Windows.Forms,System.Drawing
        if ($mode -eq "list") {
            if ([System.Windows.Forms.Clipboard]::ContainsImage()) { exit 0 }
            exit 1
        }
        $img = [System.Windows.Forms.Clipboard]::GetImage()
        if (!$img) { exit 1 }
        $stream = [IO.MemoryStream]::new()
        try {
            $img.Save($stream, [System.Drawing.Imaging.ImageFormat]::Png)
            $stream.Position = 0
            $stream.CopyTo([Console]::OpenStandardOutput())
        } finally {
            $stream.Dispose()
            $img.Dispose()
        }
    }' "$1" 2>/dev/null
}

LIST=0
MIME=""
while [ "$#" -gt 0 ]; do
    case "$1" in
        -l|--list-types) LIST=1 ;;
        -t|--type) shift; MIME="\${1:-}" ;;
        --type=*) MIME="\${1#--type=}" ;;
        -n|--no-newline|-p|--primary) ;;
        *) ;;
    esac
    shift || true
done

if [ "$LIST" = "1" ]; then
    read_windows_image list || exit 1
    printf 'image/png\\n'
    exit 0
fi

case "$MIME" in
    ""|image/png|image/*)
        read_windows_image png
        exit 0
        ;;
    *)
        exit 1
        ;;
esac
`;

const xclipShim = `#!/bin/sh
set -eu
SELF_DIR=$(dirname "$0")
REAL_XCLIP=""
for d in /usr/local/bin /usr/bin /bin; do
    if [ -x "$d/xclip" ] && [ "$d/xclip" != "$0" ]; then
        REAL_XCLIP="$d/xclip"
        break
    fi
done
OUT=0
TARGET=""
PREV=""
for arg in "$@"; do
    case "$arg" in
        -o|-out) OUT=1 ;;
    esac
    if [ "$PREV" = "-t" ] || [ "$PREV" = "-target" ]; then
        TARGET="$arg"
        PREV=""
        continue
    fi
    PREV="$arg"
done
if [ "$OUT" = "1" ]; then
    if [ "$TARGET" = "TARGETS" ]; then
        if "$SELF_DIR/wl-paste" --list-types 2>/dev/null; then
            exit 0
        fi
    elif [ "$TARGET" = "image/png" ] || [ "$TARGET" = "image/*" ]; then
        if "$SELF_DIR/wl-paste" --type image/png; then
            exit 0
        fi
    fi
fi
if [ -n "$REAL_XCLIP" ]; then
    exec "$REAL_XCLIP" "$@"
fi
exit 1
`;

export function prepareAgyWslClipboard(project: Project): Promise<string | undefined> {
    const distro = project.distro;
    if (!distro) return Promise.resolve(undefined);
    const key = distro.toLowerCase();
    const cached = preparedByDistro.get(key);
    if (cached) return cached;
    const task = (async (): Promise<string> => {
        const wlB64 = Buffer.from(wlPasteShim, 'utf8').toString('base64');
        const xcB64 = Buffer.from(xclipShim, 'utf8').toString('base64');
        const script = [
            'set -e',
            'bin_dir="$HOME/.cache/tabby-oneai/clip-bin"',
            'mkdir -p "$bin_dir"',
            'printf "%s" "$1" | base64 -d > "$bin_dir/wl-paste"',
            'printf "%s" "$2" | base64 -d > "$bin_dir/xclip"',
            'chmod 755 "$bin_dir/wl-paste" "$bin_dir/xclip"',
            'printf "%s\\n" "$bin_dir"',
        ].join('; ');
        const runtime = runtimeProject(distro);
        const { stdout } = await exec(
            wsl,
            ['--distribution', runtime.distro!, '--cd', runtime.directory, '--exec', 'bash', '-lc', script, '--', wlB64, xcB64],
            probeOptions,
        );
        const binDir = stdout.trimEnd().split(/\r?\n/).pop();
        if (!binDir?.startsWith('/')) {
            throw new Error('Failed to resolve WSL clipboard shim paths');
        }
        return binDir;
    })().catch(error => {
        preparedByDistro.delete(key);
        throw error;
    });
    preparedByDistro.set(key, task);
    return task;
}
