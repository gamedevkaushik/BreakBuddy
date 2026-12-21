// CI only (never shipped): stands in for a meeting app, to check CallProbe.cs against a real audio device.
//   FakeMeeting rec|play <seconds>            record from the default microphone, or play silence
//   FakeMeeting start <program> rec|play <seconds>   start another copy that does it, as Teams does with WebView2
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;

static class FakeMeeting
{
    [StructLayout(LayoutKind.Sequential, Pack = 1)]
    struct WAVEFORMATEX { public ushort tag, channels; public uint rate, bytesPerSec; public ushort align, bits, extra; }
    [StructLayout(LayoutKind.Sequential)]
    struct WAVEHDR { public IntPtr data; public uint length, recorded; public IntPtr user; public uint flags, loops; public IntPtr next, reserved; }

    [DllImport("winmm.dll")] static extern int waveInOpen(out IntPtr h, uint device, ref WAVEFORMATEX f, IntPtr cb, IntPtr user, uint flags);
    [DllImport("winmm.dll")] static extern int waveInPrepareHeader(IntPtr h, IntPtr hdr, int size);
    [DllImport("winmm.dll")] static extern int waveInAddBuffer(IntPtr h, IntPtr hdr, int size);
    [DllImport("winmm.dll")] static extern int waveInStart(IntPtr h);
    [DllImport("winmm.dll")] static extern int waveOutOpen(out IntPtr h, uint device, ref WAVEFORMATEX f, IntPtr cb, IntPtr user, uint flags);
    [DllImport("winmm.dll")] static extern int waveOutPrepareHeader(IntPtr h, IntPtr hdr, int size);
    [DllImport("winmm.dll")] static extern int waveOutWrite(IntPtr h, IntPtr hdr, int size);

    static int Check(string what, int code)
    {
        if (code != 0) { Console.Error.WriteLine(what + " failed: " + code); Environment.Exit(3); }
        return code;
    }

    static int Main(string[] a)
    {
        if (a[0] == "start")
        {
            ProcessStartInfo i = new ProcessStartInfo(a[1], a[2] + " " + a[3]);
            i.UseShellExecute = false;
            using (Process p = Process.Start(i)) { p.WaitForExit(); return p.ExitCode; }
        }
        int seconds = int.Parse(a[1]);
        WAVEFORMATEX f = new WAVEFORMATEX();
        f.tag = 1; f.channels = 1; f.rate = 44100; f.bits = 16; f.align = 2; f.bytesPerSec = 88200;
        WAVEHDR w = new WAVEHDR();
        w.length = f.bytesPerSec * (uint)(seconds + 5);
        w.data = Marshal.AllocHGlobal((int)w.length);
        Marshal.Copy(new byte[w.length], 0, w.data, (int)w.length);
        int size = Marshal.SizeOf(typeof(WAVEHDR));
        IntPtr hdr = Marshal.AllocHGlobal(size);
        Marshal.StructureToPtr(w, hdr, false);
        IntPtr h;
        if (a[0] == "rec")
        {
            Check("open microphone", waveInOpen(out h, 0xFFFFFFFF, ref f, IntPtr.Zero, IntPtr.Zero, 0));
            Check("prepare", waveInPrepareHeader(h, hdr, size));
            Check("add buffer", waveInAddBuffer(h, hdr, size));
            Check("record", waveInStart(h));
        }
        else
        {
            Check("open speaker", waveOutOpen(out h, 0xFFFFFFFF, ref f, IntPtr.Zero, IntPtr.Zero, 0));
            Check("prepare", waveOutPrepareHeader(h, hdr, size));
            Check("play", waveOutWrite(h, hdr, size));
        }
        Thread.Sleep(seconds * 1000);
        return 0;
    }
}
