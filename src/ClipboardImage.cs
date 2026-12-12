using System;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

// One read per WSL clipboard request. Never put binary data through a text writer.
internal static class ClipboardImage
{
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern uint RegisterClipboardFormat(string name);
    [DllImport("user32.dll")]
    private static extern bool IsClipboardFormatAvailable(uint format);
    [DllImport("user32.dll")]
    private static extern bool OpenClipboard(IntPtr owner);
    [DllImport("user32.dll")]
    private static extern bool CloseClipboard();
    [DllImport("user32.dll")]
    private static extern IntPtr GetClipboardData(uint format);
    [DllImport("kernel32.dll")]
    private static extern UIntPtr GlobalSize(IntPtr handle);
    [DllImport("kernel32.dll")]
    private static extern IntPtr GlobalLock(IntPtr handle);
    [DllImport("kernel32.dll")]
    private static extern bool GlobalUnlock(IntPtr handle);

    // Some screenshot tools publish a PNG stream without a Windows bitmap.
    private static byte[] ReadPng(uint format)
    {
        if (!IsClipboardFormatAvailable(format) || !OpenClipboard(IntPtr.Zero)) return null;
        try {
            var handle = GetClipboardData(format);
            if (handle == IntPtr.Zero) return null;
            var size = GlobalSize(handle).ToUInt64();
            if (size < 33 || size > 128 * 1024 * 1024) return null;
            var data = GlobalLock(handle);
            if (data == IntPtr.Zero) return null;
            try {
                if (Marshal.ReadInt64(data) != 0x0a1a0a0d474e5089L) return null;
                var png = new byte[(int)size];
                Marshal.Copy(data, png, 0, png.Length);
                return png;
            } finally {
                GlobalUnlock(handle);
            }
        } finally {
            CloseClipboard();
        }
    }

    [STAThread]
    private static int Main(string[] args)
    {
        if (args.Length != 1 || (args[0] != "list" && args[0] != "png")) return 2;
        try {
            var png = RegisterClipboardFormat("PNG");
            var mime = RegisterClipboardFormat("image/png");
            if (args[0] == "list") {
                // CF_BITMAP, CF_DIB, CF_DIBV5. Listing formats never encodes pixels.
                return IsClipboardFormatAvailable(png) || IsClipboardFormatAvailable(mime)
                    || IsClipboardFormatAvailable(2) || IsClipboardFormatAvailable(8)
                    || IsClipboardFormatAvailable(17) ? 0 : 1;
            }
            for (int attempt = 0; attempt < 3; attempt++) {
                if (attempt > 0) Thread.Sleep(15);
                var bytes = ReadPng(png) ?? ReadPng(mime);
                if (bytes != null) {
                    Console.OpenStandardOutput().Write(bytes, 0, bytes.Length);
                    return 0;
                }
                using (var image = Clipboard.GetImage()) {
                    if (image == null) continue;
                    using (var buffer = new MemoryStream()) {
                        image.Save(buffer, ImageFormat.Png);
                        buffer.WriteTo(Console.OpenStandardOutput());
                        return 0;
                    }
                }
            }
            return 1;
        } catch {
            return 1;
        }
    }
}
