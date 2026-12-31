# t/1499 (PR doctor 3/3, design t/1495#2): the scheduled wrapper for the PR doctor sweep. Versioned here (t/1383 pattern); the Windows task
# "AITriad PR doctor" runs a copy in %LOCALAPPDATA%\aitriad (Install-ScheduledTaskScripts.ps1 puts it there). Every 30 minutes it runs
# `node operations/devops/pr-doctor-sweep.mjs` from its OWN detached origin/main worktree (.worktrees\pr-doctor, created if missing, re-detached every run,
# never the shared checkout). The t/1396 guard runs first: the worktree path must be its own git top level before any other git call on it.
#
# THE DEFAULT IS A DRY RUN: with no switch the sweep only logs what it WOULD do (pr-doctor-sweep.mjs's own default). Going live is a CHANGE OF THE TASK
# COMMAND LINE, made by the DevOps Lead on the TL's go, one class at a time:  -SendPings  (the ping classes, which include approved-green-not-queued: the doctor never enqueues, t/1611)  and/or  -ActClasses rerun (the only acting class; an old -ActClasses enqueue is ignored with a WARN).
# -InitLedger is for the very first run only (a missing ledger is otherwise untrusted: the sweep acts on nothing and pings).
# -ChaseStalled (t/2999, OFF by default) passes --chase-stalled: late-review chases and the daily stalled list. It sends only together with -SendPings, and
# adding it to the task command line needs its own go (DevOps Lead t/2999#59).
# TOKENS (Security t/1495#5 (1)): the sweep's reads and comments use the REVIEWER-APP token. This wrapper mints it with Invoke-AsAgentApp (the token lives only
# for the node run and is revoked after), hands it to node as $env:PR_DOCTOR_APP_TOKEN, and CLEARS GH_TOKEN inside the block, so the user's gh (the only thing
# allowed to rerun a check) never carries the App token. If the App token cannot be minted the sweep falls back to the user's gh
# for reads and comments (the fallback Security accepted) and this wrapper logs a WARN. Nothing here reads or prints a token.
# ALERTS go to the DevOps Lead, once per NEW state (a state file; a clean run clears it): a node exit that is not 0, or a wrapper failure (the guard refusing,
# a git failure). The watchdog (pr-doctor-watchdog.ps1) is a SEPARATE task that catches a dead schedule.
# Register (NOT done by this change; only on the Lead's say, as the user, only when logged on):
#   schtasks /Create /TN "AITriad PR doctor" /SC DAILY /ST 00:10 /RI 30 /DU 24:00 /TR "pwsh.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File \"C:\Users\jsnov\AppData\Local\aitriad\pr-doctor.ps1\"" /F
#   then set ExecutionTimeLimit PT20M, StartWhenAvailable, MultipleInstances IgnoreNew (Set-ScheduledTask), as for 'AITriad installation snapshot'.
# Remove:  schtasks /Delete /TN "AITriad PR doctor" /F   then delete this file, the state/last-run files and the .worktrees\pr-doctor worktree.
# The parameters exist so the Pester test can point the script at a temp repo, temp files and a stub chat endpoint; the defaults are what the task uses.
param(
    [string]$Repo = 'C:\Users\jsnov\repos\ai-triad-research',
    [string]$WorktreeName = 'pr-doctor',
    [string]$LedgerPath = (Join-Path $env:LOCALAPPDATA 'aitriad\pr-doctor.json'),
    [string]$LogPath = (Join-Path $env:LOCALAPPDATA 'aitriad\pr-doctor.log'),
    [string]$WrapperLogPath = (Join-Path $env:LOCALAPPDATA 'aitriad\pr-doctor-wrapper.log'),
    [string]$StatePath = (Join-Path $env:LOCALAPPDATA 'aitriad\pr-doctor-alert-state.json'),
    [string]$LastRunPath = (Join-Path $env:LOCALAPPDATA 'aitriad\pr-doctor-last-run.json'),
    [string]$ChatUri = 'http://127.0.0.1:7420/api/mcp',
    [switch]$SendPings,
    [string]$ActClasses = '',
    [string]$DailyCap = '',
    [switch]$InitLedger,
    [switch]$ChaseStalled,
    [switch]$NoAppToken,
    [switch]$ForceToolsClone,   # t/2386: use the lean tools clone even with an explicit -Repo (the Pester test of the clone path; the task passes neither)
    [string]$StageTimeoutArg = '',   # t/2932: tests only; empty keeps the built-in git stage limit
    [string]$PreNodeArg = '',        # t/2932: tests only; empty keeps the built-in pre-node budget
    [string]$NodeLimitArg = ''       # t/2932: tests only; empty keeps the built-in node hard limit
)
$ErrorActionPreference = 'Stop'
# t/2385 step 1: start-of-run marker - a run that dies before its first real log line still leaves a trace.
# Null-safe (t/1593, CI test-powershell #6330): $env:LOCALAPPDATA is null on a Linux CI runner that dot-sources this script; skip the marker then, never throw.
if ($env:LOCALAPPDATA) {
    try {
        $t2385Dir = Join-Path $env:LOCALAPPDATA 'aitriad'
        if (-not (Test-Path $t2385Dir)) { New-Item -ItemType Directory -Path $t2385Dir -Force | Out-Null }
        Add-Content -Path (Join-Path $t2385Dir 'pr-doctor-wrapper.log') -Value ("{0} run start (t/2385)" -f (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ'))
    } catch { Write-Warning "t/2385: could not write the start-of-run marker for pr-doctor.ps1: $_" }
}
$repo = $Repo
$wt = Join-Path $repo (Join-Path '.worktrees' $WorktreeName)
# t/2386: the task fetches into, and adds its worktree from, the lean tools clone (ToolsClone.ps1), not the shared checkout. An explicit -Repo (the Pester test's temp repo) keeps the old behaviour.
. (Join-Path $PSScriptRoot 'ToolsClone.ps1')
$script:SharedRepo = $Repo
$script:UsingToolsClone = ($ForceToolsClone -or -not $PSBoundParameters.ContainsKey('Repo'))
if ($script:UsingToolsClone) { $script:ToolsPaths = Get-ToolsClonePaths -LocalAppData $env:LOCALAPPDATA -Name $WorktreeName; $repo = $script:ToolsPaths.Clone; $wt = $script:ToolsPaths.Worktree }
$log = $WrapperLogPath
$sender = 'd6bbb177-724b-466d-8382-67dd16bb3bb9'   # DevOps Worker: the sender (chat refuses a send to yourself). Same pattern as installation-snapshot, shared-checkout-drift, stuck-pr-ping, worktree-sweep and the watchdog (t/1503#4 (8)).
$lead = 'cad2074a-520d-414b-a665-d505a9d24de5'     # DevOps Lead: the recipient
function Log([string]$m) { Add-Content -Path $script:log -Value ("{0} {1}" -f (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ'), $m) }
# t/1753 (Lead p/233#894): the stages before the work are BOUNDED. A git call that stalls (12-09: runs that never reported, 5 to 10 min lost before node started, ended by the task's
# 20 min limit without a trace) is killed WITH its child processes after min(GitStageTimeoutSeconds, what is left of PreNodeBudgetSeconds), and the run STOPS with an ERROR and the failure ping;
# a timed-out fetch is NOT retried (retries stay for the quick 'cannot lock ref' and DNS failures). Every bounded call logs one 'stage' line with its elapsed seconds. The budgets are
# checked against the task's 1200 s limit by tests/ScheduledWrapperStages.Tests.ps1 (pre-node + node hard cap 930 s + margin 60 s <= 1200 s; was 180 + 930 + 60 = 1170, now 210 + 930 + 60 = 1200). Validated: a whole number in a range, else a throw, never a default.
$script:GitStageTimeoutSeconds = 120
# TEMPORARY STOPGAP (t/2876, TL ruling p/9#2323; REVERT BY: 180 once t/2871's underlying cause is fixed and verified; the revert is tracked in t/2876, not left to closing t/2871).
# 12-22 10:40 EST: the fetch succeeded in 105.8 s and the checkout (a writing stage, 60 s minimum) was then NOT STARTED with 54 s of the old 180 s left, so no PR was checked. 210 s is the most the task
# limit allows (1200 - 930 node cap - 60 margin). It keeps a 120 s fetch AND the 60 s writer minimum: 210 - 120 = 90 s, of which the guard and the two rev-parse stages use about 15 to 25 s. Not changed: the 120 s per-git limit, the 60 s writer minimum, the 60/day valve.
$script:PreNodeBudgetSeconds = 210
# t/2932: tests shorten the two limits through these (validated below like the constants); the scheduled task passes neither.
if ($StageTimeoutArg) { $script:GitStageTimeoutSeconds = $StageTimeoutArg }
if ($PreNodeArg) { $script:PreNodeBudgetSeconds = $PreNodeArg }
function Get-ValidSeconds([string]$Name, $Value, [int]$Min, [int]$Max) {
    $ok = ($Value -is [int] -or $Value -is [long]) -or ($Value -is [string] -and $Value -match '^[0-9]{1,6}$')
    $n = if ($ok) { [int64]$Value } else { -1 }
    if (-not $ok -or $n -lt $Min -or $n -gt $Max) {
        throw ("  Goal:       run the scheduled task with a valid {0}`n  Problem:    {0} must be a whole number of seconds from {1} to {2}; got '{3}'. It is not replaced by a default.`n  Location:   operations/devops/scheduled (the stage limits)`n  Next Steps: 1. Use a whole number from {1} to {2}." -f $Name, $Min, $Max, $Value)
    }
    return [int]$n
}
# t/1927 rule 3 (Security t/1927#2 (1)): the daily action cap is a WRAPPER ARGUMENT, validated here and again by the sweep (validateDailyCap, 1 to 100), never a code
# default raised silently. Empty means "not given": the sweep's own default applies. A value that is not a whole number from 1 to 100 stops the run before anything is read.
function Get-ValidDailyCap($Value) {
    if ($null -eq $Value -or "$Value" -eq '') { return $null }
    if ("$Value" -notmatch '^[0-9]{1,6}$' -or [int64]"$Value" -lt 1 -or [int64]"$Value" -gt 100) {
        throw ("  Goal:       run the PR doctor with a valid daily action cap`n  Problem:    -DailyCap must be a whole number from 1 to 100; got '{0}'. It is not replaced by a default.`n  Location:   operations/devops/scheduled/pr-doctor.ps1 (-DailyCap, t/1927; the sweep's validateDailyCap)`n  Next Steps: omit -DailyCap (the sweep default applies) or pass a whole number from 1 to 100; raising the ceiling needs Security." -f $Value)
    }
    return [int]"$Value"
}
$script:DailyCapValue = Get-ValidDailyCap $DailyCap
$script:GitStageTimeoutSeconds = Get-ValidSeconds 'git stage timeout' $script:GitStageTimeoutSeconds 5 300
$script:PreNodeBudgetSeconds = Get-ValidSeconds 'pre-node budget' $script:PreNodeBudgetSeconds 30 600
$script:TaskLimitSeconds = 1200      # the task's execution limit (PT20M)
$script:NodeHardLimitSeconds = 930   # 15 min 30 s: the sweep's 15 min budget plus 30 s
if ($NodeLimitArg) { $script:NodeHardLimitSeconds = $NodeLimitArg }
$script:NodeHardLimitSeconds = Get-ValidSeconds 'node hard limit' $script:NodeHardLimitSeconds 60 1100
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
# t/2932 (TL t/2871#38): a fetch only updates the doctor's OWN code, so a fetch that times out or fails transiently no longer cancels the sweep: the run uses the last checkout that a SUCCESSFUL fetch
# recorded, if it is intact and at most 6 h old. Every read of PR state stays live. Anything else (auth, certificate, not a repo) stops the run, as does an unusable record.
# t/2971 (TL t/2871#61): the same holds when the fetch worked but the CHECKOUT failed, timed out or was not started (t/2939), after the checkout's own lock sweep and retry: the recorded commit must be HEAD and
# git status must be empty, untracked files included, else no sweep. The budgets are unchanged, so a checkout that spent the pre-node budget normally ends here with a refusal.
# t/2871#38 also stops the fetch trace (t/2128) for the doctor: it runs this untraced runner. The copied fetch functions above are unchanged.
function Invoke-DoctorFetch {
    param([string]$Dir)
    # an INHERITED GIT_TRACE* (or GIT_CURL_VERBOSE) would be passed to the child: clear them for this call only, then put them back.
    $saved = @{}
    foreach ($v in @(Get-ChildItem Env: | Where-Object { $_.Name -like 'GIT_TRACE*' -or $_.Name -eq 'GIT_CURL_VERBOSE' })) { $saved[$v.Name] = $v.Value; [Environment]::SetEnvironmentVariable($v.Name, $null) }
    try { $script:LastFetch = Invoke-GitBounded -Dir $Dir -GitArgs @('-c', 'http.lowSpeedLimit=1000', '-c', 'http.lowSpeedTime=20', '-c', 'gc.auto=0', '-c', 'maintenance.auto=false', 'fetch', '-q', 'origin', 'main') -Stage 'git fetch' }
    finally { foreach ($n in $saved.Keys) { [Environment]::SetEnvironmentVariable($n, $saved[$n]) } }
    return $script:LastFetch
}
# Transient = the retried errors of Invoke-GitFetchRetry (pinned equal by a test) plus connection-level and server 5xx failures.
$script:RetriedFetchPattern = 'cannot lock ref|Could not resolve host|Temporary failure in name resolution|Unable to create ''[^'']+\.lock'': File exists|Operation too slow'
$script:TransientFetchPattern = $script:RetriedFetchPattern + '|Failed to connect|Connection (timed out|was reset|reset by peer|refused)|Recv failure|returned error: (5\d\d|429)|early EOF|unexpected disconnect|SSL_ERROR_SYSCALL|HTTP/2 stream \d+ was not closed cleanly|remote end hung up|failed to receive handshake|Empty reply from server'
# A failure that says one of these stops the run even when the same output also carries a transient message (a hang-up often follows an auth error).
$script:StopFetchPattern = 'Authentication failed|could not read (Username|Password)|returned error: 40[13]|SSL certificate|certificate problem|Repository not found|not a git repository'
# Returns @{ Ok; Why }: Ok = the fetch worked; otherwise Why is the transient reason. A failure that is not transient throws.
function Get-DoctorFetchOutcome {
    param([string]$Dir)
    $script:LastFetch = $null
    # a retry wait never runs past the pre-node budget in force (reduced while a last-good copy exists): the time held back for the fallback stays held back.
    $wait = { param($s) Start-Sleep -Seconds ([Math]::Max(0, [Math]::Min($s, [Math]::Floor($script:PreNodeBudgetSeconds - $script:PreNodeClock.Elapsed.TotalSeconds)))) }
    # t/2932#10: EVERY attempt is checked for a stopping message before the retry can discard it; a later temporary error cannot override it.
    $run = {
        param($d)
        $a = Invoke-DoctorFetch -Dir $d
        $said = (@($a.Out) -join ' ')
        if (($a.Code -ne 0 -or $a.TimedOut) -and $said -match $script:StopFetchPattern) {
            $script:LastFetch = $null   # so the timeout arm below cannot turn this into a fallback
            throw ('ERROR: git fetch failed and the failure is not transient (exit {0}): {1}; the run stops here so older code does not run as if it were current' -f $a.Code, ((@($a.Out) | Select-Object -Last 3) -join ' | '))
        }
        $a
    }
    try { $r = Invoke-GitFetchRetry -Dir $Dir -Runner $run -Sleep $wait }
    catch {
        if ($script:LastFetch -and $script:LastFetch.TimedOut) { return @{ Ok = $false; Why = $_.Exception.Message } }
        throw
    }
    @($r.Out) | ForEach-Object { Log "fetch: $_" }
    if ($r.Code -eq 0) { return @{ Ok = $true; Why = '' } }
    $text = (@($r.Out) -join ' ')
    if ($text -match $script:TransientFetchPattern) { return @{ Ok = $false; Why = ('git fetch failed (exit {0}): {1}' -f $r.Code, $text.Substring(0, [Math]::Min(200, $text.Length))) } }
    throw ('ERROR: git fetch failed and the failure is not transient (exit {0}): {1}; the run stops here so older code does not run as if it were current' -f $r.Code, ((@($r.Out) | Select-Object -Last 3) -join ' | '))
}
# The record is the provenance of the fallback: the commit and the time of the last successful fetch AND checkout (never a file date).
function Save-LastGood {
    param([string]$Dir, [string]$Path)
    $h = Invoke-GitBounded -Dir $Dir -GitArgs @('rev-parse', 'HEAD') -Stage 'record rev-parse'
    $head = [string](@($h.Out) | Select-Object -First 1)
    if ($h.Code -ne 0 -or $head -notmatch '^[0-9a-f]{40}$') { Log ('WARN: the last-good record was NOT updated (rev-parse HEAD exit {0}); a later fetch failure falls back only to the older record, while it is under 6 h old' -f $h.Code); return }
    try { @{ head = $head; at = (Get-Date).ToUniversalTime().ToString('o') } | ConvertTo-Json -Compress | Set-Content -LiteralPath $Path }
    catch { Log ('WARN: the last-good record was NOT written ({0}); a later fetch failure falls back only to an older record, while it is under 6 h old' -f $_.Exception.Message.Split([char]10)[0]) }
}
# t/2971#9: every lock file a writer of THIS checkout could hold, by the stale-lock sweep's own listing: its git directory, plus the common directory and refs (other worktrees' directories excepted).
# Any one of them refuses the copy, whatever its age or size: what is safe to remove is the sweep's decision, never this check's.
function Get-WorktreeLocks {
    param([string]$Dir)
    . (Join-Path $PSScriptRoot 'Clear-StaleGitLocks.ps1')
    $d = Get-StaleLockGitDirs $Dir
    if (-not $d) { throw 'the git directories of the worktree cannot be read' }
    @(Get-StaleLockCandidates -GitDir $d.GitDir -Common $d.Common -Strict | ForEach-Object { $_.FullName })
}
# Returns @{ Head; AgeMinutes } for a checkout that may run, else throws naming why it may not.
function Get-LastGoodCheckout {
    param([string]$Dir, [string]$Path, [datetime]$Now = [datetime]::UtcNow, [double]$MaxAgeHours = 6)
    $refuse = { param([string]$why) throw ('ERROR: the last good checkout is not used: ' + $why) }
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { & $refuse 'there is no record of a successful update' }
    try {
        $rec = Get-Content -Raw -LiteralPath $Path | ConvertFrom-Json
        $at = if ($rec.at -is [datetime]) { $rec.at.ToUniversalTime() } else { [datetime]::Parse([string]$rec.at, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::RoundtripKind).ToUniversalTime() }
        $head = [string]$rec.head
    } catch { & $refuse ('its record cannot be read (' + $_.Exception.Message.Split([char]10)[0] + ')') }
    if ($head -notmatch '^[0-9a-f]{40}$') { & $refuse 'its record holds no commit id' }
    $age = $Now.ToUniversalTime() - $at
    if ($age.TotalSeconds -lt 0) { & $refuse ('its record is dated in the future ({0:o})' -f $at) }
    if ($age.TotalHours -gt $MaxAgeHours) { & $refuse ('its last successful update was {0:N1} h ago ({1}), over {2} h' -f $age.TotalHours, $head.Substring(0, 9), $MaxAgeHours) }
    $gitDir = Get-WorktreeGitDir $Dir
    if (-not $gitDir -or -not (Test-Path -LiteralPath $gitDir -PathType Container)) { & $refuse 'it is not a linked worktree' }
    try { $locks = @(Get-WorktreeLocks $Dir) } catch { & $refuse ('its lock files cannot be checked (' + $_.Exception.Message.Split([char]10)[0] + ')') }
    if ($locks.Count) { & $refuse ('damaged: a lock file is present, so a writer may be active or a checkout half applied ({0})' -f (($locks | Select-Object -First 3) -join ' | ')) }
    $h = Invoke-GitBounded -Dir $Dir -GitArgs @('rev-parse', 'HEAD') -Stage 'fallback rev-parse'
    # t/2871: a check that ran out of time says nothing about the copy, so it is refused as unchecked, never as damaged.
    if ($h.TimedOut) { & $refuse ('it could not be checked: rev-parse HEAD did not finish in the time left (exit {0})' -f $h.Code) }
    if ($h.Code -ne 0) { & $refuse ('damaged: rev-parse HEAD failed (exit {0})' -f $h.Code) }
    if ([string](@($h.Out) | Select-Object -First 1) -cne $head) { & $refuse ('its HEAD is not the recorded commit {0}' -f $head.Substring(0, 9)) }
    $st = Invoke-GitBounded -Dir $Dir -GitArgs @('status', '--porcelain', '--untracked-files=normal') -Stage 'fallback status'
    if ($st.TimedOut) { & $refuse ('it could not be checked: git status did not finish in the time left (exit {0})' -f $st.Code) }
    if ($st.Code -ne 0) { & $refuse ('damaged: git status failed (exit {0})' -f $st.Code) }
    $dirty = @(@($st.Out) | Where-Object { $_ })
    if ($dirty.Count) { & $refuse ('damaged: {0} file(s) differ from {1} or are untracked ({2})' -f $dirty.Count, $head.Substring(0, 9), (($dirty | Select-Object -First 3) -join ' | ')) }
    @{ Head = $head; AgeMinutes = [int][Math]::Max(0, [Math]::Floor($age.TotalMinutes)) }
}
# The sweep must still get its whole hard limit inside the task's limit, with 60 s to spare.
function Assert-TimeForNode {
    param([double]$ElapsedSeconds)
    $room = $script:TaskLimitSeconds - $script:NodeHardLimitSeconds - 60
    if ($ElapsedSeconds -gt $room) { throw ('ERROR: the last good checkout is not used: {0:N0} s have passed and the sweep needs its {1} s limit inside the task''s {2} s (at most {3} s may pass first)' -f $ElapsedSeconds, $script:NodeHardLimitSeconds, $script:TaskLimitSeconds, $room) }
}
function Get-StaleStreak([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path)) { return 0 }
    try { return [int](Get-Content -Raw -LiteralPath $Path | ConvertFrom-Json).staleStreak } catch { Log 'WARN: the last-run record is unreadable; the old-code count restarts at 0'; return 0 }
}
# t/1831: the token stage says what happened. A mint that THROWS is already a WARN with a fallback (below); a mint that returns an EMPTY token without throwing would otherwise make node
# start without the App token and read as the user (summary 'reads=user') with nothing in this log saying why. The value is never logged.
function Get-AppTokenStage {
    param([string]$Token, [double]$Seconds)
    if ([string]::IsNullOrEmpty($Token)) { return ('WARN: the reviewer-App token is EMPTY after Invoke-AsAgentApp (no error was raised, {0:N1} s); node is started without it and reads as the user (reads=user), not as the App' -f $Seconds) }
    return ('stage app token: minted in {0:N1} s (the value is never logged)' -f $Seconds)
}
function Format-Body([string]$head, [string]$text) { $nl = [Environment]::NewLine; $fence = '`' * 3; return $head + $nl + $nl + $fence + 'text' + $nl + $text + $nl + $fence }
function Get-Hash([string]$t) { [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes($t))).Replace('-', '').Substring(0, 16).ToLowerInvariant() }
function Send-Ping([string]$body) {
    try {
        $a = @{ sender = $sender; to = $lead; body = $body } | ConvertTo-Json -Compress
        $rpc = @{ jsonrpc = '2.0'; id = 1; method = 'tools/call'; params = @{ name = 'app_run'; arguments = @{ app = 'chat'; command = 'send'; args = @($a) } } } | ConvertTo-Json -Depth 6 -Compress
        $resp = Invoke-RestMethod -Uri $ChatUri -Method Post -ContentType 'application/json' -Headers @{ Accept = 'application/json, text/event-stream' } -Body $rpc
        $out = $resp.result.structuredContent.result.stdout
        if ($out -and $out -match '"ping"') { Log "pinged the DevOps Lead: $out"; return $true }
        Log "WARN: ping not confirmed: $out"
    } catch { Log "WARN: ping failed: $($_.Exception.Message)" }
    return $false
}
function Send-Alert([string]$key, [string]$body) {
    $prior = $null
    if (Test-Path -LiteralPath $StatePath) { try { $prior = (Get-Content -Raw -LiteralPath $StatePath | ConvertFrom-Json).key } catch { Log 'WARN: alert state unreadable; treating this alert as new' } }
    if ($prior -eq $key) { Log "already pinged for this state ($key)"; return $true }
    if (Send-Ping $body) { @{ key = $key } | ConvertTo-Json -Compress | Set-Content -LiteralPath $StatePath; return $true }
    return $false   # not recorded: the next run retries
}
function Clear-Alert { if (Test-Path -LiteralPath $StatePath) { Remove-Item -LiteralPath $StatePath -Force } }
# t/2932: a run on old code is recorded as such, never as clean. The count grows with each such completion, restarts only on a completion with current code, and is kept by a run that failed.
function Write-LastRun([int]$code, [switch]$Failed) {
    $rec = [ordered]@{ at = (Get-Date).ToUniversalTime().ToString('o'); exit = $code }
    $prior = Get-StaleStreak $LastRunPath
    if ($Failed) { $rec.staleStreak = $prior }
    elseif ($script:OldCode) { $rec.staleStreak = $prior + 1; $rec.oldCode = @{ head = $script:OldCode.Head; ageMinutes = $script:OldCode.AgeMinutes } }
    else { $rec.staleStreak = 0 }
    $rec | ConvertTo-Json -Compress | Set-Content -LiteralPath $LastRunPath
}
$script:OldCode = $null
$LastGoodPath = Join-Path (Split-Path -Parent $LastRunPath) 'pr-doctor-last-good.json'
try {
    Log '--- start'
    # t/2386: a missing, corrupt or stale-locked tools clone is re-cloned ONCE here with a WARN naming why; a failed re-clone throws (the ERROR path below). The clone is MADE by the installer, not by a tick.
    if ($script:UsingToolsClone) {
        $tcGit = { param($d, $a) Invoke-GitBounded -Dir $d -GitArgs $a -Stage ('tools clone ' + $a[0]) }
        $null = Initialize-ToolsClone -Paths $script:ToolsPaths -Url { Get-ToolsCloneUrl -SharedRepo $script:SharedRepo -Git $tcGit -LogSink { param($m) Log $m } } -Git $tcGit -LogSink { param($m) Log $m } -Heal
    }
    # t/1396 guard: the worktree path must be its own git top level, checked before any other git call on it.
    if (Test-Path $wt) { Assert-WorktreeIsOwnTopLevel $wt }
    if (-not (Test-Path $wt)) {
        $first = Get-DoctorFetchOutcome $repo   # no checkout exists yet, so there is nothing to fall back to
        if (-not $first.Ok) { throw ('ERROR: the first fetch failed and there is no checkout to run: ' + $first.Why) }
        $wa = Invoke-GitBounded -Dir $repo -GitArgs @('worktree', 'add', '-q', '--detach', $wt, 'origin/main') -Stage 'worktree add'
        @($wa.Out) | ForEach-Object { Log "worktree: $_" }
        Assert-NotTimedOut $wa 'git worktree add'
    }
    # t/2932: while a record exists, part of the pre-node budget is held back from the fetch so the fallback checks still fit.
    # t/2871: 75 s, not 45: on 12-24 07:10 EST a loaded PC spent 25.6 s on the fallback rev-parse and left git status 3 s. At most 36% of the budget, so it is 75 s of the real 210 s and a test budget stays usable. This lowers the pre-node deadline while the fetch runs (135 s of 210); it is not the fetch timeout: each git stage is still capped at 120 s, less what earlier stages used.
    $budget = $script:PreNodeBudgetSeconds
    if (Test-Path -LiteralPath $LastGoodPath) { $script:PreNodeBudgetSeconds = [Math]::Max(1, $budget - [Math]::Min(75, [Math]::Floor($budget * 0.36))) }
    if ($script:PreNodeBudgetSeconds -ne $budget) { Log ('fetch budget: {0} s of the {1} s pre-node budget; the rest is held back for the fallback checks' -f $script:PreNodeBudgetSeconds, $budget) }
    try { $fetched = Get-DoctorFetchOutcome $wt } finally { $script:PreNodeBudgetSeconds = $budget }
    $updateFailure = ''
    if ($fetched.Ok) {
        try {
            Invoke-WorktreeCheckout $wt
            Log ('stage pre-node: done {0:N1} s after the wrapper started' -f $script:PreNodeClock.Elapsed.TotalSeconds)
        } catch { $updateFailure = 'the checkout failed: ' + $_.Exception.Message }
    } else { $updateFailure = $fetched.Why }
    if (-not $updateFailure) {
        Save-LastGood -Dir $wt -Path $LastGoodPath
    } else {
        Log ('WARN: ' + $updateFailure)
        try { $script:OldCode = Get-LastGoodCheckout -Dir $wt -Path $LastGoodPath }
        catch { throw ($_.Exception.Message + '; after: ' + $updateFailure) }
        Log ('WARN: running the sweep on OLD CODE: commit {0}, last updated {1} min ago (the fetch or checkout failed; PR state is still read live)' -f $script:OldCode.Head, $script:OldCode.AgeMinutes)
        Log ('stage pre-node: done {0:N1} s after the wrapper started' -f $script:PreNodeClock.Elapsed.TotalSeconds)
    }
    foreach ($d in 'C:\Program Files\nodejs', 'C:\Program Files\GitHub CLI', 'C:\Program Files\Git\cmd') {
        if ((Test-Path $d) -and (($env:PATH -split ';') -notcontains $d)) { $env:PATH = "$d;$env:PATH" }
    }
    $node = Join-Path $wt 'operations\devops\pr-doctor-sweep.mjs'
    $nodeArgs = @($node, "--ledger=$LedgerPath", "--log=$LogPath")
    if ($SendPings) { $nodeArgs += '--send-pings' }
    if ($ActClasses) { $nodeArgs += "--act-classes=$ActClasses" }
    if ($InitLedger) { $nodeArgs += '--init-ledger' }
    if ($ChaseStalled) { $nodeArgs += '--chase-stalled' }
    if ($null -ne $script:DailyCapValue) { $nodeArgs += "--max-actions-per-day=$($script:DailyCapValue)" }
    # t/1753: node runs under a HARD cap that kills its whole process tree. Its own run budget (15 min, #6487) is the normal end; this is the backstop for a stall that budget cannot see.
    $runNode = {
        param([string[]]$a)
        # t/2932: checked HERE, at the start of node on both the App-token and the plain path, so a slow token mint counts.
        if ($script:OldCode) { Assert-TimeForNode $script:PreNodeClock.Elapsed.TotalSeconds }
        $r = Invoke-BoundedProcess -File 'node' -ArgumentList $a -TimeoutSeconds $script:NodeHardLimitSeconds -Stage 'node'
        if ($r.TimedOut) { Log ('ERROR: node ran past its hard limit of {0} s and was killed with its child processes (the sweep budget is 15 min)' -f $script:NodeHardLimitSeconds); Log (Get-StallSnapshot) }
        $r
    }
    $res = $null
    $ran = @{ node = $false }   # set once node has started inside the App-token block: a failure after that must NOT run the sweep a second time
    if (-not $NoAppToken) {
        try {
            $mod = Join-Path $wt 'operations\devops\AgentAppToken.psm1'
            if (-not (Test-Path -LiteralPath $mod)) { throw "AgentAppToken.psm1 not found in the worktree" }
            Import-Module $mod -Force
            $tokenClock = [Diagnostics.Stopwatch]::StartNew()
            $res = Invoke-AsAgentApp -Role reviewer -ScriptBlock {
                Log (Get-AppTokenStage -Token $env:GH_TOKEN -Seconds $tokenClock.Elapsed.TotalSeconds)
                # GH_TOKEN is the App token inside this block. Copy it for node's reads and comments, then CLEAR it so the user's gh calls
                # (rerun) does not carry the App token. The value is never logged.
                $ran.node = $true
                $env:PR_DOCTOR_APP_TOKEN = $env:GH_TOKEN
                $env:GH_TOKEN = $null
                try { & $runNode (@($nodeArgs) + '--app-token-env=PR_DOCTOR_APP_TOKEN') } finally { $env:PR_DOCTOR_APP_TOKEN = $null }
            }
        } catch {
            Log "WARN: the reviewer-App token could not be used ($($_.Exception.Message.Split([char]10)[0])); running without it: reads and comments fall back to the user's gh."
            if ($ran.node) { throw }
        }
    }
    if (-not $res) { $res = & $runNode $nodeArgs }
    $res.Out | ForEach-Object { Log "sweep: $_" }
    $code = [int]$res.Code
    Log "node exit $code"
    Write-LastRun $code -Failed:($code -ne 0)
    if ($code -eq 0 -and $script:OldCode) {
        $streak = Get-StaleStreak $LastRunPath
        Log ('completed on OLD CODE ({0}, {1} min old), {2} in a row: not a clean run' -f $script:OldCode.Head.Substring(0, 9), $script:OldCode.AgeMinutes, $streak)
        if ($streak -ge 3) { $null = Send-Alert 'old-code-streak' (Format-Body 'PR doctor (automated, t/2932): three or more runs in a row completed on OLD CODE because the fetch or the checkout failed.' ('commit {0}, last updated {1} min ago; the run refuses once that is over 6 h. Last update failure: {2}' -f $script:OldCode.Head, $script:OldCode.AgeMinutes, $updateFailure)) }
        else { Clear-Alert }
        exit 0
    }
    if ($code -eq 0) { Clear-Alert; Log 'clean: no alert'; exit 0 }
    $key = "node-exit-${code}:" + (Get-Hash (($res.Out | Where-Object { $_ -match '^(WARN|valve|.*mode=)' } | Select-Object -Last 5) -join '|'))
    $null = Send-Alert $key (Format-Body "PR doctor sweep (automated, t/1499) exited $code. See the PR doctor log." (($res.Out | Select-Object -Last 15) -join [Environment]::NewLine))
    exit 1
} catch {
    $msg = $_.Exception.Message
    Log "ERROR: $msg"
    try { Write-LastRun 1 -Failed } catch { Log ('WARN: the last-run record could not be written: ' + $_.Exception.Message.Split([char]10)[0]) }
    $null = Send-Alert ('wrapper-error:' + (Get-Hash $msg)) (Format-Body 'PR doctor wrapper ERROR (automated, t/1499): the run did not complete, so no PR was checked.' $msg)
    exit 1
}
