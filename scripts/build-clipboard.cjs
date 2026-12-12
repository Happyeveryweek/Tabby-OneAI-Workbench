const { execFileSync } = require('node:child_process');
const { existsSync } = require('node:fs');
const { join } = require('node:path');

if (process.platform === 'win32') {
    const compiler = ['Framework64', 'Framework']
        .map(dir => join(process.env.SystemRoot, 'Microsoft.NET', dir, 'v4.0.30319', 'csc.exe'))
        .find(file => existsSync(file));
    if (!compiler) throw new Error('Windows build requires the .NET Framework 4 C# compiler');
    execFileSync(compiler, [
        '/nologo', '/optimize+', '/target:exe', '/out:' + join('dist', 'clipboard-image.exe'),
        '/reference:System.Drawing.dll', '/reference:System.Windows.Forms.dll', join('src', 'ClipboardImage.cs'),
    ], { stdio: 'inherit', windowsHide: true });
}
