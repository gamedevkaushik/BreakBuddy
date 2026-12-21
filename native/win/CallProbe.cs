// BreakBuddy's call detection on Windows: prints which apps are using a microphone or a camera. It only asks
// Windows for the list of recording sessions (Core Audio) and camera activity (Media Foundation): it never opens
// a device, and never reads audio, video or window titles.
//
// Output, one line each:
//   mic=<0|1|?> camera=<0|1|?>                   ? means Windows didn't say
//   mic|camera <TAB> app.exe<parent.exe<...      the process, then the processes that started it
// The parents matter: Teams records in msedgewebview2.exe, which belongs to ms-teams.exe. calls.js reads this.
//
// Why not the registry (CapabilityAccessManager\ConsentStore)? Windows 11 stopped writing it while a device is in
// use (builds 26200 and 26300, autumn 2026), so every call went unnoticed. It's still the fallback, see callProbe.js.
//
// Built by scripts/build-helpers.js with the C# compiler that is part of Windows (.NET Framework 4, so C# 5 only).
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

static class CallProbe
{
    const int CAMERA_WAIT_MS = 1500;

    static int Main()
    {
        Dictionary<uint, Proc> procs = Processes();
        List<uint> mic = Safe(MicrophonePids);
        List<uint> camera = Safe(CameraPids);

        StringBuilder o = new StringBuilder();
        o.Append("mic=" + State(mic) + " camera=" + State(camera) + "\n");
        Lines(o, "mic", mic, procs);
        Lines(o, "camera", camera, procs);
        using (System.IO.Stream s = Console.OpenStandardOutput())
        {
            byte[] b = new UTF8Encoding(false).GetBytes(o.ToString());
            s.Write(b, 0, b.Length);
        }
        return mic == null && camera == null ? 2 : 0;
    }

    static List<uint> Safe(Func<List<uint>> ask)
    {
        try { return ask(); }
        catch (Exception) { return null; }
    }

    static string State(List<uint> pids)
    {
        return pids == null ? "?" : pids.Count > 0 ? "1" : "0";
    }

    static void Lines(StringBuilder o, string what, List<uint> pids, Dictionary<uint, Proc> procs)
    {
        if (pids == null) return;
        foreach (uint pid in pids) o.Append(what + "\t" + Chain(pid, procs) + "\n");
    }

    // ---------------------------------------------------------------- microphones

    /// Processes with a running recording stream on any microphone. null: Windows didn't say.
    static List<uint> MicrophonePids()
    {
        IMMDeviceEnumerator devices = (IMMDeviceEnumerator)new MMDeviceEnumerator();
        IMMDeviceCollection list;
        uint count;
        if (devices.EnumAudioEndpoints(1 /* eCapture */, 1 /* DEVICE_STATE_ACTIVE */, out list) < 0 || list.GetCount(out count) < 0) return null;
        List<uint> pids = new List<uint>();
        uint answered = 0;
        for (uint d = 0; d < count; d++)
        {
            IMMDevice device;
            object o;
            Guid iid = typeof(IAudioSessionManager2).GUID;
            if (list.Item(d, out device) < 0) continue;
            if (device.Activate(ref iid, 23 /* CLSCTX_ALL */, IntPtr.Zero, out o) < 0) continue;
            IAudioSessionEnumerator sessions;
            int n;
            if (((IAudioSessionManager2)o).GetSessionEnumerator(out sessions) < 0 || sessions.GetCount(out n) < 0) continue;
            answered++;
            for (int i = 0; i < n; i++)
            {
                IAudioSessionControl2 session;
                int state;
                uint pid;
                if (sessions.GetSession(i, out session) < 0) continue;
                if (session.GetState(out state) < 0 || state != 1 /* AudioSessionStateActive */) continue;
                if (session.IsSystemSoundsSession() == 0 /* S_OK: it is */) continue;
                if (session.GetProcessId(out pid) < 0 || pid == 0) continue;
                if (!pids.Contains(pid)) pids.Add(pid);
            }
        }
        return count > 0 && answered == 0 ? null : pids;
    }

    // ---------------------------------------------------------------- cameras

    /// Processes streaming from a camera (Windows 10 1703 or later). null: Windows didn't say in time.
    static List<uint> CameraPids()
    {
        if (MFStartup(0x00020070, 0) < 0) return null;
        CameraCallback callback = new CameraCallback();
        IMFSensorActivityMonitor monitor;
        if (MFCreateSensorActivityMonitor(callback, out monitor) < 0 || monitor.Start() < 0) return null;
        bool told = callback.Told.WaitOne(CAMERA_WAIT_MS);
        monitor.Stop();
        GC.KeepAlive(callback);
        return told ? callback.Pids : null;
    }

    [ComVisible(true), ClassInterface(ClassInterfaceType.None)]
    class CameraCallback : IMFSensorActivitiesReportCallback
    {
        public readonly ManualResetEvent Told = new ManualResetEvent(false);
        public volatile List<uint> Pids;

        public int OnActivitiesReport(IMFSensorActivitiesReport report)
        {
            try
            {
                List<uint> pids = new List<uint>();
                uint cameras;
                if (report.GetCount(out cameras) < 0) return 0;
                for (uint c = 0; c < cameras; c++)
                {
                    IMFSensorActivityReport camera;
                    uint n;
                    if (report.GetActivityReport(c, out camera) < 0 || camera.GetProcessCount(out n) < 0) continue;
                    for (uint i = 0; i < n; i++)
                    {
                        IMFSensorProcessActivity p;
                        bool streaming;
                        uint pid;
                        if (camera.GetProcessActivity(i, out p) < 0) continue;
                        if (p.GetStreamingState(out streaming) < 0 || !streaming || p.GetProcessId(out pid) < 0) continue;
                        if (!pids.Contains(pid)) pids.Add(pid);
                    }
                }
                Pids = pids;
                Told.Set();
            }
            catch (Exception) { }
            return 0;
        }
    }

    // ---------------------------------------------------------------- processes

    class Proc
    {
        public string Name;
        public uint Parent;
    }

    static Dictionary<uint, Proc> Processes()
    {
        Dictionary<uint, Proc> all = new Dictionary<uint, Proc>();
        IntPtr snapshot = CreateToolhelp32Snapshot(2 /* TH32CS_SNAPPROCESS */, 0);
        if (snapshot == new IntPtr(-1)) return all;
        PROCESSENTRY32 e = new PROCESSENTRY32();
        e.dwSize = (uint)Marshal.SizeOf(typeof(PROCESSENTRY32));
        for (bool more = Process32First(snapshot, ref e); more; more = Process32Next(snapshot, ref e))
        {
            Proc p = new Proc();
            p.Name = e.szExeFile;
            p.Parent = e.th32ParentProcessID;
            all[e.th32ProcessID] = p;
        }
        CloseHandle(snapshot);
        return all;
    }

    /// "msedgewebview2.exe<msedgewebview2.exe<ms-teams.exe": a process and the ones that started it.
    static string Chain(uint pid, Dictionary<uint, Proc> procs)
    {
        StringBuilder s = new StringBuilder();
        long born = 0;
        for (int depth = 0; depth < 6; depth++)
        {
            Proc p;
            if (pid == 0 || !procs.TryGetValue(pid, out p)) break;
            long started = Started(pid);
            // Process numbers are reused: a "parent" younger than its child is some other process.
            if (depth > 0 && (started == 0 || born == 0 || started > born)) break;
            if (depth > 0) s.Append('<');
            s.Append(p.Name);
            born = started;
            pid = p.Parent;
        }
        return s.ToString();
    }

    static long Started(uint pid)
    {
        IntPtr h = OpenProcess(0x1000 /* PROCESS_QUERY_LIMITED_INFORMATION */, false, pid);
        if (h == IntPtr.Zero) return 0;
        long created, exited, kernel, user;
        bool ok = GetProcessTimes(h, out created, out exited, out kernel, out user);
        CloseHandle(h);
        return ok ? created : 0;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct PROCESSENTRY32
    {
        public uint dwSize;
        public uint cntUsage;
        public uint th32ProcessID;
        public IntPtr th32DefaultHeapID;
        public uint th32ModuleID;
        public uint cntThreads;
        public uint th32ParentProcessID;
        public int pcPriClassBase;
        public uint dwFlags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)]
        public string szExeFile;
    }

    [DllImport("kernel32.dll")]
    static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, EntryPoint = "Process32FirstW")]
    static extern bool Process32First(IntPtr snapshot, ref PROCESSENTRY32 e);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, EntryPoint = "Process32NextW")]
    static extern bool Process32Next(IntPtr snapshot, ref PROCESSENTRY32 e);
    [DllImport("kernel32.dll")]
    static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
    [DllImport("kernel32.dll")]
    static extern bool GetProcessTimes(IntPtr process, out long created, out long exited, out long kernel, out long user);
    [DllImport("kernel32.dll")]
    static extern bool CloseHandle(IntPtr h);

    [DllImport("mfplat.dll", ExactSpelling = true)]
    static extern int MFStartup(uint version, uint flags);
    [DllImport("mfsensorgroup.dll", ExactSpelling = true)]
    static extern int MFCreateSensorActivityMonitor(IMFSensorActivitiesReportCallback callback, out IMFSensorActivityMonitor monitor);
}

// The Windows interfaces, in the order of their methods in the Windows headers. Methods that aren't used are placeholders.

[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
class MMDeviceEnumerator { }

[ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceEnumerator
{
    [PreserveSig] int EnumAudioEndpoints(int dataFlow, uint stateMask, out IMMDeviceCollection devices);
}

[ComImport, Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceCollection
{
    [PreserveSig] int GetCount(out uint count);
    [PreserveSig] int Item(uint index, out IMMDevice device);
}

[ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDevice
{
    [PreserveSig] int Activate(ref Guid iid, uint context, IntPtr parameters, [MarshalAs(UnmanagedType.IUnknown)] out object o);
}

[ComImport, Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioSessionManager2
{
    [PreserveSig] int GetAudioSessionControl_();
    [PreserveSig] int GetSimpleAudioVolume_();
    [PreserveSig] int GetSessionEnumerator(out IAudioSessionEnumerator sessions);
}

[ComImport, Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioSessionEnumerator
{
    [PreserveSig] int GetCount(out int count);
    [PreserveSig] int GetSession(int index, out IAudioSessionControl2 session);
}

[ComImport, Guid("BFB7FF88-7239-4FC9-8FA2-07C950BE9C6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioSessionControl2
{
    // IAudioSessionControl
    [PreserveSig] int GetState(out int state);
    [PreserveSig] int GetDisplayName_();
    [PreserveSig] int SetDisplayName_();
    [PreserveSig] int GetIconPath_();
    [PreserveSig] int SetIconPath_();
    [PreserveSig] int GetGroupingParam_();
    [PreserveSig] int SetGroupingParam_();
    [PreserveSig] int RegisterAudioSessionNotification_();
    [PreserveSig] int UnregisterAudioSessionNotification_();
    // IAudioSessionControl2
    [PreserveSig] int GetSessionIdentifier_();
    [PreserveSig] int GetSessionInstanceIdentifier_();
    [PreserveSig] int GetProcessId(out uint pid);
    [PreserveSig] int IsSystemSoundsSession();
}

[ComImport, Guid("D0CEF145-B3F4-4340-A2E5-7A5080CA05CB"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMFSensorActivityMonitor
{
    [PreserveSig] int Start();
    [PreserveSig] int Stop();
}

[ComImport, Guid("DE5072EE-DBE3-46DC-8A87-B6F631194751"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMFSensorActivitiesReportCallback
{
    [PreserveSig] int OnActivitiesReport(IMFSensorActivitiesReport report);
}

[ComImport, Guid("683F7A5E-4A19-43CD-B1A9-DBF4AB3F7777"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMFSensorActivitiesReport
{
    [PreserveSig] int GetCount(out uint count);
    [PreserveSig] int GetActivityReport(uint index, out IMFSensorActivityReport report);
}

[ComImport, Guid("3E8C4BE1-A8C2-4528-90DE-2851BDE5FEAD"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMFSensorActivityReport
{
    [PreserveSig] int GetFriendlyName_();
    [PreserveSig] int GetSymbolicLink_();
    [PreserveSig] int GetProcessCount(out uint count);
    [PreserveSig] int GetProcessActivity(uint index, out IMFSensorProcessActivity activity);
}

[ComImport, Guid("39DC7F4A-B141-4719-813C-A7F46162A2B8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMFSensorProcessActivity
{
    [PreserveSig] int GetProcessId(out uint pid);
    [PreserveSig] int GetStreamingState(out bool streaming);
}
