# t/1499 (PR doctor 3/3, design t/1495#2 B.6): the PR doctor's watchdog. A SEPARATE, tiny task so that a dead or failing doctor is seen by something that is
# not itself. Every 2 hours it pings the DevOps Lead, once per NEW state, when
#   - the last line of pr-doctor.log is older than 2 hours (the schedule is dead, or the run cannot write), or
#   - there is no pr-doctor.log, or no last-run record (it never ran), or
#   - the wrapper's last-run record says the last run exited non-zero.
# It never touches git, GitHub or the doctor's ledger; it only reads two files and sends one chat message. A repeat of the same state is silent; a healthy
# check clears the state, so the same fault can alert again later.
# Register (NOT done by this change; only on the Lead's say, as the user, only when logged on):
#   schtasks /Create /TN "AITriad PR doctor watchdog" /SC DAILY /ST 00:40 /RI 120 /DU 24:00 /TR "pwsh.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File \"C:\Users\jsnov\AppData\Local\aitriad\pr-doctor-watchdog.ps1\"" /F
#   then set ExecutionTimeLimit PT10M, StartWhenAvailable, MultipleInstances IgnoreNew (Set-ScheduledTask).
# Remove:  schtasks /Delete /TN "AITriad PR doctor watchdog" /F   then delete this file and its state file.
param(
    [string]$LogPath = (Join-Path $env:LOCALAPPDATA 'aitriad\pr-doctor.log'),
    [string]$LastRunPath = (Join-Path $env:LOCALAPPDATA 'aitriad\pr-doctor-last-run.json'),
    [string]$StatePath = (Join-Path $env:LOCALAPPDATA 'aitriad\pr-doctor-watchdog-state.json'),
    [string]$WatchdogLogPath = (Join-Path $env:LOCALAPPDATA 'aitriad\pr-doctor-watchdog.log'),
    [string]$ChatUri = 'http://127.0.0.1:7420/api/mcp',
    [int]$StaleMinutes = 120
)
$ErrorActionPreference = 'Stop'
# t/2385 step 1: start-of-run marker - a run that dies before its first real log line still leaves a trace.
# Null-safe (t/1593, CI test-powershell #6330): $env:LOCALAPPDATA is null on a Linux CI runner that dot-sources this script; skip the marker then, never throw.
if ($env:LOCALAPPDATA) {
    try {
        $t2385Dir = Join-Path $env:LOCALAPPDATA 'aitriad'
        if (-not (Test-Path $t2385Dir)) { New-Item -ItemType Directory -Path $t2385Dir -Force | Out-Null }
        Add-Content -Path (Join-Path $t2385Dir 'pr-doctor-watchdog.log') -Value ("{0} run start (t/2385)" -f (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ'))
    } catch { Write-Warning "t/2385: could not write the start-of-run marker for pr-doctor-watchdog.ps1: $_" }
}
$sender = 'd6bbb177-724b-466d-8382-67dd16bb3bb9'   # DevOps Worker: the sender
$lead = 'cad2074a-520d-414b-a665-d505a9d24de5'     # DevOps Lead: the recipient
function Log([string]$m) { Add-Content -Path $WatchdogLogPath -Value ("{0} {1}" -f (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ'), $m) }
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
try {
    $now = (Get-Date).ToUniversalTime()
    $reasons = New-Object System.Collections.Generic.List[string]
    # The newest timestamp on the doctor log's last non-empty line (its summary lines start with an ISO time); the file's own write time if none parses.
    $lastLogAt = $null
    if (Test-Path -LiteralPath $LogPath) {
        $line = @(Get-Content -LiteralPath $LogPath -Tail 20 | Where-Object { $_.Trim() }) | Select-Object -Last 1
        if ($line -and $line -match '^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)') { $lastLogAt = [DateTime]::Parse($Matches[1], [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::AdjustToUniversal) }
        else { $lastLogAt = (Get-Item -LiteralPath $LogPath).LastWriteTimeUtc }
    } else { $reasons.Add('no-log') }
    if ($lastLogAt) {
        $ageMin = ($now - $lastLogAt).TotalMinutes
        Log ("last doctor log line is {0:N0} min old (alert over {1})" -f $ageMin, $StaleMinutes)
        if ($ageMin -gt $StaleMinutes) { $reasons.Add('log-stale') }
    }
    $lastExit = $null
    if (Test-Path -LiteralPath $LastRunPath) {
        try { $lastExit = [int](Get-Content -Raw -LiteralPath $LastRunPath | ConvertFrom-Json).exit } catch { $reasons.Add('last-run-unreadable') }
        if ($null -ne $lastExit -and $lastExit -ne 0) { $reasons.Add("last-run-exit-$lastExit") }
        # t/2932: three or more runs in a row completed on old code (the fetch kept failing) is not healthy, though each exited 0.
        $streak = 0; try { $streak = [int](Get-Content -Raw -LiteralPath $LastRunPath | ConvertFrom-Json).staleStreak } catch { $streak = 0 }   # an unreadable record is already reported above
        if ($streak -ge 3) { $reasons.Add('old-code-streak') }
    } else { $reasons.Add('no-last-run-record') }

    if ($reasons.Count -eq 0) { if (Test-Path -LiteralPath $StatePath) { Remove-Item -LiteralPath $StatePath -Force }; Log 'healthy: no alert'; exit 0 }
    $key = ($reasons -join ',')
    $prior = $null
    if (Test-Path -LiteralPath $StatePath) { try { $prior = (Get-Content -Raw -LiteralPath $StatePath | ConvertFrom-Json).key } catch { Log 'WARN: watchdog state unreadable; treating this alert as new' } }
    if ($prior -eq $key) { Log "already pinged for this state ($key)"; exit 0 }
    $nl = [Environment]::NewLine
    $body = "PR doctor WATCHDOG (automated, t/1499): the PR doctor looks unhealthy: $key." + $nl + $nl + "- last doctor log line: $(if ($lastLogAt) { $lastLogAt.ToString('yyyy-MM-ddTHH:mm:ssZ') } else { 'none' })" + $nl + "- last run exit: $(if ($null -ne $lastExit) { $lastExit } else { 'unknown' })" + $nl + "A stale log means the 30-minute task is not firing or cannot write."
    if (Send-Ping $body) { @{ key = $key } | ConvertTo-Json -Compress | Set-Content -LiteralPath $StatePath; exit 0 }
    exit 1   # not recorded: the next check retries
} catch {
    Log "ERROR: $($_.Exception.Message)"
    exit 1
}
