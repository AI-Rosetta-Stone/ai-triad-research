# t/3124 (t/2385 PR A): one place where the scheduled wrappers start git and node. It MEASURES how long a child stays silent; it adds no new time limit.
# On Windows the child is CREATED INSIDE a job object with kill-on-close (PROC_THREAD_ATTRIBUTE_JOB_LIST), so nothing it starts can be outside the job; if that
# cannot be set up, the child is not started. Differences from the Process-based code this replaces (DevOps Lead t/2385#21), each with a test:
#   - a process the child leaves behind is killed when the call returns (before: it survived a normal exit);
#   - stdin is NUL (before: inherited), so a program that asks a question gets end-of-file instead of waiting;
#   - a stream is kept up to 16 MB (before: unbounded), and output received before a pipe was abandoned is kept (before: that whole stream was dropped).
# Unchanged: the caller's time limit is wall-clock, exit code 124 on expiry, output is stdout then stderr, decoded with the console's output encoding.
# Silence is counted in AWAKE time (QueryUnbiasedInterruptTime does not advance while the PC sleeps).
# Off Windows (CI only; no scheduled task runs there) the child is started without a job and nothing is measured.

$script:ContainedSource = @'
using System;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using Microsoft.Win32.SafeHandles;

namespace AITriad
{
    public sealed class ContainedResult
    {
        public int ExitCode; public bool TimedOut; public string StdOut; public string StdErr;
        public double AwakeSeconds; public double LongestQuietSeconds; public double FinalQuietSeconds;
        public bool AnyOutput; public bool Truncated; public bool Incomplete; public int ProcessId;
    }

    public static class ContainedProcess
    {
        const int MaxBytes = 16 * 1024 * 1024;

        [StructLayout(LayoutKind.Sequential)] struct SECURITY_ATTRIBUTES { public int nLength; public IntPtr lpSecurityDescriptor; public int bInheritHandle; }
        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        struct STARTUPINFO
        {
            public int cb; public string lpReserved; public string lpDesktop; public string lpTitle;
            public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
            public short wShowWindow, cbReserved2; public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;
        }
        [StructLayout(LayoutKind.Sequential)] struct STARTUPINFOEX { public STARTUPINFO StartupInfo; public IntPtr lpAttributeList; }
        [StructLayout(LayoutKind.Sequential)] struct PROCESS_INFORMATION { public IntPtr hProcess, hThread; public int dwProcessId, dwThreadId; }
        [StructLayout(LayoutKind.Sequential)]
        struct BASIC_LIMIT
        {
            public long PerProcessUserTimeLimit, PerJobUserTimeLimit; public uint LimitFlags;
            public UIntPtr MinimumWorkingSetSize, MaximumWorkingSetSize; public uint ActiveProcessLimit;
            public UIntPtr Affinity; public uint PriorityClass, SchedulingClass;
        }
        [StructLayout(LayoutKind.Sequential)] struct IO_COUNTERS { public ulong a, b, c, d, e, f; }
        [StructLayout(LayoutKind.Sequential)]
        struct EXTENDED_LIMIT
        {
            public BASIC_LIMIT Basic; public IO_COUNTERS Io;
            public UIntPtr ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemoryUsed, PeakJobMemoryUsed;
        }

        [DllImport("kernel32.dll", SetLastError = true)] static extern bool CreatePipe(out IntPtr r, out IntPtr w, ref SECURITY_ATTRIBUTES sa, int size);
        [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetHandleInformation(IntPtr h, int mask, int flags);
        [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern IntPtr CreateFileW(string name, uint access, uint share, ref SECURITY_ATTRIBUTES sa, uint disposition, uint flags, IntPtr template);
        [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern IntPtr CreateJobObjectW(IntPtr sa, string name);
        [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr job, int cls, ref EXTENDED_LIMIT info, int len);
        [DllImport("kernel32.dll", SetLastError = true)] static extern bool TerminateJobObject(IntPtr job, uint code);
        [DllImport("kernel32.dll", SetLastError = true)] static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, int flags, ref IntPtr size);
        [DllImport("kernel32.dll", SetLastError = true)] static extern bool UpdateProcThreadAttribute(IntPtr list, uint flags, IntPtr attribute, IntPtr value, IntPtr size, IntPtr previous, IntPtr returnSize);
        [DllImport("kernel32.dll")] static extern void DeleteProcThreadAttributeList(IntPtr list);
        [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        static extern bool CreateProcessW(string app, StringBuilder commandLine, IntPtr pa, IntPtr ta, bool inherit, uint flags, IntPtr env, string cwd, ref STARTUPINFOEX si, out PROCESS_INFORMATION pi);
        [DllImport("kernel32.dll", SetLastError = true)] static extern uint WaitForSingleObject(IntPtr h, uint ms);
        [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetExitCodeProcess(IntPtr h, out uint code);
        [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
        [DllImport("kernel32.dll")] static extern bool QueryUnbiasedInterruptTime(out ulong time);

        public static double AwakeNow()
        {
            ulong t;
            if (!QueryUnbiasedInterruptTime(out t)) throw new InvalidOperationException("QueryUnbiasedInterruptTime failed: the awake clock cannot be read");
            return t / 1e7;
        }

        // The quoting rules the Microsoft C runtime parses (the same ones ProcessStartInfo.ArgumentList applies).
        public static string Quote(string arg)
        {
            if (arg.Length != 0 && arg.IndexOfAny(new[] { ' ', '\t', '\n', '\v', '"' }) < 0) return arg;
            var sb = new StringBuilder("\"");
            int slashes = 0;
            foreach (char c in arg)
            {
                if (c == '\\') { slashes++; continue; }
                if (c == '"') { sb.Append('\\', slashes * 2 + 1); }
                else { sb.Append('\\', slashes); }
                slashes = 0;
                sb.Append(c);
            }
            sb.Append('\\', slashes * 2);
            return sb.Append('"').ToString();
        }

        sealed class Quiet
        {
            public readonly object Gate = new object(); public double Last; public double Longest; public bool Any;
            public void Seen() { lock (Gate) { double n = AwakeNow(); Longest = Math.Max(Longest, n - Last); Last = n; Any = true; } }
        }

        sealed class Pump
        {
            readonly MemoryStream kept = new MemoryStream(); public bool Truncated; public volatile bool Failed; public Thread Thread;
            public Pump(IntPtr read, Quiet quiet)
            {
                var stream = new FileStream(new SafeFileHandle(read, true), FileAccess.Read, 4096, false);
                Thread = new Thread(() =>
                {
                    var buffer = new byte[4096];
                    try
                    {
                        using (stream)
                        {
                            int n;
                            while ((n = stream.Read(buffer, 0, buffer.Length)) > 0)
                            {
                                quiet.Seen();
                                lock (kept) { int room = (int)Math.Min(n, MaxBytes - kept.Length); if (room > 0) kept.Write(buffer, 0, room); if (room < n) Truncated = true; }
                            }
                        }
                    }
                    catch (IOException) { }               // a broken pipe is the normal end
                    catch (ObjectDisposedException) { }
                    catch (Exception) { Failed = true; }  // reported as an incomplete stream; an exception left on this thread would end the host
                });
                Thread.IsBackground = true; Thread.Start();
            }
            public string Text(Encoding encoding) { lock (kept) { return encoding.GetString(kept.ToArray()); } }
        }

        static Exception Fail(string what) { return new InvalidOperationException(what + " failed: " + new Win32Exception(Marshal.GetLastWin32Error()).Message); }

        public static ContainedResult Run(string file, string[] args, string cwd, double timeoutSeconds, Encoding encoding)
        {
            IntPtr job = IntPtr.Zero, list = IntPtr.Zero, jobSlot = IntPtr.Zero, handleSlot = IntPtr.Zero;
            IntPtr outR = IntPtr.Zero, outW = IntPtr.Zero, errR = IntPtr.Zero, errW = IntPtr.Zero, nul = IntPtr.Zero;
            var pi = new PROCESS_INFORMATION();
            bool listReady = false;
            try
            {
                var sa = new SECURITY_ATTRIBUTES(); sa.nLength = Marshal.SizeOf(typeof(SECURITY_ATTRIBUTES)); sa.bInheritHandle = 1;
                if (!CreatePipe(out outR, out outW, ref sa, 0) || !CreatePipe(out errR, out errW, ref sa, 0)) throw Fail("CreatePipe");
                if (!SetHandleInformation(outR, 1, 0) || !SetHandleInformation(errR, 1, 0)) throw Fail("SetHandleInformation");
                nul = CreateFileW("NUL", 0x80000000u, 3, ref sa, 3, 0, IntPtr.Zero);
                if (nul == new IntPtr(-1)) { nul = IntPtr.Zero; throw Fail("opening NUL"); }

                job = CreateJobObjectW(IntPtr.Zero, null);
                if (job == IntPtr.Zero) throw Fail("CreateJobObject");
                var limit = new EXTENDED_LIMIT(); limit.Basic.LimitFlags = 0x2000; // KILL_ON_JOB_CLOSE
                if (!SetInformationJobObject(job, 9, ref limit, Marshal.SizeOf(typeof(EXTENDED_LIMIT)))) throw Fail("SetInformationJobObject");

                IntPtr size = IntPtr.Zero;
                InitializeProcThreadAttributeList(IntPtr.Zero, 2, 0, ref size);
                list = Marshal.AllocHGlobal(size);
                if (!InitializeProcThreadAttributeList(list, 2, 0, ref size)) throw Fail("InitializeProcThreadAttributeList");
                listReady = true;
                jobSlot = Marshal.AllocHGlobal(IntPtr.Size); Marshal.WriteIntPtr(jobSlot, job);
                if (!UpdateProcThreadAttribute(list, 0, new IntPtr(0x2000D), jobSlot, new IntPtr(IntPtr.Size), IntPtr.Zero, IntPtr.Zero)) throw Fail("adding the job to the process attributes");
                handleSlot = Marshal.AllocHGlobal(IntPtr.Size * 3);
                Marshal.WriteIntPtr(handleSlot, 0, nul); Marshal.WriteIntPtr(handleSlot, IntPtr.Size, outW); Marshal.WriteIntPtr(handleSlot, IntPtr.Size * 2, errW);
                if (!UpdateProcThreadAttribute(list, 0, new IntPtr(0x20002), handleSlot, new IntPtr(IntPtr.Size * 3), IntPtr.Zero, IntPtr.Zero)) throw Fail("limiting the inherited handles");

                var si = new STARTUPINFOEX();
                si.StartupInfo.cb = Marshal.SizeOf(typeof(STARTUPINFOEX));
                si.StartupInfo.dwFlags = 0x100; // STARTF_USESTDHANDLES
                si.StartupInfo.hStdInput = nul; si.StartupInfo.hStdOutput = outW; si.StartupInfo.hStdError = errW;
                si.lpAttributeList = list;
                var line = new StringBuilder(Quote(file));
                foreach (string a in args) line.Append(' ').Append(Quote(a));

                var quiet = new Quiet(); double start = AwakeNow(); quiet.Last = start;
                var wall = System.Diagnostics.Stopwatch.StartNew();
                // EXTENDED_STARTUPINFO_PRESENT | CREATE_NO_WINDOW
                if (!CreateProcessW(file, line, IntPtr.Zero, IntPtr.Zero, true, 0x00080000u | 0x08000000u, IntPtr.Zero, cwd, ref si, out pi)) throw Fail("starting '" + file + "' inside its job");
                CloseHandle(outW); outW = IntPtr.Zero; CloseHandle(errW); errW = IntPtr.Zero;
                var o = new Pump(outR, quiet); outR = IntPtr.Zero;
                var e = new Pump(errR, quiet); errR = IntPtr.Zero;

                var result = new ContainedResult(); result.ProcessId = pi.dwProcessId;
                while (true)
                {
                    uint w = WaitForSingleObject(pi.hProcess, 100);
                    if (w == 0) break;
                    if (w != 0x102) throw Fail("waiting for the child");
                    if (wall.Elapsed.TotalSeconds >= timeoutSeconds) { result.TimedOut = true; TerminateJobObject(job, 124); WaitForSingleObject(pi.hProcess, 5000); break; }
                }
                double end = AwakeNow();
                lock (quiet.Gate)
                {
                    result.AnyOutput = quiet.Any;
                    result.FinalQuietSeconds = Math.Max(0, end - quiet.Last);
                    result.LongestQuietSeconds = Math.Max(quiet.Longest, result.FinalQuietSeconds);
                }
                result.AwakeSeconds = end - start;
                uint code; if (!GetExitCodeProcess(pi.hProcess, out code)) throw Fail("reading the exit code");
                result.ExitCode = result.TimedOut ? 124 : unchecked((int)code);

                // Give the pipes 5 s to drain, then close the job: anything the child left holding a pipe is killed, which ends the pipe.
                var drain = System.Diagnostics.Stopwatch.StartNew();
                o.Thread.Join(5000); e.Thread.Join((int)Math.Max(0, 5000 - drain.ElapsedMilliseconds));
                CloseHandle(job); job = IntPtr.Zero;
                bool oDone = o.Thread.Join(2000), eDone = e.Thread.Join(2000);
                result.Incomplete = !oDone || !eDone || o.Failed || e.Failed;
                result.StdOut = o.Text(encoding); result.StdErr = e.Text(encoding);
                result.Truncated = o.Truncated || e.Truncated;
                return result;
            }
            finally
            {
                if (job != IntPtr.Zero) CloseHandle(job);
                if (pi.hThread != IntPtr.Zero) CloseHandle(pi.hThread);
                if (pi.hProcess != IntPtr.Zero) CloseHandle(pi.hProcess);
                if (listReady) DeleteProcThreadAttributeList(list);
                if (list != IntPtr.Zero) Marshal.FreeHGlobal(list);
                if (jobSlot != IntPtr.Zero) Marshal.FreeHGlobal(jobSlot);
                if (handleSlot != IntPtr.Zero) Marshal.FreeHGlobal(handleSlot);
                foreach (var h in new[] { outR, outW, errR, errW, nul }) if (h != IntPtr.Zero) CloseHandle(h);
            }
        }
    }
}
'@

function Initialize-ContainedType { if (-not ('AITriad.ContainedProcess' -as [type])) { Add-Type -TypeDefinition $script:ContainedSource } }
# Seconds of awake time since boot, or $null off Windows (nothing is measured there).
function Get-AwakeSeconds { if (-not $IsWindows) { return $null }; Initialize-ContainedType; [AITriad.ContainedProcess]::AwakeNow() }
function Format-QuietText([double]$Longest, [double]$Final, [double]$Awake, [bool]$AnyOutput) {
    'longest quiet {0:N1} s, final quiet {1:N1} s, awake {2:N1} s, {3}' -f $Longest, $Final, $Awake, $(if ($AnyOutput) { 'had output' } else { 'no output' })
}

# $File is a full path to a program (the callers resolve it with Resolve-ProgramPath). Returns ExitCode (124 on expiry), TimedOut, Text (stdout then stderr) and Quiet:
# one line for the log, or $null where nothing was measured.
function Invoke-ContainedProcess {
    param([Parameter(Mandatory)][string]$File, [string[]]$ArgumentList = @(), [Parameter(Mandatory)][double]$TimeoutSeconds, [string]$WorkingDirectory = (Get-Location).ProviderPath)
    if (-not $IsWindows) {
        Write-Warning 't/3124: not Windows: the child is started without a job object and its silent gaps are not measured'
        $psi = [Diagnostics.ProcessStartInfo]::new($File)
        foreach ($a in $ArgumentList) { $psi.ArgumentList.Add($a) }
        $psi.WorkingDirectory = $WorkingDirectory
        $psi.RedirectStandardOutput = $true; $psi.RedirectStandardError = $true; $psi.RedirectStandardInput = $true; $psi.UseShellExecute = $false
        $p = [Diagnostics.Process]::new(); $p.StartInfo = $psi
        $null = $p.Start(); $p.StandardInput.Close()
        $so = $p.StandardOutput.ReadToEndAsync(); $se = $p.StandardError.ReadToEndAsync()
        $timedOut = -not $p.WaitForExit([int]($TimeoutSeconds * 1000))
        if ($timedOut) { try { $p.Kill($true) } catch { Write-Warning "t/3124: could not kill process $($p.Id): $_" }; [void]$p.WaitForExit(5000) } else { $p.WaitForExit() }
        try { [void][Threading.Tasks.Task]::WaitAll(@($so, $se), 5000) } catch { Write-Warning "t/3124: the output of process $($p.Id) could not be read: $_" }
        $text = ''; if ($so.IsCompletedSuccessfully) { $text += $so.Result }; if ($se.IsCompletedSuccessfully) { $text += $se.Result }
        return [pscustomobject]@{ ExitCode = $(if ($timedOut) { 124 } else { $p.ExitCode }); TimedOut = $timedOut; Text = $text; Quiet = $null }
    }
    Initialize-ContainedType
    try { $r = [AITriad.ContainedProcess]::Run($File, [string[]]$ArgumentList, $WorkingDirectory, $TimeoutSeconds, [Console]::OutputEncoding) }
    catch { throw ("  Goal:       run '{0}' inside its job object`n  Problem:    {1}`n  Location:   operations/devops/scheduled/ContainedProcess.ps1 (Invoke-ContainedProcess)`n  Next Steps: 1. Check the program and the working directory exist. 2. If the job object could not be set up, the child was not started: run the task again and read this log." -f $File, $_.Exception.GetBaseException().Message) }
    $quiet = '{0}{1}{2}{3}' -f (Format-QuietText $r.LongestQuietSeconds $r.FinalQuietSeconds $r.AwakeSeconds $r.AnyOutput), $(if ($r.TimedOut) { ', cut off at the limit' }),
        $(if ($r.Truncated) { ', WARN: output over 16 MB was dropped' }), $(if ($r.Incomplete) { ', WARN: a stream was not read to its end' })
    [pscustomobject]@{ ExitCode = $r.ExitCode; TimedOut = $r.TimedOut; Text = $r.StdOut + $r.StdErr; Quiet = $quiet }
}
