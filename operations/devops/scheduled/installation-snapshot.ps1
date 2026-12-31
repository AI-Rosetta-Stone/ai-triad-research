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
# t/2076: the stage, fetch, checkout and heal helpers the six wrappers share (installed next to this script). WrapperName is this wrapper's own: it names its git trace files.
$script:WrapperName = [IO.Path]::GetFileNameWithoutExtension($PSCommandPath)
try { . (Join-Path $PSScriptRoot 'WrapperStages.ps1') } catch { Log ('ERROR: WrapperStages.ps1 could not be loaded, the run stops: ' + $_.Exception.Message.Split([char]10)[0].TrimEnd()); exit 1 }
$script:GitStageTimeoutSeconds = Get-ValidSeconds 'git stage timeout' $script:GitStageTimeoutSeconds 5 300
$script:PreNodeBudgetSeconds = Get-ValidSeconds 'pre-node budget' $script:PreNodeBudgetSeconds 30 600
$script:PreNodeClock = [Diagnostics.Stopwatch]::StartNew()
$script:StageTimes = [System.Collections.Generic.List[string]]::new()
. (Join-Path $PSScriptRoot 'ContainedProcess.ps1')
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
