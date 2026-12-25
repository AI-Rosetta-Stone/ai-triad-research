# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/3312 (ruling t/2954#4): the replacement for the dead reminder r/46. Weekly, it compares the deploy identity's live role assignments with
# deploy-identity-rbac-manifest.json (Get-DeployIdentityRbacDrift.ps1) and tells Azure, the owner of the deploy pipeline, what drifted.
# One message lists everything: at once when something new drifts, otherwise again after a week while it lasts. A check that cannot run is
# itself an alert, at most once a day, and never reads as "no drift". READ-ONLY on Azure: it uses the signed-in az and changes nothing.
# DRY RUN unless -Live: without it the message is printed and nothing is sent or saved. -RehearseTo sends the real result, marked as a
# rehearsal, to one collaborator and saves nothing. Nothing schedules or installs this script; wiring it needs the Tech Lead's go (t/2954#4).
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$RgScope,   # /subscriptions/<id>/resourceGroups/ai-triad
    [string]$Dir = '',
    [string]$ChatUri = 'http://127.0.0.1:7420/api/mcp',
    [string]$AzPath = 'az',
    [int]$ResendHours = 156,   # under a week, so a weekly run that starts a little early (or after a clock change) still repeats
    [switch]$Live,
    [string]$RehearseTo = ''
)
$ErrorActionPreference = 'Stop'
if ($Live -and $RehearseTo) { throw 'deploy-rbac-notify: Goal: report deploy-identity drift. Problem: -Live and -RehearseTo were both given. Location: deploy-rbac-notify.ps1. Next Steps: pass one of them.' }
if (-not $Dir) {
    if (-not $env:LOCALAPPDATA) { throw 'deploy-rbac-notify: Goal: report deploy-identity drift. Problem: LOCALAPPDATA is not set and no -Dir was given. Location: deploy-rbac-notify.ps1. Next Steps: pass -Dir.' }
    $Dir = Join-Path $env:LOCALAPPDATA 'aitriad'
}

$sender = 'd6bbb177-724b-466d-8382-67dd16bb3bb9'   # DevOps Worker
$azure = '1423f0fa-651e-4aab-b2bd-63f45591f67c'    # Azure (docs/ownership-exceptions.md: deploy-azure.yml)
. (Join-Path $PSScriptRoot 'scheduled/DataComplianceChat.ps1')
. (Join-Path $PSScriptRoot 'scheduled/AlertSummary.ps1')
$check = Join-Path $PSScriptRoot 'Get-DeployIdentityRbacDrift.ps1'
$header = 'Deploy identity permissions (automated, t/3312)'
$footer = 'Compare with operations/devops/deploy-identity-rbac-manifest.json: restore a missing grant, or record or remove an extra one. A grant change needs its usual approval. This repeats weekly while the drift stays.'

# Throws when the check could not run, so it is never read as clean.
function Get-DriftItem {
    $v = & $check -RgScope $RgScope -Az $AzPath
    if ($v.QueryError) { throw $v.QueryError }
    foreach ($d in $v.Violations) {
        @{ Owner = $azure; Key = "$($d.Kind)|$($d.Role)|$($d.Scope)"; Line = ('{0}: `{1}` at `{2}`' -f $d.Kind, $d.Role, ($d.Scope -replace '^/subscriptions/[^/]+', '')) }
    }
}

if (-not $Live) {
    $items = @(Get-DriftItem)
    if (-not $items.Count) {
        Write-Output 'deploy-rbac-notify (dry run): no drift.'
        if (-not $RehearseTo) { exit 0 }
        $body = "REHEARSAL: nothing is scheduled and nothing was saved. The check ran and found no drift, so a live run would send nothing."
    }
    else {
        $plan = @(Get-AlertSummaryPlan -Items $items -State @{} -Now ([datetime]::UtcNow) -ResendHours $ResendHours)[0]
        $body = Format-AlertSummary -Header $header -Plan $plan -Footer $footer
        if (-not $RehearseTo) { Write-Output "--- to $azure`n$body"; exit 0 }
        $body = "REHEARSAL: nothing is scheduled and nothing was saved. A live run would send this to Azure.`n`n$body"
    }
    $r = Send-DeliveredChat -To $RehearseTo -Body $body -PendingPing ''
    if ($r.Delivered) { Write-Output "rehearsal delivered to $RehearseTo ($($r.Ping))"; exit 0 }
    Write-Warning "WARN: deploy-rbac-notify: rehearsal not delivered: $($r.Detail)"
    exit 1
}

$null = New-Item -ItemType Directory -Force -Path $Dir
$logPath = Join-Path $Dir 'deploy-rbac-notify.log'
$statePath = Join-Path $Dir 'deploy-rbac-notify-state.json'
$stampPath = Join-Path $Dir 'deploy-rbac-notify-last-success.json'
function Get-UtcStamp { (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ') }
function Log([string]$m) { Add-Content -LiteralPath $logPath -Value ('{0} {1}' -f (Get-UtcStamp), $m) }
function Save-Json([string]$Path, $Value) {
    $tmp = '{0}.{1}.tmp' -f $Path, $PID
    [IO.File]::WriteAllText($tmp, ($Value | ConvertTo-Json -Depth 6 -Compress))
    [IO.File]::Move($tmp, $Path, $true)
}

Log 'run start'
$lock = $null
try { $lock = [IO.File]::Open((Join-Path $Dir 'deploy-rbac-notify.lock'), [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None) }
catch {
    if (Test-LockContention $_.Exception) { Log "WARN: another run holds the lock; this run does nothing ($($_.Exception.Message))"; exit 0 }
    Log "ERROR: deploy-rbac-notify.ps1: the lock in $Dir could not be opened, so nothing was checked: $($_.Exception.Message). Next steps: check the disk and the permissions on that folder, then run it again."
    Write-Warning "WARN: deploy-rbac-notify: the lock in $Dir could not be opened; nothing was checked."
    exit 1
}
try {
    $record = @{ owners = @{} }
    if (Test-Path -LiteralPath $statePath) {
        try {
            $read = Get-Content -Raw -LiteralPath $statePath | ConvertFrom-Json -AsHashtable -DateKind String
            if ($read['owners']) { $record = $read }
            else { Log 'WARN: the state file has no owners; any drift is sent again' }
        }
        catch { Log "WARN: state file unreadable ($($_.Exception.Message)); any drift is sent again" }
    }
    $write = { Save-Json $statePath $record }
    $now = [datetime]::UtcNow

    try { $items = @(Get-DriftItem 3>$null) }
    catch {
        $problem = $_.Exception.Message
        Log "ERROR: the check could not run: $problem"
        $last = if ($record['readError']) { try { ConvertTo-AlertUtc ([string]$record['readError']) } catch { Log 'WARN: unreadable read-error time; reporting again'; $null } }
        if (-not $last -or ($now - $last).TotalHours -ge 24) {
            $body = "${header}: the check could NOT run, so nothing is known about drift.`n`n- problem: $problem`n- location: deploy-rbac-notify.ps1`n- next steps: check ``az account show`` for the task's user and the log $logPath"
            $r = Send-DeliveredChat -To $azure -Body $body -PendingPing ([string]$record['readErrorPing'])
            if ($r.Delivered) { $record['readError'] = $now.ToString('o'); $record.Remove('readErrorPing') }
            else {
                if ($r.Ping) { $record['readErrorPing'] = $r.Ping }
                Log "ERROR: the failure was not delivered to ${azure}: $($r.Detail). Next steps: check the chat daemon at $ChatUri; the next run tries again."
            }
            & $write
        }
        exit 1
    }
    $record.Remove('readError')
    $record.Remove('readErrorPing')

    $owners = $record['owners']
    $plans = @(Get-AlertSummaryPlan -Items $items -State $owners -Now $now -ResendHours $ResendHours 3>&1 | ForEach-Object {
            if ($_ -is [System.Management.Automation.WarningRecord]) { Log "WARN: $($_.Message)" } else { $_ }
        })
    $result = Send-AlertSummary -Plans $plans -State $owners -Header $header -Footer $footer -Now $now -Save $write
    foreach ($e in $result.Errors) { Log "ERROR: $e. Next steps: check the chat daemon at $ChatUri; the next run tries again." }
    if ($result.Failed) { exit 1 }
    Save-Json $stampPath @{ at = (Get-UtcStamp); drifted = $items.Count; sent = $result.Sent }
    Log ('done: {0} drifted, {1} messages sent' -f $items.Count, $result.Sent)
    exit 0
} catch {
    Log "ERROR: deploy-rbac-notify.ps1 stopped: $($_.Exception.Message). Next steps: read the lines above, then run it without -Live."
    exit 1
} finally {
    if ($lock) { $lock.Dispose() }
}
