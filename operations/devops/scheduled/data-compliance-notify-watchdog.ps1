# t/2951: watches data-compliance-notify.ps1 as a SEPARATE task, and tells the DevOps Lead, never over the route it watches (the Linguist / PowerShell sends).
# It alerts when the last-success stamp is missing, unreadable or older than -StaleMinutes; the last run exited non-zero (a failed scan or delivery) or never
# finished (started over -RunLimitMinutes ago); or the notifier's scheduled task is missing, disabled, ended with an error or cannot be checked (no Task
# Scheduler cmdlets). Only an explicit -TaskName '' (tests) skips the task check.
# Once per new state, then again every 24 h while the state lasts. A message not DELIVERED is kept and redelivered by the next run.
# t/3479: the same run also watches the hourly CI alert job (ci-alert-notify.ps1): its last complete success and its scheduled task. -CiAlertTaskName '' skips it.
# t/3537: and the hourly shared-folder check (shared-checkout-drift.ps1): a last success older than -DriftStaleMinutes (about three runs in a row
# failed or did not happen), or its task missing or disabled. One failed run is not reported. -DriftTaskName '' skips it.
# It shares this machine and the chat daemon with what it watches: with either down, nothing here can speak. The off-machine leg is the data repo's
# data-compliance-watchdog.yml (a GitHub mention; that it is read is not established).
[CmdletBinding()]
param(
    [string]$Dir = '',
    [string]$ChatUri = 'http://127.0.0.1:7420/api/mcp',
    [int]$StaleMinutes = 150,
    [int]$RunLimitMinutes = 15,
    [string]$TaskName = 'AITriad data-compliance notify',
    [string]$CiAlertTaskName = 'AITriad CI alert notify',
    [string]$DriftTaskName = 'AITriad shared-checkout drift hourly',
    [int]$DriftStaleMinutes = 180,
    # $null from here means "no Task Scheduler here", which is reported: an unchecked task is not a healthy one.
    [scriptblock]$GetTaskInfo = {
        param($name)
        if (-not (Get-Command Get-ScheduledTask -ErrorAction Ignore)) { return $null }
        $t = Get-ScheduledTask -TaskName $name -ErrorAction Ignore
        if (-not $t) { return @{ State = 'Missing' } }
        @{ State = [string]$t.State; Result = ($t | Get-ScheduledTaskInfo).LastTaskResult }
    }
)
$ErrorActionPreference = 'Stop'
if (-not $Dir) {
    if (-not $env:LOCALAPPDATA) { throw 'data-compliance-notify-watchdog: LOCALAPPDATA is not set and no -Dir was given' }
    $Dir = Join-Path $env:LOCALAPPDATA 'aitriad'
}
$null = New-Item -ItemType Directory -Force -Path $Dir
$logPath = Join-Path $Dir 'data-compliance-notify-watchdog.log'
$statePath = Join-Path $Dir 'data-compliance-notify-watchdog-state.json'
$stampPath = Join-Path $Dir 'data-compliance-notify-last-success.json'
$lastRunPath = Join-Path $Dir 'data-compliance-notify-last-run.json'
$sender = 'd6bbb177-724b-466d-8382-67dd16bb3bb9'   # DevOps Worker
$lead = 'cad2074a-520d-414b-a665-d505a9d24de5'     # DevOps Lead
. (Join-Path $PSScriptRoot 'DataComplianceChat.ps1')

function Log([string]$m) { Add-Content -LiteralPath $logPath -Value ('{0} {1}' -f (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ'), $m) }
function ConvertTo-Utc([string]$s) { [datetime]::Parse($s, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::RoundtripKind).ToUniversalTime() }

# t/2385: start-of-run marker.
Log 'run start (t/2385)'
try {
    $now = (Get-Date).ToUniversalTime()
    $reasons = [System.Collections.Generic.List[string]]::new()
    $stamp = 'never'
    if (Test-Path -LiteralPath $stampPath) {
        try {
            $stamp = [string](Get-Content -Raw -LiteralPath $stampPath | ConvertFrom-Json -DateKind String).at
            if (($now - (ConvertTo-Utc $stamp)).TotalMinutes -gt $StaleMinutes) { $reasons.Add('stale') }
        } catch { $reasons.Add('stamp-unreadable') }
    } else { $reasons.Add('no-success-ever') }
    $lastError = ''
    if (Test-Path -LiteralPath $lastRunPath) {
        try {
            $run = Get-Content -Raw -LiteralPath $lastRunPath | ConvertFrom-Json
            if (-not $run.PSObject.Properties['exit']) { throw 'no exit field' }
            if ($null -eq $run.exit) {
                $started = if ($run.startedAt -is [datetime]) { $run.startedAt.ToUniversalTime() } else { ConvertTo-Utc ([string]$run.startedAt) }
                if (($now - $started).TotalMinutes -gt $RunLimitMinutes) { $reasons.Add('run-did-not-finish') }
            }
            elseif ([int]$run.exit -ne 0) { $reasons.Add('last-run-failed'); $lastError = [string]$run.error }
        } catch { $reasons.Add('last-run-unreadable') }
    } else { $reasons.Add('no-last-run-record') }
    if ($TaskName) {
        try {
            $task = & $GetTaskInfo $TaskName
            if ($null -eq $task) { $reasons.Add('scheduler-unavailable'); Log 'WARN: no Task Scheduler here; the notifier task could not be checked' }
            elseif ($task.State -eq 'Missing') { $reasons.Add('task-missing') }
            elseif ($task.State -eq 'Disabled') { $reasons.Add('task-disabled') }
            # 267009 running, 267011 not yet run.
            elseif ($task.Result -notin 0, 267009, 267011) { $reasons.Add("task-result-$($task.Result)") }
        } catch { $reasons.Add('task-unreadable'); Log "WARN: could not read the notifier task: $($_.Exception.Message)" }
    }

    $ciReasons = [System.Collections.Generic.List[string]]::new()
    $ciStamp = 'never'
    if ($CiAlertTaskName) {
        $ciStampPath = Join-Path $Dir 'ci-alert-notify-last-success.json'
        if (Test-Path -LiteralPath $ciStampPath) {
            try {
                $ciStamp = [string](Get-Content -Raw -LiteralPath $ciStampPath | ConvertFrom-Json -DateKind String).at
                if (($now - (ConvertTo-Utc $ciStamp)).TotalMinutes -gt $StaleMinutes) { $ciReasons.Add('ci-alert-stale') }
            } catch { $ciReasons.Add('ci-alert-stamp-unreadable'); Log "WARN: could not read the CI alert job's success stamp: $($_.Exception.Message)" }
        } else { $ciReasons.Add('ci-alert-no-success-ever') }
        try {
            $ciTask = & $GetTaskInfo $CiAlertTaskName
            if ($null -eq $ciTask) { $ciReasons.Add('ci-alert-scheduler-unavailable'); Log 'WARN: no Task Scheduler here; the CI alert task could not be checked' }
            elseif ($ciTask.State -eq 'Missing') { $ciReasons.Add('ci-alert-task-missing') }
            elseif ($ciTask.State -eq 'Disabled') { $ciReasons.Add('ci-alert-task-disabled') }
            elseif ($ciTask.Result -notin 0, 267009, 267011) { $ciReasons.Add("ci-alert-task-result-$($ciTask.Result)") }
        } catch { $ciReasons.Add('ci-alert-task-unreadable'); Log "WARN: could not read the CI alert task: $($_.Exception.Message)" }
    }

    $driftReasons = [System.Collections.Generic.List[string]]::new()
    $driftStamp = 'never'
    if ($DriftTaskName) {
        $driftStampPath = Join-Path $Dir 'shared-checkout-drift-last-success.json'
        if (Test-Path -LiteralPath $driftStampPath) {
            try {
                $driftStamp = [string](Get-Content -Raw -LiteralPath $driftStampPath | ConvertFrom-Json -DateKind String).at
                if (($now - (ConvertTo-Utc $driftStamp)).TotalMinutes -gt $DriftStaleMinutes) { $driftReasons.Add('drift-stale') }
            } catch { $driftReasons.Add('drift-stamp-unreadable'); Log "WARN: could not read the shared-folder check's success stamp: $($_.Exception.Message)" }
        } else { $driftReasons.Add('drift-no-success-ever') }
        try {
            $driftTask = & $GetTaskInfo $DriftTaskName
            if ($null -eq $driftTask) { $driftReasons.Add('drift-scheduler-unavailable'); Log 'WARN: no Task Scheduler here; the shared-folder task could not be checked' }
            elseif ($driftTask.State -eq 'Missing') { $driftReasons.Add('drift-task-missing') }
            elseif ($driftTask.State -eq 'Disabled') { $driftReasons.Add('drift-task-disabled') }
        } catch { $driftReasons.Add('drift-task-unreadable'); Log "WARN: could not read the shared-folder task: $($_.Exception.Message)" }
    }

    if ($reasons.Count -eq 0 -and $ciReasons.Count -eq 0 -and $driftReasons.Count -eq 0) {
        if (Test-Path -LiteralPath $statePath) { Remove-Item -LiteralPath $statePath -Force }
        Log 'healthy: no alert'
        exit 0
    }
    $key = @($reasons) + @($ciReasons) + @($driftReasons) -join ','
    $prior = $null
    if (Test-Path -LiteralPath $statePath) {
        try { $prior = Get-Content -Raw -LiteralPath $statePath | ConvertFrom-Json -AsHashtable -DateKind String }
        catch { Log 'WARN: watchdog state unreadable; treating this alert as new' }
    }
    if ($prior -and $prior['key'] -eq $key -and $prior['at'] -and ($now - (ConvertTo-Utc $prior['at'])).TotalHours -lt 24) { Log "already pinged for this state ($key)"; exit 0 }
    $parts = @()
    if ($reasons.Count) { $parts += "Data-compliance notifier WATCHDOG (automated, t/2951): open data-compliance issues may not be reaching anyone: $($reasons -join ',').`n`n- last complete success: $stamp`n- last error: $(if ($lastError) { $lastError } else { 'none recorded' })`n- log: data-compliance-notify.log in %LOCALAPPDATA%\aitriad" }
    if ($ciReasons.Count) { $parts += "CI alert job WATCHDOG (automated, t/3479): owners may not be told about open build alerts: $($ciReasons -join ',').`n`n- last complete success: $ciStamp`n- log: ci-alert-notify.log in %LOCALAPPDATA%\aitriad" }
    if ($driftReasons.Count) { $parts += "Shared-folder check WATCHDOG (automated, t/3537): the shared folders may not be checked or synced: $($driftReasons -join ',').`n`n- last complete success: $driftStamp`n- log: shared-checkout-drift.log in %LOCALAPPDATA%\aitriad" }
    $body = $parts -join "`n`n"
    $pending = if ($prior -and $prior['key'] -eq $key) { [string]$prior['pending'] } else { '' }
    $r = Send-DeliveredChat -To $lead -Body $body -PendingPing $pending
    if (-not $r.Delivered) {
        Log "WARN: not delivered, the next run retries: $($r.Detail)"
        if ($r.Ping) { [IO.File]::WriteAllText($statePath, (@{ key = $key; pending = $r.Ping } | ConvertTo-Json -Compress)) }
        exit 1
    }
    [IO.File]::WriteAllText($statePath, (@{ key = $key; at = $now.ToString('o') } | ConvertTo-Json -Compress))
    Log "pinged the DevOps Lead: $key ($($r.Ping))"
    exit 0
} catch {
    Log "ERROR: $($_.Exception.Message)"
    exit 1
}
