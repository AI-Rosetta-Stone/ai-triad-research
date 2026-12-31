# t/557 (TL p/9#556, same pattern as the PI-approved t/564 report): hourly shared-checkout drift check.
# Run by the Windows scheduled task "AITriad shared-checkout drift hourly".
# Reads the shared checkout (git fetch, rev-list, status), then runs operations/devops/shared-folder-alerts.ps1 (t/3531), which tells the DevOps Lead
# over the local Interweave daemon and, while the checkout is only behind, tries the safe fast-forward (t/604). Never resets or stashes.
# Remove: schtasks /Delete /TN "AITriad shared-checkout drift hourly" /F ; then delete this file.
# t/1383: versioned here. The Windows task runs a copy in %LOCALAPPDATA%\aitriad (Install-ScheduledTaskScripts.ps1 puts it there). The parameters
# exist so the Pester test can point the script at a temp repo; the defaults are what the task uses.
param(
    [string]$Repo = 'C:\Users\jsnov\repos\ai-triad-research',
    [string]$WorktreeName = 'drift-check',   # t/2320: its OWN worktree. It shared 'budget-report' with pr-budget-report.ps1, and the two collided on that worktree's index.lock (2-4 missed drift checks a day).
    [string]$LogPath = (Join-Path $env:LOCALAPPDATA 'aitriad\shared-checkout-drift.log')
)
$ErrorActionPreference = 'Stop'
# t/2385 step 1: start-of-run marker - a run that dies before its first real log line still leaves a trace.
# Null-safe (t/1593, CI test-powershell #6330): $env:LOCALAPPDATA is null on a Linux CI runner that dot-sources this script; skip the marker then, never throw.
if ($env:LOCALAPPDATA) {
    try {
        $t2385Dir = Join-Path $env:LOCALAPPDATA 'aitriad'
        if (-not (Test-Path $t2385Dir)) { New-Item -ItemType Directory -Path $t2385Dir -Force | Out-Null }
        Add-Content -Path (Join-Path $t2385Dir 'shared-checkout-drift.log') -Value ("{0} run start (t/2385)" -f (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ'))
    } catch { Write-Warning "t/2385: could not write the start-of-run marker for shared-checkout-drift.ps1: $_" }
}
$repo = $Repo
$wt = Join-Path $repo (Join-Path '.worktrees' $WorktreeName)
$log = $LogPath
$lead = 'cad2074a-520d-414b-a665-d505a9d24de5'   # DevOps Lead: the recipient
$sender = 'd6bbb177-724b-466d-8382-67dd16bb3bb9' # DevOps Worker (t/557's owner): chat refuses a send to yourself
# $script:log, not $log: the lock sweep calls this from inside a scope whose own $Log is its logging script block (t/2971).
function Log([string]$m) { Add-Content -Path $script:log -Value ("{0} {1}" -f (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ'), $m) }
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
try {
    # t/557 (TL p/9#691): the 00:00Z run on 2026-11-26 was killed at the task's 15-minute limit (result
    # 267014) with nothing in this log to explain it: it had started its work 5 minutes late under load.
    # Log every start with how far past the hour it is, and WARN when that is over 2 minutes.
    $now = (Get-Date).ToUniversalTime()
    $late = [int]($now - $now.Date.AddHours($now.Hour)).TotalSeconds
    Log ("start: {0} s past the hour{1}" -f $late, $(if ($late -gt 120) { ' (WARN: late start; the task limit is 30 min from the scheduled time)' } else { '' }))
    # t/557 (2026-12-06): a plain dir without .git made `git -C $wt checkout` resolve to the SHARED checkout and detach it hourly. Require the worktree's own .git file.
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
    $script = Join-Path $wt 'operations\devops\check-shared-checkout-drift.mjs'
    $json = (& node $script --repo $repo 2>$null | Out-String).Trim()
    $code = $LASTEXITCODE
    # t/3531: a check that printed nothing, or not JSON, still goes to the alert script below, which says so; the run then exits 1.
    $r = $null
    if ($json) { try { $r = $json | ConvertFrom-Json } catch { Log "ERROR: the drift check's output is not JSON (exit $code)" } }
    else { Log "ERROR: no output from the drift check (exit $code)" }
    if ($r) { Log ("verdict={0} new={1} behind={2} ahead={3} reasons={4}" -f $r.verdict, $r.isNewState, $r.behind, $r.ahead, (@($r.reasons) -join ',')) }
    # t/3531: the alert (at once when new, then daily) and, while the checkout is only behind, the safe fast-forward (t/604) are in shared-folder-alerts.ps1,
    # run from this task's own worktree at origin/main, so a change to them needs no install.
    $driftFile = Join-Path (Split-Path $log) 'shared-checkout-drift-last.json'
    Set-Content -LiteralPath $driftFile -Value $json
    $alerts = Join-Path $wt 'operations\devops\shared-folder-alerts.ps1'
    $a = Invoke-BoundedProcess -File 'pwsh' -ArgumentList @('-NoProfile', '-NonInteractive', '-File', $alerts, '-Repo', $repo, '-DriftJson', $driftFile, '-Live') -TimeoutSeconds 900 -Stage 'folder alerts'
    @($a.Out) | ForEach-Object { Log "alerts: $_" }
    if ($a.TimedOut -or $a.Code -ne 0) { Log "ERROR: shared-folder-alerts.ps1 failed (exit $($a.Code)); the lines above say why, and the next run tries again"; exit 1 }
    if (-not $r) { exit 1 }
    # t/3537: the watchdog (data-compliance-notify-watchdog.ps1) alerts when this stops being renewed. Only a run that checked everything writes it.
    [IO.File]::WriteAllText((Join-Path (Split-Path $log) 'shared-checkout-drift-last-success.json'), (@{ at = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ') } | ConvertTo-Json -Compress))
    exit 0
} catch {
    Log "ERROR: $($_.Exception.Message)"
    exit 1
}
