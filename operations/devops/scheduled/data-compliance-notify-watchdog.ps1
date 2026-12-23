# t/2951: watches data-compliance-notify.ps1 as a SEPARATE task, and tells the DevOps Lead, never over the route it watches (the Linguist / PowerShell sends).
# It alerts when the last-success stamp is missing, unreadable or older than -StaleMinutes, or the last run exited non-zero (a failed scan or a failed send).
# Once per new state, then again every 24 h while the state lasts. A ping chat does not accept is not recorded, so the next run retries.
# It shares this machine and the chat daemon with what it watches: with either down, nothing here can speak. The off-machine leg is the data repo's
# data-compliance-watchdog.yml (a GitHub mention; that it is read is not established).
[CmdletBinding()]
param(
    [string]$Dir = '',
    [string]$ChatUri = 'http://127.0.0.1:7420/api/mcp',
    [int]$StaleMinutes = 180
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
            if ($null -eq $run.exit) { throw 'no exit field' }
            if ([int]$run.exit -ne 0) { $reasons.Add('last-run-failed'); $lastError = [string]$run.error }
        } catch { $reasons.Add('last-run-unreadable') }
    } else { $reasons.Add('no-last-run-record') }

    if ($reasons.Count -eq 0) {
        if (Test-Path -LiteralPath $statePath) { Remove-Item -LiteralPath $statePath -Force }
        Log 'healthy: no alert'
        exit 0
    }
    $key = $reasons -join ','
    if (Test-Path -LiteralPath $statePath) {
        try {
            $prior = Get-Content -Raw -LiteralPath $statePath | ConvertFrom-Json -DateKind String
            if ($prior.key -eq $key -and ($now - (ConvertTo-Utc $prior.at)).TotalHours -lt 24) { Log "already pinged for this state ($key)"; exit 0 }
        } catch { Log 'WARN: watchdog state unreadable; treating this alert as new' }
    }
    $body = "Data-compliance notifier WATCHDOG (automated, t/2951): open data-compliance issues may not be reaching anyone: $key.`n`n- last complete success: $stamp`n- last error: $(if ($lastError) { $lastError } else { 'none recorded' })`n- log: data-compliance-notify.log in %LOCALAPPDATA%\aitriad"
    $a = @{ sender = $sender; to = $lead; body = $body } | ConvertTo-Json -Compress
    $rpc = @{ jsonrpc = '2.0'; id = 1; method = 'tools/call'; params = @{ name = 'app_run'; arguments = @{ app = 'chat'; command = 'send'; args = @($a) } } } | ConvertTo-Json -Depth 6 -Compress
    $resp = Invoke-RestMethod -Uri $ChatUri -Method Post -ContentType 'application/json' -Headers @{ Accept = 'application/json, text/event-stream' } -Body $rpc -TimeoutSec 60
    $answer = [string]$resp.result.structuredContent.result.stdout
    if ($answer -notmatch '"ping"') { Log "WARN: ping not confirmed; not recorded, the next run retries: $answer"; exit 1 }
    [IO.File]::WriteAllText($statePath, (@{ key = $key; at = $now.ToString('o') } | ConvertTo-Json -Compress))
    Log "pinged the DevOps Lead: $key"
    exit 0
} catch {
    Log "ERROR: $($_.Exception.Message)"
    exit 1
}
