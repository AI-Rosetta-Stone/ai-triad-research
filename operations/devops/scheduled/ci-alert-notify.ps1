# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/3313 (ruling t/2954#4): the replacement for the dead reminder r/23. It tells each owner, in one message, which build alerts are open:
# the `alert-escalated` issues without `owner-acked`, and a main-ci-monitor heartbeat that has gone stale (the same verdict
# Get-CiAlertEscalations.ps1 used, t/3912). When and how often: AlertSummary.ps1.
# A source that cannot be read is itself an alert, sent to the DevOps Lead at most once a day, and never reads as "nothing open".
# READ-ONLY on GitHub: it never labels, comments or closes, so it never sets `owner-acked`.
# DRY RUN unless -Live: without it the summaries are printed and nothing is sent or saved. -RehearseTo sends today's real summaries, marked as a
# rehearsal, to one collaborator and saves nothing. Nothing schedules this script yet; wiring it needs the Tech Lead's go (t/2954#4).
[CmdletBinding()]
param(
    [string]$Repo = 'AI-Rosetta-Stone/ai-triad-research',
    [string]$Dir = '',
    [string]$ChatUri = 'http://127.0.0.1:7420/api/mcp',
    [string]$GhPath = 'gh',
    [int]$ResendHours = 24,
    [double]$HeartbeatStaleHours = 12,
    [switch]$Live,
    [string]$RehearseTo = ''
)
$ErrorActionPreference = 'Stop'
if ($Live -and $RehearseTo) { throw 'ci-alert-notify: Goal: send CI alert summaries. Problem: -Live and -RehearseTo were both given. Location: ci-alert-notify.ps1. Next Steps: pass one of them.' }
if (-not $Dir) {
    if (-not $env:LOCALAPPDATA) { throw 'ci-alert-notify: LOCALAPPDATA is not set and no -Dir was given' }
    $Dir = Join-Path $env:LOCALAPPDATA 'aitriad'
}

$sender = 'd6bbb177-724b-466d-8382-67dd16bb3bb9'   # DevOps Worker
$routeOwner = '2122a993-a582-4233-bd3b-b0ad4eae5384'   # DevOps & Release (t/102): unassigned alerts, the heartbeat, an unreadable source
$azure = '1423f0fa-651e-4aab-b2bd-63f45591f67c'    # Azure: deploy-azure.yml (docs/ownership-exceptions.md)
$azureLabels = @('prod-ac2-sev1', 'prod-ac2-alert', 'prod-soak-alert')
$powershell = '73fad27e-2c27-4559-be5e-8f2757bd4c58'    # PowerShell: the nightly new-topic rehearsal (t/3836)
$powershellLabels = @('topic-rehearsal-red', 'topic-rehearsal-test')
. (Join-Path $PSScriptRoot 'DataComplianceChat.ps1')
. (Join-Path $PSScriptRoot 'AlertSummary.ps1')
# Installed, the helper sits beside this script (Install-ScheduledTaskScripts.ps1); in the repo it is one folder up.
$verdictHelper = Join-Path $PSScriptRoot 'CiAlertEscalationVerdict.ps1'
if (-not (Test-Path -LiteralPath $verdictHelper)) {
    Write-Warning "WARN: ci-alert-notify: CiAlertEscalationVerdict.ps1 is not beside this script (repo layout); using the copy one folder up."
    $verdictHelper = Join-Path $PSScriptRoot '..' 'CiAlertEscalationVerdict.ps1'
}
. $verdictHelper

$header = 'CI alerts (automated, t/3313)'
$footer = "Add ``owner-acked`` to an issue once you have handled it, or close it. This repeats daily while anything stays open."

# Every item of every page of one list endpoint. Anything that is not whole pages of JSON arrays throws.
function Get-GhList([string]$Path) {
    $out = & $GhPath api --paginate --slurp $Path
    if ($LASTEXITCODE -ne 0) { throw "gh api failed (exit $LASTEXITCODE) reading $Path" }
    $text = (@($out) -join "`n").Trim()
    if (-not $text.StartsWith('[')) { throw "gh api answered something that is not a JSON array for $Path" }
    foreach ($page in (ConvertFrom-Json -InputObject $text -NoEnumerate -DateKind String)) {
        if ($page -isnot [array]) { throw "gh api --slurp: a page of $Path is not an array (truncated or an error object)" }
        $page
    }
}

# Who is told. Nothing goes to the human (t/3324#4): an alert assigned to them, as main-ci-monitor assigns its own, goes to the route owner.
function Get-CiAlertOwner($Issue) {
    if ('jpsnover' -in $Issue.assignees) { return $routeOwner }
    if ($Issue.assignees.Count) { Write-Warning "ci-alert-notify: #$($Issue.number) is assigned to $($Issue.assignees -join ', '), who has no chat mapping; routed as unassigned" }
    if (@($Issue.labels | Where-Object { $_ -in $azureLabels }).Count) { return $azure }
    if (@($Issue.labels | Where-Object { $_ -in $powershellLabels }).Count) { return $powershell }
    $routeOwner
}

# An issue title is written by whoever files the issue, and chat renders Markdown (t/3324#4). It is sent inside a code span, which renders
# no link, mention or formatting. A backtick would end the span; `/` and `@` are swapped for look-alikes so no URL, ref or mention can be
# picked out of it by anything that reads the plain text; control and bidirectional characters are dropped.
function ConvertTo-PlainTitle([string]$Title) {
    $t = ($Title -replace '\s+', ' ') -replace '\p{C}', ''
    $t = $t.Replace('`', "'").Replace('/', [string][char]0x2215).Replace('@', [string][char]0xFF20).Trim()
    if ($t.Length -gt 120) { $t = $t.Substring(0, 120) }
    if (-not $t) { $t = '(no title)' }
    '`' + $t + '`'
}

function Get-CiAlertItem {
    # A renamed repository, or one where the monitor never filed its heartbeat, must not read as "no alerts" (t/4156).
    $repoJson = (@(& $GhPath api "repos/$Repo") -join "`n")
    if ($LASTEXITCODE -ne 0) { throw "gh api failed (exit $LASTEXITCODE) reading repos/$Repo" }
    $fullName = [string]($repoJson | ConvertFrom-Json).full_name
    if ($fullName -ne $Repo) { throw "repos/$Repo answers as '$fullName' (renamed or transferred)" }
    $beats = @(Get-GhList ('repos/{0}/issues?labels=main-ci-monitor-heartbeat&state=all&per_page=100' -f $Repo))
    if (-not $beats.Count) { throw "no issue was ever labelled main-ci-monitor-heartbeat in $Repo, so the alert query cannot be trusted" }

    $escalated = @(Get-GhList ('repos/{0}/issues?labels=alert-escalated&state=open&per_page=100' -f $Repo) |
        Where-Object { -not $_.PSObject.Properties['pull_request'] } |
        ForEach-Object {
            if (-not $_.number -or $_.state -ne 'open') { throw 'gh api: an item has no number or is not open' }
            [pscustomobject]@{ number = $_.number; title = $_.title; labels = @($_.labels | ForEach-Object { $_.name }); assignees = @($_.assignees | ForEach-Object { $_.login }); author = [string]$_.user.login }
        })
    $beat = @($beats | Where-Object { $_.state -eq 'open' } | Select-Object -First 1)
    $verdict = Get-CiAlertEscalationVerdict -EscalatedIssues $escalated -HeartbeatBody $(if ($beat) { [string]$beat[0].body }) `
        -Now ([datetime]::UtcNow) -HeartbeatStaleHours $HeartbeatStaleHours

    foreach ($issue in @($verdict.UnackedEscalations | Sort-Object number)) {
        $title = ConvertTo-PlainTitle ([string]$issue.title)
        foreach ($owner in Get-CiAlertOwner $issue) {
            @{ Owner = $owner; Key = [string]$issue.number; Line = "#$($issue.number) $title - https://github.com/$Repo/issues/$($issue.number)" }
        }
    }
    if ($verdict.HeartbeatStale) {
        @{ Owner = $routeOwner; Key = 'heartbeat'; Line = "main-ci-monitor may be dead: $($verdict.HeartbeatReason)." }
    }
}

# No state is kept and nothing is sent: every open item shows as new.
function Get-TodaysPlan([object[]]$Items) { @(Get-AlertSummaryPlan -Items $Items -State @{} -Now ([datetime]::UtcNow) -ResendHours $ResendHours) }

if (-not $Live) {
    $plans = @(Get-TodaysPlan @(Get-CiAlertItem))
    if (-not $plans.Count) { Write-Output 'ci-alert-notify (dry run): nothing open.' }
    $failed = 0
    foreach ($plan in $plans) {
        $body = Format-AlertSummary -Header $header -Plan $plan -Footer $footer
        if (-not $RehearseTo) { Write-Output "--- to $($plan.Owner)`n$body"; continue }
        $r = Send-DeliveredChat -To $RehearseTo -Body "REHEARSAL: nothing is scheduled and nothing was saved. A live run would send this to $($plan.Owner).`n`n$body" -PendingPing ''
        if ($r.Delivered) { Write-Output "rehearsal of the summary for $($plan.Owner) delivered to $RehearseTo ($($r.Ping))" }
        else { $failed++; Write-Warning "ci-alert-notify: rehearsal for $($plan.Owner) not delivered: $($r.Detail)" }
    }
    exit $(if ($failed) { 1 } else { 0 })
}

$null = New-Item -ItemType Directory -Force -Path $Dir
$logPath = Join-Path $Dir 'ci-alert-notify.log'
$statePath = Join-Path $Dir 'ci-alert-notify-state.json'
$stampPath = Join-Path $Dir 'ci-alert-notify-last-success.json'
function Get-UtcStamp { (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ') }
function Log([string]$m) { Add-Content -LiteralPath $logPath -Value ('{0} {1}' -f (Get-UtcStamp), $m) }
# A warning from the readers or the planner goes to the log file too: a scheduled run has no console anyone reads.
function Invoke-Logged([scriptblock]$Call) {
    foreach ($o in & $Call 3>&1) { if ($o -is [System.Management.Automation.WarningRecord]) { Log "WARN: $($o.Message)" } else { $o } }
}
# Write to a sibling file and rename over: a reader, or a run killed half way, never sees a partial file.
function Save-Json([string]$Path, $Value) {
    $tmp = '{0}.{1}.tmp' -f $Path, $PID
    [IO.File]::WriteAllText($tmp, ($Value | ConvertTo-Json -Depth 6 -Compress))
    [IO.File]::Move($tmp, $Path, $true)
}

Log 'run start (t/2385)'
$lock = $null
try { $lock = [IO.File]::Open((Join-Path $Dir 'ci-alert-notify.lock'), [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None) }
catch {
    if (Test-LockContention $_.Exception) { Log "WARN: another run holds the lock; this run does nothing ($($_.Exception.Message))"; exit 0 }
    Log "ERROR: ci-alert-notify.ps1: the lock in $Dir could not be opened, so nothing was checked: $($_.Exception.Message). Next steps: check the disk and the permissions on that folder, then run it again."
    Write-Warning "WARN: ci-alert-notify: the lock in $Dir could not be opened; nothing was checked."
    exit 1
}
try {
    # One file: 'owners' is what each owner was last sent; 'readError' is when an unreadable source was last reported.
    $record = @{ owners = @{} }
    if (Test-Path -LiteralPath $statePath) {
        try {
            $read = Get-Content -Raw -LiteralPath $statePath | ConvertFrom-Json -AsHashtable -DateKind String
            if ($read['owners']) { $record = $read }
            else { Log 'WARN: the state file has no owners; every open alert is sent again' }
        }
        catch { Log "WARN: state file unreadable ($($_.Exception.Message)); every open alert is sent again" }
    }
    # Send-AlertSummary has parameters named State and Save, which a script block run inside it would see instead of same-named variables here.
    $write = { Save-Json $statePath $record }
    $now = [datetime]::UtcNow

    try { $items = @(Invoke-Logged { Get-CiAlertItem }) }
    catch {
        $problem = $_.Exception.Message
        Log "ERROR: the alerts could not be read: $problem"
        $last = if ($record['readError']) { try { ConvertTo-AlertUtc ([string]$record['readError']) } catch { Log 'WARN: unreadable read-error time; reporting again'; $null } }
        if (-not $last -or ($now - $last).TotalHours -ge $ResendHours) {
            $body = "${header}: the alerts could NOT be read, so nothing is known about them.`n`n- problem: $problem`n- location: ci-alert-notify.ps1, repository $Repo`n- next steps: check ``gh auth status`` for the task's user and the log $logPath"
            $r = Send-DeliveredChat -To $routeOwner -Body $body -PendingPing ([string]$record['readErrorPing'])
            if ($r.Delivered) { $record['readError'] = $now.ToString('o'); $record.Remove('readErrorPing') }
            else {
                if ($r.Ping) { $record['readErrorPing'] = $r.Ping }
                Log "ERROR: the read failure was not delivered to ${routeOwner}: $($r.Detail)"
            }
            & $write
        }
        exit 1
    }
    $record.Remove('readError')
    $record.Remove('readErrorPing')

    $owners = $record['owners']
    $plans = @(Invoke-Logged { Get-AlertSummaryPlan -Items $items -State $owners -Now $now -ResendHours $ResendHours })
    $result = Send-AlertSummary -Plans $plans -State $owners -Header $header -Footer $footer -Now $now -Save $write
    foreach ($e in $result.Errors) { Log "ERROR: $e" }
    if ($result.Failed) { exit 1 }
    Save-Json $stampPath @{ at = (Get-UtcStamp); open = $items.Count; sent = $result.Sent }
    Log ('done: {0} open, {1} summaries sent' -f $items.Count, $result.Sent)
    exit 0
} catch {
    Log "ERROR: ci-alert-notify.ps1 stopped while summarising or sending CI alerts: $($_.Exception.Message). Next steps: read the lines above, then run it without -Live to see the plan."
    exit 1
} finally {
    if ($lock) { $lock.Dispose() }
}
