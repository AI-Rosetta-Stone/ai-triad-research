# t/9 (PI yes via TL p/12#265; TL p/12#244; Security p/278#9): the daily worktree sweep.
# Run by the Windows scheduled task "AITriad worktree sweep daily". Owner: DevOps Lead.
# REMOVAL MODE (t/2435#7 Decision GO, 2026-12-21; DevOps Lead ordered the wrapper change, p/233#1901):
# the daily sweep runs run-worktree-sweep.mjs WITHOUT --report-only, so eligible worktrees MAY be removed.
# The removal class is exactly what sweep-landed-worktrees.sh enforces (every hold must pass; any failed
# read fails closed). The keep list (worktree-keep.json) gates the idle sweep (sweep-idle-worktrees.mjs),
# not this one. Per-run logs: <git common dir>\worktree-sweep\<date>.log; wrapper log:
# %LOCALAPPDATA%\aitriad\worktree-sweep.log.
# t/2986: the sweep itself is bounded (NodeBudgetSeconds, below the task's 30 min limit) and a kill pings the Lead; the sweep stops starting removals earlier on its own budget.
# Runs from .worktrees\main-tools re-detached at origin/main, never the shared checkout. The script
# itself refuses (exit 1, nothing run) unless its running copy equals origin/main's.
# Pings the DevOps Lead over the local Interweave daemon when the sweep prints WARN lines or fails.
# Remove: schtasks /Delete /TN "AITriad worktree sweep daily" /F   then delete this file.
$ErrorActionPreference = 'Stop'
# t/2385 step 1: start-of-run marker - a run that dies before its first real log line still leaves a trace.
# Null-safe (t/1593, CI test-powershell #6330): $env:LOCALAPPDATA is null on a Linux CI runner that dot-sources this script; skip the marker then, never throw.
if ($env:LOCALAPPDATA) {
    try {
        $t2385Dir = Join-Path $env:LOCALAPPDATA 'aitriad'
        if (-not (Test-Path $t2385Dir)) { New-Item -ItemType Directory -Path $t2385Dir -Force | Out-Null }
        Add-Content -Path (Join-Path $t2385Dir 'worktree-sweep.log') -Value ("{0} run start (t/2385)" -f (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ'))
    } catch { Write-Warning "t/2385: could not write the start-of-run marker for worktree-sweep.ps1: $_" }
}
$repo = 'C:\Users\jsnov\repos\ai-triad-research'
$wt = Join-Path $repo '.worktrees\main-tools'
$log = Join-Path $env:LOCALAPPDATA 'aitriad\worktree-sweep.log'
$sender = 'd6bbb177-724b-466d-8382-67dd16bb3bb9' # DevOps Worker's id, as the drift task does: chat refuses a send to yourself
$lead = 'cad2074a-520d-414b-a665-d505a9d24de5'   # DevOps Lead
# t/2986#16: Log NEVER throws. A wrapper log that became unwritable made the timeout path and its catch both throw, so no ping was attempted.
$script:LogError = $null
# $script:log, not $log: the lock sweep calls this from inside a scope whose own $Log is its logging script block (t/2971).
function Log([string]$m) {
    try { Add-Content -Path $script:log -Value ("{0} {1}" -f (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ'), $m) -ErrorAction Stop }
    catch { $script:LogError = $_.Exception.Message; [Console]::Error.WriteLine("WARN: the wrapper log $script:log could not be written ($($_.Exception.Message)): $m") }
}
# t/1753 (Lead p/233#894): the stages before the work are BOUNDED. A git call that stalls (12-09: runs that never reported, 5 to 10 min lost before node started, ended by the task's
# 20 min limit without a trace) is killed WITH its child processes after min(GitStageTimeoutSeconds, what is left of PreNodeBudgetSeconds), and the run STOPS with an ERROR and the failure ping;
# a timed-out fetch is NOT retried (retries stay for the quick 'cannot lock ref' and DNS failures). Every bounded call logs one 'stage' line with its elapsed seconds. This task's
# limit is 1800 s (PT30M); the node bound is at Get-SweepBound below. Validated: a whole number in a range, else a throw, never a default.
$script:GitStageTimeoutSeconds = 120
$script:PreNodeBudgetSeconds = 180
# t/2076: the stage, fetch, checkout and heal helpers the six wrappers share (installed next to this script). WrapperName is this wrapper's own: it names its git trace files.
$script:WrapperName = [IO.Path]::GetFileNameWithoutExtension($PSCommandPath)
try { . (Join-Path $PSScriptRoot 'WrapperStages.ps1') } catch { Log ('ERROR: WrapperStages.ps1 could not be loaded, the run stops: ' + $_.Exception.Message.Split([char]10)[0].TrimEnd()); exit 1 }
$script:GitStageTimeoutSeconds = Get-ValidSeconds 'git stage timeout' $script:GitStageTimeoutSeconds 5 300
$script:PreNodeBudgetSeconds = Get-ValidSeconds 'pre-node budget' $script:PreNodeBudgetSeconds 30 600
$script:PreNodeClock = [Diagnostics.Stopwatch]::StartNew()
$script:StageTimes = [System.Collections.Generic.List[string]]::new()
. (Join-Path $PSScriptRoot 'ContainedProcess.ps1')
# t/1772: the dirty check before the fetch (bounded; a function so it is tested). Returns git's porcelain output, trimmed: empty means clean. A timeout stops the run naming the status read.
function Get-WorktreeDirtyText {
    param([string]$Dir, [scriptblock]$Runner = { param($d, $a) Invoke-GitBounded -Dir $d -GitArgs $a -Stage 'status' })
    $sr = & $Runner $Dir @('status', '--porcelain')
    Assert-NotTimedOut $sr 'git status --porcelain'
    return (@($sr.Out) -join [Environment]::NewLine).Trim()
}
# t/2986: the sweep is BOUNDED below the task's PT30M limit. On 12-23 the task limit ended the run: no log, no ping, one worktree half-removed.
# The bound is what is LEFT of the 1800 s when node starts (the earlier stages' actual time, retries and heals included), less 60 s for the kill, the log and the ping,
# and never more than 1500 s. The sweep's own budget is set 300 s under it, so it stops starting removals first. A single removal can still overrun; the kill then reports it.
$script:NodeBudgetSeconds = 1500
$script:TaskLimitSeconds = 1800
function Get-SweepBound([double]$ElapsedSeconds) {
    [int][Math]::Min($script:NodeBudgetSeconds, [Math]::Floor($script:TaskLimitSeconds - 60 - $ElapsedSeconds))
}
function Invoke-SweepAndReport {
    param([string]$Dir, [int]$TimeoutSeconds)
    if ($TimeoutSeconds -lt 360) { throw "ERROR: only $TimeoutSeconds s of the task limit are left for the sweep (at least 360 s are needed); not starting it" }
    $env:SWEEP_BUDGET_SECONDS = [string][Math]::Min(1200, $TimeoutSeconds - 300)
    $run = Invoke-SweepRun -Dir $Dir -TimeoutSeconds $TimeoutSeconds
    $out = @($run.Out); $code = $run.Code
    $out | ForEach-Object { Log "sweep: $_" }
    Log "exit $code"
    if ($run.TimedOut) { Ping (Get-SweepTimeoutText $TimeoutSeconds $out $run.Termination); return 1 }
    # Only real WARN lines ('<script>: WARN ...' or 'WARN <script>: ...'). A bare 'WARN' match counted the
    # summary line ('... 0 WARN ...'), so every clean run reported 1 WARN (p/233#344, #349).
    # t/3544: the runner's JSON result lines repeat every warning, and '{"ok":...,"warnings":["<script>: WARN' matched too (10 for 8, each sent three times).
    $warns = @($out | ForEach-Object { "$_" } | Where-Object { $_ -notmatch '^\{' -and $_ -match '^(\S+: WARN\b|WARN\b)' })
    if ($code -ne 0) {
        Ping ("Worktree sweep (automated, t/9, removal mode) exited $code without completing cleanly; this ping does not establish how many worktrees were removed - the sweep log and the output below are the record.`n`n``````text`n" + (($out | Select-Object -Last 15) -join "`n") + "`n``````")
    } elseif ($warns.Count -gt 0) {
        Ping ("Worktree sweep (automated, t/9, removal mode) ran with $($warns.Count) WARN line(s); this ping does not establish how many worktrees were removed - the WARN lines below and the sweep log are the record.`n`n``````text`n" + (($warns | Select-Object -First 20) -join "`n") + "`n``````")
    }
    return $code
}
# Kill($true) is NOT enough for the sweep: it walks parent process ids, and Git's sh forks children whose parent chain is broken, so on a timeout the
# sh loop SURVIVED and went on removing worktrees (seen with a probe, t/2986). On Windows the run is therefore put in a job object, and:
#  - node is started with --wait-for-go and does NOTHING until it reads "go" from stdin, so it has no child before it is in the job (no startup race);
#  - no job (create, limit or assignment failed) = no "go": the sweep does not run (fail closed);
#  - the job kills its processes when its last handle closes, so they also end if this wrapper is killed;
#  - after a kill the job's live process count is READ; the log and the ping say what was seen, never just what was asked for (t/2986#14).
function Add-SweepJobType {
    if (-not ('AITriad.SweepJob' -as [type])) {
        Add-Type -Namespace AITriad -Name SweepJob -MemberDefinition @'
[DllImport("kernel32.dll", SetLastError = true)] public static extern IntPtr CreateJobObject(IntPtr attributes, string name);
[DllImport("kernel32.dll", SetLastError = true)] public static extern bool SetInformationJobObject(IntPtr job, int infoClass, byte[] info, uint length);
[DllImport("kernel32.dll", SetLastError = true)] public static extern bool QueryInformationJobObject(IntPtr job, int infoClass, byte[] info, uint length, IntPtr returnLength);
[DllImport("kernel32.dll", SetLastError = true)] public static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
[DllImport("kernel32.dll", SetLastError = true)] public static extern bool TerminateJobObject(IntPtr job, uint exitCode);
[DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr handle);
'@
    }
}
# Returns @{ Handle; Problem }. Handle is zero when the process is not contained; Problem then says why.
function New-SweepJob([Diagnostics.Process]$Process) {
    $job = [IntPtr]::Zero
    try {
        Add-SweepJobType
        $job = [AITriad.SweepJob]::CreateJobObject([IntPtr]::Zero, $null)
        if ($job -eq [IntPtr]::Zero) { throw "CreateJobObject: Win32 error $([Runtime.InteropServices.Marshal]::GetLastWin32Error())" }
        # JOBOBJECT_EXTENDED_LIMIT_INFORMATION (class 9, 144 bytes on x64): LimitFlags at offset 16 = KILL_ON_JOB_CLOSE (0x2000).
        $limits = [byte[]]::new($(if ([IntPtr]::Size -eq 8) { 144 } else { 112 }))
        [BitConverter]::GetBytes([int]0x2000).CopyTo($limits, 16)
        if (-not [AITriad.SweepJob]::SetInformationJobObject($job, 9, $limits, $limits.Length)) { throw "SetInformationJobObject: Win32 error $([Runtime.InteropServices.Marshal]::GetLastWin32Error())" }
        if (-not [AITriad.SweepJob]::AssignProcessToJobObject($job, $Process.Handle)) { throw "AssignProcessToJobObject: Win32 error $([Runtime.InteropServices.Marshal]::GetLastWin32Error())" }
        return @{ Handle = $job; Problem = $null }
    } catch {
        if ($job -ne [IntPtr]::Zero) { $null = [AITriad.SweepJob]::CloseHandle($job) }
        return @{ Handle = [IntPtr]::Zero; Problem = $_.Exception.Message }
    }
}
# Live processes in the job, or -1 when it cannot be read. JOBOBJECT_BASIC_ACCOUNTING_INFORMATION (class 1, 48 bytes): ActiveProcesses at offset 40.
function Get-SweepJobCount([IntPtr]$Job) {
    $info = [byte[]]::new(48)
    if (-not [AITriad.SweepJob]::QueryInformationJobObject($Job, 1, $info, $info.Length, [IntPtr]::Zero)) { return -1 }
    [BitConverter]::ToInt32($info, 40)
}
# Ends the job's processes and says what was SEEN: @{ Confirmed; Text }.
function Stop-SweepJob([IntPtr]$Job) {
    $asked = [AITriad.SweepJob]::TerminateJobObject($Job, 124)
    $err = [Runtime.InteropServices.Marshal]::GetLastWin32Error()
    $wait = [Diagnostics.Stopwatch]::StartNew()
    do { $n = Get-SweepJobCount $Job; if ($n -eq 0) { break }; Start-Sleep -Milliseconds 100 } while ($wait.Elapsed.TotalSeconds -lt 5)
    if ($n -eq 0) { return @{ Confirmed = $true; Text = 'all its processes are confirmed ended' } }
    $why = if ($asked) { '' } else { " (TerminateJobObject failed, Win32 error $err)" }
    $seen = if ($n -lt 0) { 'the process count could not be read' } else { "$n process(es) still running" }
    @{ Confirmed = $false; Text = "PROCESSES MAY STILL BE RUNNING AND REMOVING: $seen$why" }
}
function Invoke-SweepRun {
    param([string]$Dir, [int]$TimeoutSeconds = $script:NodeBudgetSeconds)
    $sw = [Diagnostics.Stopwatch]::StartNew()
    $psi = [Diagnostics.ProcessStartInfo]::new((Resolve-ProgramPath -File 'node' -Stage 'sweep'))
    $psi.ArgumentList.Add('operations/devops/run-worktree-sweep.mjs')
    $psi.ArgumentList.Add('--wait-for-go')
    $psi.WorkingDirectory = $Dir
    $psi.RedirectStandardInput = $true; $psi.RedirectStandardOutput = $true; $psi.RedirectStandardError = $true; $psi.UseShellExecute = $false; $psi.CreateNoWindow = $true
    $p = [Diagnostics.Process]::new(); $p.StartInfo = $psi
    $null = $p.Start()
    $job = [IntPtr]::Zero
    if ($IsWindows) {
        $j = New-SweepJob $p
        $job = $j.Handle
        if ($job -eq [IntPtr]::Zero) {
            try { $p.Kill($true) } catch { }
            [void]$p.WaitForExit(5000)
            throw "the sweep was NOT started: its processes could not be put in a job object ($($j.Problem)), so a timeout could not be trusted to stop removals"
        }
    }
    # Lines are collected AS THEY ARRIVE: what was printed is kept even if a surviving process holds a pipe open and it never reaches its end.
    $streams = @(
        @{ Reader = $p.StandardOutput; Lines = [System.Collections.Generic.List[string]]::new(); Task = $p.StandardOutput.ReadLineAsync() }
        @{ Reader = $p.StandardError; Lines = [System.Collections.Generic.List[string]]::new(); Task = $p.StandardError.ReadLineAsync() }
    )
    # t/3124: the longest awake time between two printed lines (to the 100 ms this loop polls at). Measured only; the limit below is unchanged.
    $began = Get-AwakeSeconds
    $quiet = @{ Last = $began; Longest = 0.0; Any = $false }
    $drain = {
        foreach ($s in $streams) {
            while ($s.Task -and $s.Task.IsCompleted) {
                if ($s.Task.IsFaulted -or $null -eq $s.Task.Result) { $s.Task = $null; break }
                $s.Lines.Add($s.Task.Result); $s.Task = $s.Reader.ReadLineAsync()
                if ($null -ne $quiet.Last) { $now = Get-AwakeSeconds; $quiet.Longest = [Math]::Max($quiet.Longest, $now - $quiet.Last); $quiet.Last = $now; $quiet.Any = $true }
            }
        }
    }
    $p.StandardInput.WriteLine('go'); $p.StandardInput.Close()
    while (-not $p.HasExited -and $sw.Elapsed.TotalSeconds -lt $TimeoutSeconds) { & $drain; $null = $p.WaitForExit(100) }
    $timedOut = -not $p.HasExited
    $termination = $null
    if ($timedOut) {
        $termination = if ($job -ne [IntPtr]::Zero) { Stop-SweepJob $job } else { @{ Confirmed = $false; Text = 'whether all its processes ended was NOT verified' } }
        try { $p.Kill($true) } catch { }
        [void]$p.WaitForExit(5000)
    }
    $after = [Diagnostics.Stopwatch]::StartNew()
    do { & $drain; if (-not @($streams | Where-Object { $_.Task }).Count) { break }; Start-Sleep -Milliseconds 50 } while ($after.Elapsed.TotalSeconds -lt 5)
    if ($job -ne [IntPtr]::Zero) { $null = [AITriad.SweepJob]::CloseHandle($job) }
    $code = if ($timedOut) { 124 } else { $p.ExitCode }
    if ($null -ne $began) {
        $end = Get-AwakeSeconds; $final = $end - $quiet.Last
        Log ('quiet sweep: {0}{1}' -f (Format-QuietText ([Math]::Max($quiet.Longest, $final)) $final ($end - $began) $quiet.Any), $(if ($timedOut) { ', cut off at the limit' }))
    }
    Log ('stage sweep: {0} in {1:N1} s' -f $(if ($timedOut) { "TIMED OUT after $TimeoutSeconds s ($($termination.Text))" } else { "exit $code" }), $sw.Elapsed.TotalSeconds)
    $lines = @(@($streams[0].Lines) + @($streams[1].Lines) | Where-Object { $_ })
    [pscustomobject]@{ Out = $lines; Code = $code; TimedOut = $timedOut; Termination = $(if ($termination) { $termination.Text }) }
}
function Get-SweepTimeoutText([int]$TimeoutSeconds, [string[]]$Output, [string]$Termination) {
    if (-not $Termination) { $Termination = 'whether all its processes ended was NOT verified' }
    $removing = @($Output | Where-Object { $_ -match '^sweep-landed-worktrees: removing ' }) | Select-Object -Last 1
    $last = if ($removing) { "Last removal started: `"$removing`"." } else { 'No removal line was captured, so which worktree was being removed, if any, is UNKNOWN.' }
    "Worktree sweep (automated, t/9, removal mode) TIMED OUT after $TimeoutSeconds s and was told to stop: $Termination. A removal may be HALF DONE (t/2986): $last The per-run log is <git common dir>\worktree-sweep\<date>.log. Do not run git inside that worktree. This ping does not establish how many worktrees were removed.`n`n``````text`n" + ((@($Output) | Select-Object -Last 15) -join "`n") + "`n``````"
}
# t/2986#19, #21: delivered means a successful RPC, an app exit that is present and 0, a real ping reference AND delivery.accepted = true (a ref alone only says the ping was written); anything else is unconfirmed.
function Test-PingConfirmed($Response) {
    try {
        if ($Response.error -or $Response.result.isError) { return $false }
        $run = $Response.result.structuredContent.result
        if ($null -eq $run.code -or $run.code -ne 0) { return $false }
        $sent = [string]$run.stdout | ConvertFrom-Json -ErrorAction Stop
        return (-not $sent.error) -and ([string]$sent.ping -cmatch '\Ap/\d+#\d+\z') -and ($sent.delivery.accepted -eq $true)
    } catch { return $false }
}
function Ping([string]$body) {
    if ($script:LogError) { $body += "`n`nThe wrapper log could not be written ($script:LogError), so this ping may be the only record." }
    try {
        $a = @{ sender = $sender; to = $lead; body = $body } | ConvertTo-Json -Compress
        $rpc = @{ jsonrpc = '2.0'; id = 1; method = 'tools/call'; params = @{ name = 'app_run'; arguments = @{ app = 'chat'; command = 'send'; args = @($a) } } } | ConvertTo-Json -Depth 6 -Compress
        $resp = Invoke-RestMethod -TimeoutSec 20 -Uri 'http://127.0.0.1:7420/api/mcp' -Method Post -ContentType 'application/json' -Headers @{ Accept = 'application/json, text/event-stream' } -Body $rpc
        $out = $resp.result.structuredContent.result.stdout
        if (Test-PingConfirmed $resp) { Log "pinged: $out" }
        else { $script:PingFailed = $true; Log "WARN: ping not confirmed: $(if ($resp) { $resp | ConvertTo-Json -Depth 6 -Compress } else { '(empty response)' })" }
    } catch { $script:PingFailed = $true; Log "WARN: ping failed: $($_.Exception.Message)" }
}
# t/2986#17: an alert that was not delivered must show somewhere other than the log: the task's own result. 3 replaces a 0 only.
$script:PingFailed = $false
function Get-SweepExitCode([int]$Code) { if ($Code -eq 0 -and $script:PingFailed) { 3 } else { $Code } }
function Send-SweepError([string]$Message) {
    Log "ERROR: $Message"
    Ping "Worktree sweep (automated, t/9) wrapper error: $Message. This ping does not establish how many worktrees were removed; the sweep log is the record."
}
try {
    Log '--- start'
    # t/1396: a .git entry alone proves nothing (an empty .git folder makes git walk UP to the repo above); git must say THIS dir is its own top level.
    if (Test-Path $wt) { Assert-WorktreeIsOwnTopLevel $wt }
    if (-not (Test-Path $wt)) { throw "worktree $wt is missing; not creating it from a scheduled task" }
    $dirty = Get-WorktreeDirtyText $wt
    if ($dirty) { throw "main-tools has local changes; not re-detaching over them: $dirty" }
    # git's own error lines go into the ping, not just the log (p/233#345: an exit 128 with no cause).
    $fr = Invoke-GitFetchRetry $wt
    $f = @($fr.Out)
    $f | ForEach-Object { Log "fetch: $_" }
    if ($fr.Code -ne 0) { throw ("git fetch failed (exit $($fr.Code)): " + (($f | Select-Object -Last 3) -join ' | ')) }
    Invoke-WorktreeCheckout $wt
    Log ('stage pre-node: done {0:N1} s after the wrapper started' -f $script:PreNodeClock.Elapsed.TotalSeconds)
    Log ("at origin/main {0}" -f (& git -C $wt rev-parse --short HEAD))
    # run-worktree-sweep.mjs spawns `sh`. A scheduled task's PATH has Git\cmd only (git.exe), not
    # Git\bin (sh.exe): without this the sweep fails with "spawnSync sh ENOENT" (seen 2026-11-26T00:01Z).
    $gitBin = 'C:\Program Files\Git\bin'
    if (-not (Test-Path (Join-Path $gitBin 'sh.exe'))) { throw "sh.exe not found in $gitBin" }
    $env:PATH = "$gitBin;$env:PATH"
    $code = Invoke-SweepAndReport -Dir $wt -TimeoutSeconds (Get-SweepBound $script:PreNodeClock.Elapsed.TotalSeconds)
    exit (Get-SweepExitCode $code)
} catch {
    Send-SweepError $_.Exception.Message
    exit 1
}
