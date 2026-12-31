# t/564 (PI-approved via TL p/9#546): the 12:00Z / 18:00Z team PR-budget report.
# Run by the Windows scheduled tasks "AITriad PR budget report 1200Z" and "... 1800Z".
# Read-only on GitHub; sends Interweave chat pings only (to the Tech Lead and affected PR owners).
# Runs from a detached worktree fast-forwarded to origin/main, never the shared checkout.
# Remove: schtasks /Delete /TN "AITriad PR budget report 1200Z" /F
#         schtasks /Delete /TN "AITriad PR budget report 1800Z" /F
#         then delete this file and the worktree: git -C <repo> worktree remove --force .worktrees/budget-report
$ErrorActionPreference = 'Stop'
# t/2385 step 1: start-of-run marker - a run that dies before its first real log line still leaves a trace.
# Null-safe (t/1593, CI test-powershell #6330): $env:LOCALAPPDATA is null on a Linux CI runner that dot-sources this script; skip the marker then, never throw.
if ($env:LOCALAPPDATA) {
    try {
        $t2385Dir = Join-Path $env:LOCALAPPDATA 'aitriad'
        if (-not (Test-Path $t2385Dir)) { New-Item -ItemType Directory -Path $t2385Dir -Force | Out-Null }
        Add-Content -Path (Join-Path $t2385Dir 'pr-budget-report.log') -Value ("{0} run start (t/2385)" -f (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ'))
    } catch { Write-Warning "t/2385: could not write the start-of-run marker for pr-budget-report.ps1: $_" }
}
$repo = 'C:\Users\jsnov\repos\ai-triad-research'
$wt = Join-Path $repo '.worktrees\budget-report'
# t/2386: the task fetches into, and adds its worktree from, the lean tools clone (ToolsClone.ps1), not the shared checkout ($repo above stays the shared one: the clone's URL is read from it).
. (Join-Path $PSScriptRoot 'ToolsClone.ps1')
$script:SharedRepo = $repo
$script:ToolsPaths = Get-ToolsClonePaths -LocalAppData $env:LOCALAPPDATA -Name 'budget-report'; $repo = $script:ToolsPaths.Clone; $wt = $script:ToolsPaths.Worktree
$log = Join-Path $env:LOCALAPPDATA 'aitriad\pr-budget-report.log'
$sender = 'cad2074a-520d-414b-a665-d505a9d24de5'   # DevOps Lead
$tl = 'ad4e628f-977f-474e-ae78-f0600f1b1066'       # Tech Lead
# t/2872: the checkout stage logs git's output line by line ('checkout: <line>', 'checkout -f: <line>'). The checkout exception keeps only the last 3 lines and git's lock message puts the lock path on its FIRST line, so every lock-shaped line ('Unable to create ...lock: File exists') is kept here, wherever it falls in the output and however many lines precede it (never a fixed prefix of the output); at most 20 such lines, and a WARN is logged once if more arrive. The outer catch uses them only for the checkout failure itself.
$script:CheckoutLines = [System.Collections.Generic.List[string]]::new()
$script:CheckoutRetried = $false
function Log([string]$m) {
    Add-Content -Path $script:log -Value ("{0} {1}" -f (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ'), $m)
    # t/2971#15: the retry's lines replace the first attempt's, with the whole cap to themselves
    if ($m -like 'checkout retry: *' -and -not $script:CheckoutRetried) { $script:CheckoutRetried = $true; $script:CheckoutLines.Clear() }
    if ($m -match "^checkout(?: retry| -f)?: .*Unable to create '[^']+\.lock': File exists") {
        if ($script:CheckoutLines.Count -lt 20) { $script:CheckoutLines.Add($m) }
        elseif (-not $script:CheckoutLinesWarned) { $script:CheckoutLinesWarned = $true; Add-Content -Path $script:log -Value ("{0} WARN: more than 20 lock-shaped checkout lines; the rest are not kept for the lock diagnostic" -f (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')) }
    }
}
# t/1753 (Lead p/233#894): the stages before the work are BOUNDED. A git call that stalls (12-09: runs that never reported, 5 to 10 min lost before node started, ended by the task's
# 20 min limit without a trace) is killed WITH its child processes after min(GitStageTimeoutSeconds, what is left of PreNodeBudgetSeconds), and the run STOPS with an ERROR and the failure ping;
# a timed-out fetch is NOT retried (retries stay for the quick 'cannot lock ref' and DNS failures). Every bounded call logs one 'stage' line with its elapsed seconds. The budgets are
# checked against the task's 1200 s limit by tests/ScheduledWrapperStages.Tests.ps1 (pre-node 180 s + node hard cap 930 s + margin 60 s = 1170 s). Validated: a whole number in a range, else a throw, never a default.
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
# t/2971#15: what the diagnostic below is built from. After a checkout retry only the retry's lines describe the failure: the first attempt's lock may be gone.
function Get-CheckoutLockText {
    param([string]$Message)
    $first = if ($script:CheckoutRetried) { 'checkout retry: *' } else { 'checkout: *' }
    if ($Message -like 'git checkout --detach origin/main failed*') { $Message += ' ' + (@($script:CheckoutLines | Where-Object { $_ -like $first }) -join ' ') }
    elseif ($Message -like 'git checkout -f --detach origin/main failed*') { $Message += ' ' + (@($script:CheckoutLines | Where-Object { $_ -like 'checkout -f: *' }) -join ' ') }
    $Message
}
# t/2872 (Lead decision t/2872#7: budget wrapper only, fail closed; since t/2971#15 the shared stale-lock sweep may run before one checkout retry, this diagnostic still changes nothing): 12-18 to 12-22 this task failed on eight runs in a row with "Unable to create '<worktree git dir>/index.lock': File exists"
# and the log said only that. This returns the evidence a person needs, and it NEVER removes, moves or edits anything: a timestamp inside a killed git's lifetime does not prove who owns a lock, so no automatic repair.
# Returns $null when the text is not an index.lock "File exists" failure; else the diagnostic as an array of lines (Goal / Problem / Location / Next steps).
function Get-IndexLockDiagnostic {
    param([string]$Text, [string]$Dir, [scriptblock]$GitProcesses = { Get-GitCommandLines }, [switch]$Swept)
    if ($Text -notmatch "Unable to create '([^']+\.lock)': File exists") { return $null }
    $reported = $Matches[1]
    # Fail closed (t/2872#17): only THIS worktree's own <git dir>/index.lock, proved from its .git file, gets the lock-specific diagnosis. Any other .lock path, or a git dir that cannot be read, gets a refusal with no repair advice.
    $expected = $null
    try { $gd = Get-WorktreeGitDir $Dir; if ($gd) { $expected = [IO.Path]::GetFullPath([IO.Path]::Combine($gd, 'index.lock')) } } catch { $expected = $null }
    $cmp = if ($IsWindows -or $env:OS -eq 'Windows_NT') { [StringComparison]::OrdinalIgnoreCase } else { [StringComparison]::Ordinal }
    $own = $false
    try { $own = [bool]($expected -and [string]::Equals([IO.Path]::GetFullPath($reported), $expected, $cmp)) } catch { $own = $false }
    if (-not $own) {
        return @(
            'ERROR: git reported a lock that this task cannot prove is its own worktree''s index.lock.',
            '  Goal:       check out origin/main in the budget-report worktree so the report runs current code.',
            ('  Problem:    git refused with "{0}: File exists"; the lock this worktree can own is {1}. No repair is advised and {2}.' -f $reported, $(if ($expected) { $expected } else { 'unknown (the worktree git dir could not be read)' }), $(if ($Swept) { 'this diagnostic changed nothing (the checkout was retried once after the stale-lock sweep step; its lines are above)' } else { 'nothing was removed or moved' })),
            ('  Location:   {0} (worktree {1}).' -f $reported, $Dir),
            '  Next steps: do not delete or move that file on the strength of this log. Report it on t/2872 with this line so DevOps can establish who owns it.'
        )
    }
    $lock = $expected
    $facts = try {
        $i = Get-Item -LiteralPath $lock -Force -ErrorAction Stop
        'it exists, {0} byte(s), last written {1:yyyy-MM-ddTHH:mm:ssZ}' -f $i.Length, $i.LastWriteTimeUtc
    } catch { 'it could not be read now (' + $_.Exception.Message.Split([char]10)[0] + '); it may have been removed since the failure' }
    $cmds = try { & $GitProcesses } catch { $null }
    $live = if ($null -eq $cmds) { 'the running git processes could not be listed, so a live git cannot be ruled out' } else {
        $me = ([string]$Dir).Replace('\', '/').ToLowerInvariant()
        $n = @(@($cmds) | Where-Object { ([string]$_).Replace('\', '/').ToLowerInvariant().Contains($me) }).Count
        '{0} git process(es) name this worktree on their command line (this proves nothing either way: a git that does not name it cannot be seen this way)' -f $n
    }
    return @(
        'ERROR: the task''s own worktree is blocked by a git lock this task did not clear.',
        '  Goal:       check out origin/main in the budget-report worktree so the report runs current code.',
        ('  Problem:    git refused with "{0}: File exists"; {1}; {2}. {3}: a lock''s age and a killed git''s time window do not prove who owns it.' -f $lock, $facts, $live, $(if ($Swept) { 'The checkout was retried once after the stale-lock sweep step (the lines above say what it removed or left, or why it did not run)' } else { 'Nothing was removed or moved' })),
        ('  Location:   {0} (worktree {1}).' -f $lock, $Dir),
        '  Next steps: do not delete or move the file on the strength of this log; ownership is not proved. DevOps checks that no AITriad PR budget report task is Running and no git holds this worktree, snapshots the worktree, and only then repairs it (the t/2872 procedure). If the lock comes back after a repair, the cause is not known: one hypothesis is a git killed mid-checkout, but that is unproved; investigate on t/2871 and t/2872 before repairing again.'
    )
}
try {
    Log '--- start'
    # t/2386: a missing, corrupt or stale-locked tools clone is re-cloned ONCE here with a WARN naming why; a failed re-clone throws (the ERROR path below). The clone is MADE by the installer, not by a tick.
    $tcGit = { param($d, $a) Invoke-GitBounded -Dir $d -GitArgs $a -Stage ('tools clone ' + $a[0]) }
    $null = Initialize-ToolsClone -Paths $script:ToolsPaths -Url { Get-ToolsCloneUrl -SharedRepo $script:SharedRepo -Git $tcGit -LogSink { param($m) Log $m } } -Git $tcGit -LogSink { param($m) Log $m } -Heal
    # t/1396: a .git entry alone proves nothing (an empty .git folder makes git walk UP to the repo above); git must say THIS dir is its own top level.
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
    Log ("at origin/main {0}" -f (& git -C $wt rev-parse --short HEAD))
    Push-Location $wt
    try {
        $out = & node operations/devops/pr-budget-report.mjs --send --sender $sender --tl $tl 2>&1
        $code = $LASTEXITCODE
    } finally { Pop-Location }
    $out | ForEach-Object { Log "report: $_" }
    Log "exit $code"
    exit $code
} catch {
    Log "ERROR: $($_.Exception.Message)"
    # t/2872: kept OUT of Invoke-WorktreeCheckout, which all six wrappers share (WrapperStages.ps1); the diagnostic only logs.
    # t/2872#21: the kept checkout lines are used ONLY when this exception is the checkout failure itself (first checkout: 'checkout: ' lines; the forced one: 'checkout -f: ' lines); any other exception, such as a failure after a checkout that succeeded, is diagnosed from its own text alone.
    try {
        $lockText = Get-CheckoutLockText ([string]$_.Exception.Message)
        $lockDiag = Get-IndexLockDiagnostic -Text $lockText -Dir $wt -Swept:$script:CheckoutRetried; if ($lockDiag) { foreach ($l in $lockDiag) { Log $l } }
    } catch { Log ('WARN: the lock diagnostic could not be built: ' + $_.Exception.Message.Split([char]10)[0]) }
    exit 1
}
