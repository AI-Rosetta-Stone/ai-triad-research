# t/2951 (design t/2952#2, decision t/2951#3): tells a collaborator about open `data-compliance` issues in ai-triad-data. It replaces the Orca reminder r/25, which stopped on 2026-11-21.
# Each open issue is sent once when first seen, then again every 24 h while it stays open. Titles naming summaries go to PowerShell, everything else to the Computational Linguist.
# What it guarantees:
#   - AT LEAST ONCE, not exactly once: an issue is recorded only after chat accepts the send, so a send whose answer is lost is sent again next run.
#   - The last-success stamp advances only after a complete, paginated scan AND every due send accepted. A scan that finds no open issue is a success; one that finds no
#     issue of ANY state is not (the label has dozens), so a wrong repo or label never reads as all clear.
#   - One run at a time (a file lock). State is written atomically after each accepted send.
# READ-ONLY on GitHub: it never labels, comments or closes. data-compliance-notify-watchdog.ps1 watches this script over a different recipient.
# Run by a Windows scheduled task (registered on the DevOps Lead's say; this script registers nothing). Installed by Install-ScheduledTaskScripts.ps1.
[CmdletBinding()]
param(
    [string]$Repo = 'AI-Rosetta-Stone/ai-triad-data',
    [string]$Dir = '',
    [string]$ChatUri = 'http://127.0.0.1:7420/api/mcp',
    [string]$GhPath = 'gh',
    [int]$ResendHours = 24
)
$ErrorActionPreference = 'Stop'
if (-not $Dir) {
    if (-not $env:LOCALAPPDATA) { throw 'data-compliance-notify: LOCALAPPDATA is not set and no -Dir was given' }
    $Dir = Join-Path $env:LOCALAPPDATA 'aitriad'
}
$null = New-Item -ItemType Directory -Force -Path $Dir
$logPath = Join-Path $Dir 'data-compliance-notify.log'
$statePath = Join-Path $Dir 'data-compliance-notify-state.json'
$stampPath = Join-Path $Dir 'data-compliance-notify-last-success.json'
$lastRunPath = Join-Path $Dir 'data-compliance-notify-last-run.json'
$lockPath = Join-Path $Dir 'data-compliance-notify.lock'

$sender = 'd6bbb177-724b-466d-8382-67dd16bb3bb9'      # DevOps Worker
$linguist = '498c2ebf-98d4-4c1e-b4dd-25416cc415d5'    # Computational Linguist: triage owner
$powershell = '73fad27e-2c27-4559-be5e-8f2757bd4c58'  # PowerShell: summary files

function Get-UtcStamp { (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ') }
function Log([string]$m) { Add-Content -LiteralPath $logPath -Value ('{0} {1}' -f (Get-UtcStamp), $m) }
# Write to a sibling file and rename over: a reader, or a run killed half way, never sees a partial file.
function Save-Json([string]$Path, $Value) {
    $tmp = '{0}.{1}.tmp' -f $Path, $PID
    [IO.File]::WriteAllText($tmp, ($Value | ConvertTo-Json -Depth 5 -Compress))
    [IO.File]::Move($tmp, $Path, $true)
}

function Get-ComplianceIssue {
    $path = 'repos/{0}/issues?labels=data-compliance&state=all&per_page=100' -f $Repo
    $out = & $GhPath api --paginate --slurp $path
    if ($LASTEXITCODE -ne 0) { throw "gh api failed (exit $LASTEXITCODE) reading $Repo issues" }
    $text = (@($out) -join "`n").Trim()
    if (-not $text.StartsWith('[')) { throw "gh api answered something that is not a JSON array for $Repo" }
    $pages = ConvertFrom-Json -InputObject $text -NoEnumerate
    $all = foreach ($page in $pages) {
        if ($page -isnot [array]) { throw 'gh api --slurp: a page is not an array (truncated or an error object)' }
        foreach ($i in $page) {
            if ($i.PSObject.Properties['pull_request']) { continue }
            if (-not $i.number -or $i.state -notin 'open', 'closed') { throw 'gh api: an item has no number or state' }
            $i
        }
    }
    if (@($all).Count -eq 0) { throw "no data-compliance issue of any state in $Repo; the label has dozens, so the query is pointed at the wrong place" }
    @($all)
}

function Send-Chat([string]$To, [string]$Body) {
    $a = @{ sender = $sender; to = $To; body = $Body } | ConvertTo-Json -Compress
    $rpc = @{ jsonrpc = '2.0'; id = 1; method = 'tools/call'; params = @{ name = 'app_run'; arguments = @{ app = 'chat'; command = 'send'; args = @($a) } } } | ConvertTo-Json -Depth 6 -Compress
    $resp = Invoke-RestMethod -Uri $ChatUri -Method Post -ContentType 'application/json' -Headers @{ Accept = 'application/json, text/event-stream' } -Body $rpc -TimeoutSec 60
    [string]$resp.result.structuredContent.result.stdout
}

# t/2385: start-of-run marker.
Log 'run start (t/2385)'
$lock = $null
try { $lock = [IO.File]::Open($lockPath, [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None) }
catch [IO.IOException] { Log 'WARN: another run holds the lock; this run does nothing'; exit 0 }
try {
    $issues = Get-ComplianceIssue
    $open = @($issues | Where-Object { $_.state -eq 'open' } | Sort-Object number)

    $state = @{}
    if (Test-Path -LiteralPath $statePath) {
        try { (Get-Content -Raw -LiteralPath $statePath | ConvertFrom-Json -AsHashtable -DateKind String).GetEnumerator() | ForEach-Object { $state[$_.Key] = $_.Value } }
        catch { Log "WARN: state file unreadable ($($_.Exception.Message)); every open issue is sent again"; $state = @{} }
    }
    # A closed issue is forgotten, so reopening it sends it at once.
    $openKeys = @($open | ForEach-Object { [string]$_.number })
    foreach ($k in @($state.Keys)) { if ($k -notin $openKeys) { $state.Remove($k); Log "#$k is no longer open; forgotten" } }
    Save-Json $statePath $state

    $now = (Get-Date).ToUniversalTime()
    $failed = 0; $sent = 0
    foreach ($i in $open) {
        $key = [string]$i.number
        $last = $null
        if ($state.ContainsKey($key)) {
            try { $last = [datetime]::Parse([string]$state[$key], [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::RoundtripKind).ToUniversalTime() }
            catch { Log "WARN: #$key has an unreadable send time; sending again" }
        }
        if ($last -and ($now - $last).TotalHours -lt $ResendHours) { continue }
        $title = ([string]$i.title -replace '\s+', ' ').Trim()
        if ($title.Length -gt 150) { $title = $title.Substring(0, 150) }
        $to = if ($title -match '(?i)summar') { $powershell } else { $linguist }
        $again = if ($last) { 'still open' } else { 'new' }
        $body = "Data compliance ($again, automated, t/2951): $Repo#$key is open: $title`nhttps://github.com/$Repo/issues/$key`n`nPlease triage it (check the current state on origin/main; a summarizer or harvest writer defect goes to PowerShell) and add ``owner-acked`` when you have. This repeats daily while it stays open."
        try {
            $answer = Send-Chat -To $to -Body $body
            if ($answer -notmatch '"ping"') { throw "chat did not accept it: $answer" }
        } catch { $failed++; Log "ERROR: #$key was not sent to ${to}: $($_.Exception.Message)"; continue }
        $state[$key] = $now.ToString('o')
        Save-Json $statePath $state
        $sent++
        Log "#$key sent to $to ($again)"
    }
    if ($failed) { throw "$failed of the due sends were not accepted" }
    Save-Json $stampPath @{ at = (Get-UtcStamp); open = $open.Count; sent = $sent }
    Save-Json $lastRunPath @{ exit = 0; at = (Get-UtcStamp) }
    Log ('done: {0} open, {1} sent' -f $open.Count, $sent)
    exit 0
} catch {
    Log "ERROR: $($_.Exception.Message)"
    try { Save-Json $lastRunPath @{ exit = 1; at = (Get-UtcStamp); error = [string]$_.Exception.Message } } catch { Log "WARN: could not write the last-run record: $($_.Exception.Message)" }
    exit 1
} finally {
    if ($lock) { $lock.Dispose() }
}
