# t/1441 (t/484 tripwire): the scheduled GitHub App installation snapshot. Versioned here (t/1383 pattern); the Windows task
# "AITriad installation snapshot" runs a copy in %LOCALAPPDATA%\aitriad (Install-ScheduledTaskScripts.ps1 puts it there).
# It runs `node operations/devops/installation-snapshot.mjs run <SnapshotDir>` from its OWN detached origin/main worktree
# (.worktrees\installation-snapshot, created if missing, re-detached every run, never the shared checkout). Read-only: it never changes an
# installation, mints a token, or reads the audit log; it reads the org's installations through the signed-in gh (the task must run as that user).
# Snapshots live OUTSIDE the repo (default C:\tmp\c\app-snapshots\snapshots) and are never committed.
#
# Every 6 h, not once a day: the node script writes one file per day, so extra runs are cheap and a missed day heals itself.
# ALERTS go to Security and the Tech Lead, once per NEW state (a state file records who was pinged for which state; a clean run clears it):
#   - node exit 2 (a change was found), 3 (fail-closed: incomplete read, unreadable previous snapshot, same-minute collision) or 4 (missed run);
#   - any other exit, or no output, or a node call that could not start (ERROR);
#   - no snapshot file in the folder, or the newest snapshot file is older than 36 h at the end of the run (a run that cannot write is caught).
# Exit 0 = clean, or alerted and every ping confirmed; exit 1 = a ping was not confirmed (not recorded, so the next run retries) or the wrapper failed.
# Register (read-only, as the user, only when logged on; 00:20, 06:20, 12:20, 18:20 local):
#   schtasks /Create /TN "AITriad installation snapshot" /SC DAILY /ST 00:20 /RI 360 /DU 24:00 /TR "pwsh.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File \"C:\Users\jsnov\AppData\Local\aitriad\installation-snapshot.ps1\"" /F
# Remove:  schtasks /Delete /TN "AITriad installation snapshot" /F   then delete this file, the state file and the .worktrees\installation-snapshot worktree.
# The parameters exist so the Pester test can point the script at a temp repo, a temp snapshot folder and a stub chat endpoint.
param(
    [string]$Repo = 'C:\Users\jsnov\repos\ai-triad-research',
    [string]$WorktreeName = 'installation-snapshot',
    [string]$SnapshotDir = 'C:\tmp\c\app-snapshots\snapshots',
    [string]$StatePath = (Join-Path $env:LOCALAPPDATA 'aitriad\installation-snapshot-state.json'),
    [string]$LogPath = (Join-Path $env:LOCALAPPDATA 'aitriad\installation-snapshot.log'),
    [string]$ChatUri = 'http://127.0.0.1:7420/api/mcp',
    [int]$StaleHours = 36
)
$ErrorActionPreference = 'Stop'
# t/2385 step 1: start-of-run marker - a run that dies before its first real log line still leaves a trace.
# Null-safe (t/1593, CI test-powershell #6330): $env:LOCALAPPDATA is null on a Linux CI runner that dot-sources this script; skip the marker then, never throw.
if ($env:LOCALAPPDATA) {
    try {
        $t2385Dir = Join-Path $env:LOCALAPPDATA 'aitriad'
        if (-not (Test-Path $t2385Dir)) { New-Item -ItemType Directory -Path $t2385Dir -Force | Out-Null }
        Add-Content -Path (Join-Path $t2385Dir 'installation-snapshot.log') -Value ("{0} run start (t/2385)" -f (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ'))
    } catch { Write-Warning "t/2385: could not write the start-of-run marker for installation-snapshot.ps1: $_" }
}
$repo = $Repo
$wt = Join-Path $repo (Join-Path '.worktrees' $WorktreeName)
$log = $LogPath
$sender = 'd6bbb177-724b-466d-8382-67dd16bb3bb9'   # DevOps Worker: the sender (chat refuses a send to yourself; the recipients are others)
$recipients = @(
    @{ Id = 'f76282c8-cab4-442b-8e99-cc75b188af2e'; Name = 'Security' },
    @{ Id = 'ad4e628f-977f-474e-ae78-f0600f1b1066'; Name = 'Tech Lead' }
)
# $script:log, not $log: the lock sweep calls this from inside a scope whose own $Log is its logging script block (t/2971).
function Log([string]$m) { Add-Content -Path $script:log -Value ("{0} {1}" -f (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ'), $m) }
# t/1753 (Lead p/233#894): the stages before the work are BOUNDED. A git call that stalls (12-09: runs that never reported, 5 to 10 min lost before node started, ended by the task's
# 20 min limit without a trace) is killed WITH its child processes after min(GitStageTimeoutSeconds, what is left of PreNodeBudgetSeconds), and the run STOPS with an ERROR and the failure ping;
# a timed-out fetch is NOT retried (retries stay for the quick 'cannot lock ref' and DNS failures). Every bounded call logs one 'stage' line with its elapsed seconds. The budgets are
# checked against the task's 1200 s limit by tests/ScheduledWrapperStages.Tests.ps1 (pre-node 180 s + node hard cap 930 s + margin 60 s = 1170 s). Validated: a whole number in a range, else a throw, never a default.
$script:GitStageTimeoutSeconds = 120
$script:PreNodeBudgetSeconds = 180
function Get-ValidSeconds([string]$Name, $Value, [int]$Min, [int]$Max) {
    $ok = ($Value -is [int] -or $Value -is [long]) -or ($Value -is [string] -and $Value -match '^[0-9]{1,6}$')
    $n = if ($ok) { [int64]$Value } else { -1 }
    if (-not $ok -or $n -lt $Min -or $n -gt $Max) {
        throw ("  Goal:       run the scheduled task with a valid {0}`n  Problem:    {0} must be a whole number of seconds from {1} to {2}; got '{3}'. It is not replaced by a default.`n  Location:   operations/devops/scheduled (the stage limits)`n  Next Steps: 1. Use a whole number from {1} to {2}." -f $Name, $Min, $Max, $Value)
    }
    return [int]$n
}
$script:GitStageTimeoutSeconds = Get-ValidSeconds 'git stage timeout' $script:GitStageTimeoutSeconds 5 300
$script:PreNodeBudgetSeconds = Get-ValidSeconds 'pre-node budget' $script:PreNodeBudgetSeconds 30 600
$script:PreNodeClock = [Diagnostics.Stopwatch]::StartNew()
$script:StageTimes = [System.Collections.Generic.List[string]]::new()
# t/1786 (Security p/275#83): the program to start is the first .exe on PATH. Get-Command can return a .cmd or .bat shim first (a version manager's `git.cmd`, `node.cmd`), and a batch file
# started with an argument list goes through cmd.exe's own parsing, which has well-known argument-injection pitfalls: such a hit is SKIPPED (the next .exe on PATH is used, -All lists every
# match in PATH order) and, when no .exe exists, refused with the shims named. Off Windows there is no PATHEXT and any executable is fine.
function Resolve-ProgramPath {
    param([string]$File, [string]$Stage = 'process')
    $hits = @(Get-Command -Name $File -CommandType Application -All -ErrorAction SilentlyContinue)
    $ok = @($hits | Where-Object { -not $IsWindows -or [IO.Path]::GetExtension($_.Source) -ieq '.exe' })
    if ($ok.Count) { return [string]$ok[0].Source }
    $problem = if ($hits.Count) { "'{0}' was found only as {1}, and a program must be an .exe: a batch shim (.cmd or .bat) is started through cmd.exe, whose argument parsing can be abused." -f $File, ((@($hits | Select-Object -First 3 | ForEach-Object { $_.Source })) -join ', ') } else { "'{0}' was not found on PATH." -f $File }
    throw ("  Goal:       start '{0}' for the stage '{1}'`n  Problem:    {2}`n  Location:   operations/devops/scheduled (Resolve-ProgramPath)`n  Next Steps: 1. Put the real '{0}' (an .exe) on the PATH of the task's user, before any shim (the task runs as the logged-on user). 2. Check it with Get-Command {0} -All in that user's pwsh." -f $File, $Stage, $problem)
}
. (Join-Path $PSScriptRoot 'ContainedProcess.ps1')
function Invoke-BoundedProcess {
    param([string]$File, [string[]]$ArgumentList, [int]$TimeoutSeconds, [string]$Stage)
    $sw = [Diagnostics.Stopwatch]::StartNew()
    # t/1756 (Security p/275#75): the program is resolved to a FULL path first, on PATH only (as the old `& git` did), so the process start never searches the application directory or the
    # current directory; a program that is not found is a clear error, never a fall-back to the bare name. t/1786: on Windows only a real .exe is started (see Resolve-ProgramPath).
    # t/3124: started inside a kill-on-close job and watched for its longest silent gap (ContainedProcess.ps1). The time limit is the caller's, as before.
    $r = Invoke-ContainedProcess -File (Resolve-ProgramPath -File $File -Stage $Stage) -ArgumentList $ArgumentList -TimeoutSeconds $TimeoutSeconds
    $timedOut = $r.TimedOut; $text = $r.Text; $code = $r.ExitCode
    $script:StageTimes.Add(('{0} {1:N0} s{2}' -f $Stage, $sw.Elapsed.TotalSeconds, $(if ($timedOut) { ' (timed out)' } else { '' })))
    Log ('stage {0}: {1} in {2:N1} s' -f $Stage, $(if ($timedOut) { "TIMED OUT after $TimeoutSeconds s (killed with its child processes)" } else { "exit $code" }), $sw.Elapsed.TotalSeconds)
    if ($r.Quiet) { Log ('quiet {0}: {1}' -f $Stage, $r.Quiet) }
    [pscustomobject]@{ Out = @($text -split "`r?`n" | Where-Object { $_ }); Code = $code; TimedOut = $timedOut }
}
function Invoke-GitBounded {
    param([string]$Dir, [string[]]$GitArgs, [string]$Stage)
    $left = [Math]::Floor($script:PreNodeBudgetSeconds - $script:PreNodeClock.Elapsed.TotalSeconds)
    $limit = [Math]::Min($script:GitStageTimeoutSeconds, $left)
    # t/2120: a WRITING stage (it takes locks) is never started with less than 60 s of the pre-node budget left: a writer killed by the limit leaves AUTO_MERGE.lock / packed-refs.lock (12-12 12:03Z). It is SKIPPED with a WARN. Reads (fetch, status) keep their limits.
    $verb = $null; $skipNext = $false
    foreach ($g in $GitArgs) { if ($skipNext) { $skipNext = $false; continue }; if ($g -ceq '-c' -or $g -ceq '-C') { $skipNext = $true; continue }; if ($g -like '-*') { continue }; $verb = $g; break }
    $writing = ($verb -in 'checkout', 'restore', 'reset', 'switch', 'merge', 'clean', 'stash', 'rebase', 'pull') -or ($verb -eq 'worktree' -and @($GitArgs | Where-Object { $_ -in 'add', 'remove', 'prune', 'move', 'repair' }).Count -gt 0)
    $floor = 60
    if ($limit -ge 1 -and $writing -and $left -lt $floor) {
        Log ('WARN: stage {0}: NOT STARTED, a writing git stage needs at least {1} s of the pre-node budget and {2} s are left (a writer killed by the limit leaves lock files)' -f $Stage, $floor, $left)
        $script:StageTimes.Add(('{0} not started ({1} s left)' -f $Stage, $left))
        return [pscustomobject]@{ Out = @(('only {0} s of the pre-node budget are left' -f $left)); Code = 124; TimedOut = $true; NotStarted = $true; Why = ('only {0} s of the {1} s pre-node budget were left and a writing stage needs {2} s; a writer killed by the limit leaves lock files' -f $left, $script:PreNodeBudgetSeconds, $floor) }
    }
    if ($limit -lt 1) {
        Log ('stage {0}: NOT STARTED, the {1} s pre-node budget is spent' -f $Stage, $script:PreNodeBudgetSeconds)
        $script:StageTimes.Add(('{0} not started' -f $Stage))
        return [pscustomobject]@{ Out = @('the pre-node budget is spent'); Code = 124; TimedOut = $true; NotStarted = $true }
    }
    Invoke-BoundedProcess -File 'git' -ArgumentList (@('-C', $Dir) + $GitArgs) -TimeoutSeconds ([int]$limit) -Stage $Stage
}
# t/1772: the stages so far (name and seconds, or 'not started') are kept in $script:StageTimes and printed in the ERROR, so a budget spent by an EARLIER stage names that stage (12-10: the unbounded
# guard used 200 s and the ERROR blamed the fetch, which never ran). A snapshot of the process list (names, ids, start times, CPU seconds; no command lines) is logged first.
function Get-StallSnapshot {
    param([int]$MaxGit = 12, [scriptblock]$Source = { Get-Process -Name git, node, pwsh -ErrorAction SilentlyContinue },
        [scriptblock]$OsSource = { Get-CimInstance Win32_OperatingSystem -OperationTimeoutSec 5 -ErrorAction Stop },
        [scriptblock]$PagingSource = { Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory -OperationTimeoutSec 5 -ErrorAction Stop })
    # t/2876: a short machine makes git go silent, so free memory, free commit and paging rate go on the same line. Each query has its own timeout and failure text.
    $mem = try {
        $os = & $OsSource
        if ($null -eq $os.TotalVisibleMemorySize) { throw 'no data' }
        'free {0:N1} of {1:N1} GB, commit free {2:N1} of {3:N1} GB' -f ($os.FreePhysicalMemory / 1MB), ($os.TotalVisibleMemorySize / 1MB), ($os.FreeVirtualMemory / 1MB), ($os.TotalVirtualMemorySize / 1MB)
    } catch { 'unavailable (' + $_.Exception.Message.Split([char]10)[0].Trim() + ')' }
    $pages = try { $v = (& $PagingSource).PagesPersec; if ($null -eq $v) { '?' } else { [string]$v } } catch { '?' }
    $memText = 'memory: {0}, pages/s {1}' -f $mem, $pages
    try {
        $rows = @(& $Source)
        $counts = (@($rows | Group-Object ProcessName | Sort-Object Name | ForEach-Object { '{0}={1}' -f $_.Name, $_.Count }) -join ' ')
        $gitRows = @($rows | Where-Object { $_.ProcessName -eq 'git' } | ForEach-Object {
                $start = try { $_.StartTime } catch { $null }
                $cpu = try { $_.CPU } catch { $null }
                [pscustomobject]@{ Id = $_.Id; Start = $start; Cpu = $cpu }
            })
        # oldest first (a stuck git is an old one); a process whose start cannot be read goes last
        $gits = @($gitRows | Sort-Object { if ($null -eq $_.Start) { [datetime]::MaxValue } else { $_.Start } } | Select-Object -First $MaxGit | ForEach-Object {
                'id {0} started {1} cpu {2} s' -f $_.Id, $(if ($null -eq $_.Start) { '?' } else { $_.Start.ToUniversalTime().ToString('HH:mm:ss') + 'Z' }), $(if ($null -eq $_.Cpu) { '?' } else { '{0:N1}' -f $_.Cpu })
            })
        return ('snapshot: processes {0}; {1}; {2}' -f $(if ($counts) { $counts } else { 'none seen' }), $(if ($gits.Count) { 'git: ' + ($gits -join ' | ') } else { 'no git process running' }), $memText)
    } catch { return ('snapshot: unavailable (' + $_.Exception.Message.Split([char]10)[0] + '); ' + $memText) }
}
function Assert-NotTimedOut($R, [string]$What) {
    if ($R -and $R.TimedOut) {
        Log (Get-StallSnapshot)
        $stages = if ($script:StageTimes.Count) { $script:StageTimes -join '; ' } else { 'none' }
        if ($R.NotStarted) { $why = if ($R.Why) { $R.Why } else { 'the {0} s pre-node budget was already used up by the earlier stages' -f $script:PreNodeBudgetSeconds }; throw ('ERROR: {0} was not started: {1} ({2}); the run stops here so the task limit does not end it silently' -f $What, $why, $stages) }
        throw ('ERROR: {0} timed out or hit the pre-node budget (exit {1}): {2}; stages so far: {3}; the run stops here so the task limit does not end it silently' -f $What, $R.Code, ((@($R.Out) | Select-Object -Last 2) -join ' | '), $stages)
    }
}
# t/1396 guard (t/1772: bounded, and a function so it is tested): the worktree path must be its own git top level, checked before any other git call on it. A stalled call stops the run naming the guard.
function Assert-WorktreeIsOwnTopLevel {
    param([string]$Dir, [scriptblock]$Runner = { param($d, $a) Invoke-GitBounded -Dir $d -GitArgs $a -Stage 'guard' })
    $gr = & $Runner $Dir @('rev-parse', '--show-toplevel')
    Assert-NotTimedOut $gr 'the t/1396 guard (git rev-parse --show-toplevel)'
    $top = if ($gr.Code -eq 0) { [string](@($gr.Out) | Select-Object -First 1) } else { '' }
    $norm = { param([string]$p) [IO.Path]::GetFullPath($p).TrimEnd([IO.Path]::DirectorySeparatorChar, [IO.Path]::AltDirectorySeparatorChar) }
    if (-not $top -or (& $norm $top) -ine (& $norm $Dir)) { throw "WARN-fatal: $Dir is not a worktree (git says its top level is '$top'); refusing to run git there (it would act on the repo above it)" }
}
# t/1657: a fetch that fails on a benign wake-up race ('cannot lock ref': two tasks fetching at the same instant) or a DNS blip right after a wake
# ('Could not resolve host') is retried, with a WARN per retry; anything else is returned at once. Returns { Out (lines), Code }. Runner and Sleep are injectable for the Pester test.
# t/2118 (Lead p/233#1257): a killed git leaves lock files other than index.lock (AUTO_MERGE.lock, packed-refs.lock, a ref lock). Clear-StaleGitLocks.ps1 (installed next to this script) removes only zero-byte *.lock files
# older than 10 min that no git process older than the file can own, and logs each; a missing or failing sweep never stops the run. Identical in all six wrappers.
function Invoke-StaleLockSweep {
    param([string]$Dir)
    if (-not $PSScriptRoot) { return }
    $sweep = Join-Path $PSScriptRoot 'Clear-StaleGitLocks.ps1'
    if (-not (Test-Path -LiteralPath $sweep)) { Log ('WARN: {0} is not next to this script; stale git locks are not swept (run Install-ScheduledTaskScripts.ps1)' -f $sweep); return }
    try { . $sweep; $null = Clear-StaleGitLocks -Dir $Dir -Log { param($m) Log $m } } catch { Log ('WARN: sweeping stale git locks failed: ' + (($_.Exception.Message -split "`n")[0])) }
}
# t/2128 (Lead p/233#1312): the 12-12 18:40Z fetch hung 120 s with no 'Operation too slow', so it hung BEFORE any data flowed, and the log only said 'killed'. The fetch now writes git's own trace (GIT_TRACE and GIT_TRACE_CURL, no
# bodies) to ONE file per run, %LOCALAPPDATA%\aitriad\git-trace-<wrapper>-<start>.log (the last 5 per wrapper kept), and when the fetch is KILLED at its budget the last 40 lines of that file go into the wrapper log, so the next timeout
# names its phase (resolving, connecting, TLS, sending, waiting for the answer). Git writes the Authorization header as <redacted> by itself (GIT_TRACE_REDACT is forced to 1 here, and was checked on a real header on 12-12); the
# appended tail is redacted again (credentials, token shapes, cookies, userinfo in URLs). The trace never changes the fetch, its arguments, its limit or its retry. Every failure to set it up is a WARN and the fetch runs untraced.
function Invoke-GitFetchTraced {
    param([string]$Dir, [string]$Name = $(try { [IO.Path]::GetFileNameWithoutExtension($PSCommandPath) } catch { 'wrapper' }), [string]$TraceDir = $(if ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA 'aitriad' } else { '' }), [int]$Keep = 5, [int]$TailLines = 40)
    $fetchArgs = @('-c', 'http.lowSpeedLimit=1000', '-c', 'http.lowSpeedTime=20', '-c', 'gc.auto=0', '-c', 'maintenance.auto=false', 'fetch', '-q', 'origin', 'main')   # t/2165: no auto-gc or auto-maintenance under the wrapper's fetch (our tree-kill must never land on one)
    if (-not $script:GitTraceFile) {
        try {
            if (-not $TraceDir -or -not (Test-Path -LiteralPath $TraceDir)) { throw ('the trace folder "{0}" does not exist' -f $TraceDir) }
            $old = @(Get-ChildItem -LiteralPath $TraceDir -Filter ('git-trace-{0}-*.log' -f $Name) -File -ErrorAction Stop | Where-Object { $_.Name -match ('^git-trace-' + [regex]::Escape($Name) + '-\d{8}T\d{6}Z\.log$') } | Sort-Object Name -Descending)
            foreach ($f in @($old | Select-Object -Skip ($Keep - 1))) { Remove-Item -LiteralPath $f.FullName -Force -ErrorAction Stop }
            $script:GitTraceFile = Join-Path $TraceDir ('git-trace-{0}-{1}.log' -f $Name, (Get-Date).ToUniversalTime().ToString('yyyyMMddTHHmmssZ'))
        } catch { Log ('WARN: the git trace is not used this run ({0}); the fetch runs without it' -f $_.Exception.Message.Split([char]10)[0]) }
    }
    if (-not $script:GitTraceFile) { return Invoke-GitBounded -Dir $Dir -GitArgs $fetchArgs -Stage 'git fetch' }
    $vars = 'GIT_TRACE', 'GIT_TRACE_CURL', 'GIT_TRACE_CURL_NO_DATA', 'GIT_TRACE_REDACT'
    $saved = @{}; foreach ($v in $vars) { $saved[$v] = [Environment]::GetEnvironmentVariable($v) }
    $gitPath = $script:GitTraceFile.Replace('\', '/')   # git on Windows ignores a trace path written with backslashes
    try {
        [Environment]::SetEnvironmentVariable('GIT_TRACE', $gitPath); [Environment]::SetEnvironmentVariable('GIT_TRACE_CURL', $gitPath)
        [Environment]::SetEnvironmentVariable('GIT_TRACE_CURL_NO_DATA', '1'); [Environment]::SetEnvironmentVariable('GIT_TRACE_REDACT', '1')
        $r = Invoke-GitBounded -Dir $Dir -GitArgs $fetchArgs -Stage 'git fetch'
    } finally { foreach ($v in $vars) { [Environment]::SetEnvironmentVariable($v, $saved[$v]) } }
    if ($r.TimedOut -and -not $r.NotStarted) {
        try {
            if (Test-Path -LiteralPath $script:GitTraceFile) {
                Log ('fetch trace (last {0} lines of {1}):' -f $TailLines, (Split-Path -Leaf $script:GitTraceFile))
                foreach ($l in @(Get-Content -LiteralPath $script:GitTraceFile -Tail $TailLines)) {
                    $p = $l -replace '(?i)\b((?:proxy-)?authorization\s*:\s*).*$', '$1<redacted>'
                    $p = $p -replace '(?i)\b((?:set-)?cookie\s*:\s*).*$', '$1<redacted>'
                    $p = $p -replace 'gh[pousr]_[A-Za-z0-9]{10,}|github_pat_[A-Za-z0-9_]{10,}', '<redacted-token>'
                    $p = $p -replace '(?i)(x-access-token:)[^\s@/]+', '$1<redacted>'
                    $p = $p -replace '(?<=://)[^/\s]+@', '<redacted>@'
                    Log ('  ' + $p)
                }
            } else { Log 'fetch trace: git wrote no trace file, so it hung before it started tracing (the process start itself)' }
        } catch { Log ('WARN: the fetch trace could not be read: ' + $_.Exception.Message.Split([char]10)[0]) }
    }
    return $r
}
# t/2127 (TL p/143#332): a stalled fetch used to sit at the 120 s kill (a killed git leaves lock files, t/2118). With http.lowSpeedLimit=1000 / http.lowSpeedTime=20 on the command line a transfer under 1000 bytes/s for 20 s aborts with
# 'Operation too slow', which is retryable, so the retry below runs instead. Measured on a local server that accepts and never answers: aborted at 20.4 s; without the options still stalled at 45 s.
function Invoke-GitFetchRetry {
    param([string]$Dir, [scriptblock]$Runner = { param($d) Invoke-GitFetchTraced -Dir $d }, [scriptblock]$Sleep = { param($s) Start-Sleep -Seconds $s }, [int[]]$DelaysSeconds = @(5, 30, 120))
    $attempt = 0
    while ($true) {
        $r = & $Runner $Dir
        Assert-NotTimedOut $r 'git fetch'
        if ($r.Code -eq 0) { return $r }
        $text = (@($r.Out) -join ' ')
        $retryable = $text -match 'cannot lock ref|Could not resolve host|Temporary failure in name resolution|Unable to create ''[^'']+\.lock'': File exists|Operation too slow'
        if ($retryable -and $text -match '\.lock''?: File exists') { Invoke-StaleLockSweep -Dir $Dir }
        if (-not $retryable -or $attempt -ge $DelaysSeconds.Count) { return $r }
        Log ('WARN: git fetch failed with a retryable error (try {0} of {1}): {2}; retrying in {3} s' -f ($attempt + 1), ($DelaysSeconds.Count + 1), $text.Substring(0, [Math]::Min(160, $text.Length)), $DelaysSeconds[$attempt])
        & $Sleep $DelaysSeconds[$attempt]
        $attempt++
    }
}
# t/2043 (Lead p/233#1106; 12-11 19:12Z): a git checkout killed at its time bound leaves a zero-byte index.lock in the worktree's git directory and a half-applied tree, so every later tick fails too.
# After a bounded git call in the task's OWN worktree is killed, Repair-KilledWorktree (a) removes <gitdir>/index.lock when it is not newer than the kill and NO git process names this worktree on its command line,
# then (b) forces the checkout of origin/main in that worktree, logging how many tracked files it reset. Only a LINKED worktree (a .git FILE naming its git directory) is ever touched: a directory .git, as the shared
# checkout has, is refused. If the git processes cannot be listed, or one names the worktree, nothing is removed or forced. The killed stage still ends the run as ERROR (the caller throws); the NEXT tick starts clean.
# LIMIT: a git started with this worktree as its working directory but without the path on its command line cannot be seen (the command line is all Windows gives without a handle on the process).
function Get-WorktreeGitDir {
    param([string]$Dir)
    $dotGit = [IO.Path]::Combine($Dir, '.git')
    if (-not (Test-Path -LiteralPath $dotGit -PathType Leaf)) { return $null }
    $first = Get-Content -LiteralPath $dotGit -TotalCount 1 -ErrorAction SilentlyContinue
    if ($first -notmatch '^gitdir:\s*(.+?)\s*$') { return $null }
    $p = $Matches[1]
    $full = if ([IO.Path]::IsPathRooted($p)) { $p } else { [IO.Path]::Combine($Dir, $p) }
    [IO.Path]::GetFullPath($full).TrimEnd('\', '/')
}
function Get-GitCommandLines {
    try {
        if ($IsWindows) { return ,@(Get-CimInstance -ClassName Win32_Process -Filter "Name LIKE 'git%'" -ErrorAction Stop | ForEach-Object { [string]$_.CommandLine } | Where-Object { $_ }) }
        return ,@(& ps -axo 'args=' 2>$null | Where-Object { $_ -match '(^|/)git( |$)' })
    } catch { return $null }
}
function Repair-KilledWorktree {
    param(
        [string]$Dir,
        [datetime]$KillTime = [datetime]::UtcNow,
        [scriptblock]$GitProcesses = { Get-GitCommandLines },
        [scriptblock]$HealRunner = { param($d, $a) Invoke-BoundedProcess -File 'git' -ArgumentList (@('-C', $d) + $a) -TimeoutSeconds 60 -Stage ('heal git ' + $a[0]) },
        # t/3066: the lock goes through ONE exclusive handle (Remove-KilledGitLock in Clear-StaleGitLocks.ps1, installed next to this script), never by path.
        [scriptblock]$LockRemover = { param($file, $killed) if (-not (Get-Command Remove-KilledGitLock -ErrorAction SilentlyContinue)) { . (Join-Path $PSScriptRoot 'Clear-StaleGitLocks.ps1') }; Remove-KilledGitLock -Path $file -KillTime $killed }
    )
    $gitDir = Get-WorktreeGitDir $Dir
    if (-not $gitDir -or -not (Test-Path -LiteralPath $gitDir -PathType Container)) {
        Log ('WARN: not healing after the killed git: {0} is not a linked worktree (no .git file naming a git directory); the shared checkout and any main working tree are never forced' -f $Dir)
        return 'refused'
    }
    $cmds = & $GitProcesses
    if ($null -eq $cmds) { Log ('WARN: not healing after the killed git in {0}: the running git processes could not be listed, so a live git cannot be ruled out; the lock and the tree are left as they are' -f $Dir); return 'unknown' }
    $norm = { param([string]$s) $s.Replace('\', '/').ToLowerInvariant() }
    $me = & $norm $Dir
    $live = @(@($cmds) | Where-Object { (& $norm ([string]$_)).Contains($me) })
    if ($live.Count) { Log ('WARN: not healing after the killed git in {0}: {1} git process(es) still name this worktree on their command line (first: {2}); the lock and the tree are left as they are' -f $Dir, $live.Count, ([string]$live[0]).Substring(0, [Math]::Min(120, ([string]$live[0]).Length))); return 'live-git' }
    $lock = Join-Path $gitDir 'index.lock'
    if (Test-Path -LiteralPath $lock) {
        try { $did = & $LockRemover $lock $KillTime }
        catch { Log ('WARN: not healing after the killed git in {0}: {1} could not be removed ({2}); the lock and the tree are left as they are' -f $Dir, $lock, (($_.Exception.Message -split "`n")[0])); return 'lock-kept' }
        if ($did.Newer) { Log ('WARN: not healing after the killed git in {0}: {1} is newer than the kill ({2:o} > {3:o}), so it is not the killed git''s; left as it is' -f $Dir, $lock, $did.Written, $KillTime.ToUniversalTime()); return 'lock-newer' }
        if ($did.Why) { Log ('WARN: not healing after the killed git in {0}: {1} was left alone: {2}' -f $Dir, $lock, $did.Why); return 'lock-kept' }
        Log ('WARN: removed the stale {0} left by the killed git (last written {1:o}; no git process names {2})' -f $lock, $did.Written, $Dir)
    }
    Invoke-StaleLockSweep -Dir $Dir
    $st = & $HealRunner $Dir @('status', '--porcelain', '--untracked-files=no')
    $n = if ($st -and $st.Code -eq 0) { @(@($st.Out) | Where-Object { $_ }).Count } else { -1 }
    $f = & $HealRunner $Dir @('checkout', '-f', '--detach', 'origin/main')
    @($f.Out) | ForEach-Object { Log "heal checkout -f: $_" }
    # t/2971: the heal's own git can be killed (or fail) and leave the lock again; say so, or the next tick fails on a lock nobody was told about
    if ($f.Code -ne 0 -and (Test-Path -LiteralPath $lock)) { Log ('WARN: the heal left {0} behind ({1} bytes, written {2:o}); the next checkout fails on it until the stale-lock sweep may remove it (0 bytes, 10 min old, no older git) or a person checks it' -f $lock, (Get-Item -LiteralPath $lock -Force).Length, (Get-Item -LiteralPath $lock -Force).LastWriteTimeUtc) }
    if ($f.Code -ne 0) { Log ('WARN: the forced checkout of origin/main in {0} after the killed git failed (exit {1}); the next tick will report it' -f $Dir, $f.Code); return 'heal-failed' }
    Log ('WARN: forced the checkout of origin/main in {0} after the killed git; {1} tracked file(s) were reset ({2})' -f $Dir, $(if ($n -ge 0) { $n } else { 'count unknown' }), $(if ($n -ge 0) { 'status read before the force' } else { 'status could not be read' }))
    return 'healed'
}
# t/1670: the task's own worktree must reach origin/main or the run STOPS (the old code ran for hours after a failed checkout and logged 'clean': the CRLF phantom, 2026-12-08).
# A tracked modification that differs from HEAD only in line endings or whitespace (a content-clean phantom) is healed with a forced checkout, with a WARN naming the files;
# any real change, and any other checkout failure, throws. Runner is injectable for the Pester test. Only ever called on the task's own worktree.
function Invoke-WorktreeCheckout {
    param([string]$Dir, [scriptblock]$Runner = { param($d, $a) Invoke-GitBounded -Dir $d -GitArgs $a -Stage ('git ' + ((@($a) | Where-Object { $_ -notmatch '^-' -and $_ -ne 'core.quotepath=false' } | Select-Object -First 1))) }, [scriptblock]$Exists = { param($p) Test-Path -LiteralPath $p }, [scriptblock]$Heal = { param($d) Repair-KilledWorktree -Dir $d })
    $inner = $Runner; $Runner = { param($d, $a) $x = & $inner $d $a; if ($x -and $x.TimedOut -and -not $x.NotStarted) { try { $null = & $Heal $d } catch { Log ('WARN: healing the worktree after the killed git failed: ' + $_.Exception.Message) } }; Assert-NotTimedOut $x ('git ' + ($a -join ' ')); $x }   # t/1753: any timed-out git call stops the run (a plain scriptblock: it must see the script-scope functions)
    $r = & $Runner $Dir @('checkout', '-q', '--detach', 'origin/main')
    @($r.Out) | ForEach-Object { Log "checkout: $_" }
    if ($r.Code -ne 0 -and (@($r.Out) -join ' ') -match '\.lock''?: File exists') {   # t/2971: the same stale-lock sweep as a fetch lock error, then ONE retry
        Log ('WARN: the first checkout failed on a lock, retrying once: ' + (@($r.Out) -match 'File exists' | Select-Object -First 1))   # said before the sweep and the retry, which may print nothing
        Invoke-StaleLockSweep -Dir $Dir
        Log 'checkout retry: starting'   # logged before it runs, so a retry that prints nothing is still known to have run
        $r = & $Runner $Dir @('checkout', '-q', '--detach', 'origin/main')
        @($r.Out) | ForEach-Object { Log "checkout retry: $_" }
    }
    if ($r.Code -eq 0) { return }
    $text = (@($r.Out) -join ' ')
    if ($text -match 'would be overwritten|Please commit your changes or stash') {
        $st = & $Runner $Dir @('status', '--porcelain', '--untracked-files=no')
        $files = @($st.Out | Where-Object { $_ })
        $df = & $Runner $Dir @('diff', 'HEAD', '--ignore-cr-at-eol', '--ignore-all-space', '--quiet')
        if ($st.Code -eq 0 -and $files.Count -gt 0 -and $df.Code -eq 0) {
            # t/1688 (Security p/275#32 a): never force in the MAIN working tree (the 12-08 incident class): only a LINKED worktree, where --git-dir differs from --git-common-dir.
            $gd = & $Runner $Dir @('rev-parse', '--git-dir')
            $cd = & $Runner $Dir @('rev-parse', '--git-common-dir')
            $abs = { param($o) $p = @($o.Out) | Select-Object -First 1; if ($o.Code -ne 0 -or -not $p) { return $null }; $full = if ([IO.Path]::IsPathRooted($p)) { $p } else { [IO.Path]::Combine($Dir, $p) }; [IO.Path]::GetFullPath($full).TrimEnd('\', '/') }
            $gdAbs = & $abs $gd; $cdAbs = & $abs $cd
            $cmp = if ($IsWindows) { [StringComparison]::OrdinalIgnoreCase } else { [StringComparison]::Ordinal }
            if (-not $gdAbs -or -not $cdAbs -or [string]::Equals($gdAbs, $cdAbs, $cmp)) {
                throw ('git checkout --detach origin/main refused: {0} is not a linked worktree (git-dir {1}, common dir {2}); a forced checkout is only ever done in a task''s own linked worktree, never in the main working tree' -f $Dir, $gdAbs, $cdAbs)
            }
            # t/1688 (Security p/275#32 c): a forced checkout replaces an untracked or ignored file standing where origin/main ADDS one; list them and refuse.
            $in = & $Runner $Dir @('-c', 'core.quotepath=false', 'diff', '--name-only', '--no-renames', '--diff-filter=A', 'HEAD', 'origin/main')
            if ($in.Code -ne 0) { throw ('could not read the files origin/main adds in {0} (exit {1}); not forcing' -f $Dir, $in.Code) }
            $hit = @(@($in.Out) | Where-Object { $_ -and (& $Exists ([IO.Path]::Combine($Dir, $_))) })
            if ($hit.Count) { throw ('git checkout --detach origin/main refused: {0} holds {1} untracked or ignored file(s) a forced checkout would overwrite ({2}); not forcing' -f $Dir, $hit.Count, (($hit | Select-Object -First 5) -join ' | ')) }
            Log ('WARN: healing {0} modified file(s) in {1} that differ from HEAD only in line endings or whitespace ({2}); forcing the checkout' -f $files.Count, $Dir, (($files | Select-Object -First 5) -join ' | '))
            $f = & $Runner $Dir @('checkout', '-f', '--detach', 'origin/main')
            @($f.Out) | ForEach-Object { Log "checkout -f: $_" }
            if ($f.Code -eq 0) { return }
            throw ('git checkout -f --detach origin/main failed after healing a phantom (exit {0}): {1}' -f $f.Code, ((@($f.Out) | Select-Object -Last 3) -join ' | '))
        }
        throw ('git checkout --detach origin/main refused: {0} has local changes that are more than line endings ({1}); not forcing, and the run stops so the old code does not run as if it were current' -f $Dir, (($files | Select-Object -First 5) -join ' | '))
    }
    throw ('git checkout --detach origin/main failed (exit {0}): {1}' -f $r.Code, ((@($r.Out) | Select-Object -Last 3) -join ' | '))
}
function Send-Ping([string]$to, [string]$body) {
    try {
        $a = @{ sender = $sender; to = $to; body = $body } | ConvertTo-Json -Compress
        $rpc = @{ jsonrpc = '2.0'; id = 1; method = 'tools/call'; params = @{ name = 'app_run'; arguments = @{ app = 'chat'; command = 'send'; args = @($a) } } } | ConvertTo-Json -Depth 6 -Compress
        $resp = Invoke-RestMethod -Uri $ChatUri -Method Post -ContentType 'application/json' -Headers @{ Accept = 'application/json, text/event-stream' } -Body $rpc
        $out = $resp.result.structuredContent.result.stdout
        if ($out -and $out -match '"ping"') { Log "pinged ${to}: $out"; return $true }
        Log "WARN: ping to $to not confirmed: $out"
    } catch { Log "WARN: ping to $to failed: $($_.Exception.Message)" }
    return $false
}
function Get-State { if (Test-Path -LiteralPath $StatePath) { try { return Get-Content -Raw -LiteralPath $StatePath | ConvertFrom-Json } catch { Log "WARN: state file unreadable; treating every alert as new" } }; return $null }
function Set-State($key, $pinged) { if ($key) { @{ key = $key; pinged = @($pinged) } | ConvertTo-Json -Compress | Set-Content -LiteralPath $StatePath } elseif (Test-Path -LiteralPath $StatePath) { Remove-Item -LiteralPath $StatePath -Force } }
function Send-Alert([string]$key, [string]$body) {
    $st = Get-State
    $already = if ($st -and $st.key -eq $key) { @($st.pinged) } else { @() }
    $pinged = New-Object System.Collections.Generic.List[string]
    if ($already.Count) { $pinged.AddRange([string[]]$already) }
    $allOk = $true
    foreach ($r in $recipients) {
        if ($already -contains $r.Id) { Log "already pinged $($r.Name) for this state ($key)"; continue }
        if (Send-Ping $r.Id $body) { $pinged.Add($r.Id) } else { $allOk = $false }
    }
    Set-State $key $pinged
    if (-not $allOk) { Log 'WARN: not every ping was confirmed; the next run retries the missing ones' }
    return $allOk
}
function Format-Body([string]$head, [string]$text) { $nl = [Environment]::NewLine; $fence = '`' * 3; return $head + $nl + $nl + $fence + 'text' + $nl + $text + $nl + $fence }
function Get-Hash([string]$t) { [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes($t))).Replace('-', '').Substring(0, 16).ToLowerInvariant() }
try {
    Log '--- start'
    # t/1396 guard (same as the drift script): the worktree path must be its own git top level, checked before any other git call on it.
    if (Test-Path $wt) { Assert-WorktreeIsOwnTopLevel $wt }
    if (-not (Test-Path $wt)) {
        Invoke-GitFetchRetry $repo | Out-Null
        $wa = Invoke-GitBounded -Dir $repo -GitArgs @('worktree', 'add', '-q', '--detach', $wt, 'origin/main') -Stage 'worktree add'
        @($wa.Out) | ForEach-Object { Log "worktree: $_" }
        Assert-NotTimedOut $wa 'git worktree add'
    }
    (Invoke-GitFetchRetry $wt).Out | ForEach-Object { Log "fetch: $_" }
    Invoke-WorktreeCheckout $wt
    Log ('stage pre-node: done {0:N1} s after the wrapper started' -f $script:PreNodeClock.Elapsed.TotalSeconds)
    # A scheduled task's PATH may lack node, gh and git: add the standard folders that exist.
    foreach ($d in 'C:\Program Files\nodejs', 'C:\Program Files\GitHub CLI', 'C:\Program Files\Git\cmd') {
        if ((Test-Path $d) -and (($env:PATH -split ';') -notcontains $d)) { $env:PATH = "$d;$env:PATH" }
    }
    $reasons = New-Object System.Collections.Generic.List[string]
    $detail = New-Object System.Collections.Generic.List[string]
    $node = Join-Path $wt 'operations\devops\installation-snapshot.mjs'
    $code = $null; $out = @()
    try {
        $out = @(& node $node run $SnapshotDir 2>&1 | ForEach-Object { "$_" })
        $code = $LASTEXITCODE
    } catch { $out = @("node could not run: $($_.Exception.Message)"); $code = -1 }
    $out | ForEach-Object { Log "snapshot: $_" }
    Log "node exit $code"
    $detail.AddRange([string[]]@($out | Select-Object -Last 15))
    if ($code -eq 0) { }
    elseif ($code -in 2, 3, 4) { $reasons.Add("node-exit-$code") }
    else { $reasons.Add("error-exit-$code") }
    if ($code -eq 0 -and $out.Count -eq 0) { Log 'note: exit 0 with no output' }
    # Missed-run check: the newest snapshot file must be younger than $StaleHours at the end of the run.
    $newest = @(Get-ChildItem -LiteralPath $SnapshotDir -Filter 'snapshot-*.json' -File -ErrorAction SilentlyContinue | Sort-Object LastWriteTimeUtc -Descending) | Select-Object -First 1
    if (-not $newest) { $reasons.Add('no-snapshot-found'); $detail.Add("no snapshot file in $SnapshotDir") }
    else {
        $ageH = ((Get-Date).ToUniversalTime() - $newest.LastWriteTimeUtc).TotalHours
        Log ("newest snapshot {0} is {1:N1} h old (alert over {2} h)" -f $newest.Name, $ageH, $StaleHours)
        if ($ageH -gt $StaleHours) { $reasons.Add('snapshot-stale'); $detail.Add(("newest snapshot {0} is {1:N1} h old (over {2} h): runs are not writing" -f $newest.Name, $ageH, $StaleHours)) }
    }
    if ($reasons.Count -eq 0) { Set-State $null @(); Log 'clean: no alert'; exit 0 }
    # One state per set of reasons plus the alert text, so a repeat of the same state is not pinged again.
    $key = ($reasons -join ',') + ':' + (Get-Hash (($reasons -join ',') + '|' + (($out | Where-Object { $_ -match '^(ALERT|FAIL-CLOSED|MISSED)' }) -join '|')))
    $body = Format-Body "GitHub App installation snapshot ALERT (automated, t/1441, t/484 tripwire): $($reasons -join ', ')." (($detail | Select-Object -First 20) -join [Environment]::NewLine)
    if (Send-Alert $key $body) { exit 0 } else { exit 1 }
} catch {
    $msg = $_.Exception.Message
    Log "ERROR: $msg"
    # The tripwire itself failing (for example the worktree guard refused) must reach a human too, once per distinct message.
    $null = Send-Alert ('wrapper-error:' + (Get-Hash $msg)) (Format-Body 'GitHub App installation snapshot WRAPPER ERROR (automated, t/1441): the run did not complete, so no snapshot check happened.' $msg)
    exit 1
}
