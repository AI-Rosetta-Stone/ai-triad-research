# t/2951 (design t/2952#2, decision t/2951#3): tells a collaborator about open `data-compliance` issues in ai-triad-data. It replaces the Orca reminder r/25, which stopped on 2026-11-21.
# Each open issue is sent once when first seen, again when it is reopened, then every 24 h while it stays open. The summary-file alert goes to PowerShell; every other
# known class, and any title not yet known (with a WARN), goes to the Computational Linguist, who triages and forwards.
# What it guarantees:
#   - AT LEAST ONCE, not exactly once: an issue is recorded only after chat reports the message DELIVERED (DataComplianceChat.ps1).
#   - The last-success stamp advances only after a complete, paginated scan AND every due message delivered. A scan that finds nothing is a success; the label itself
#     must exist, so a wrong repo or a renamed label never reads as all clear.
#   - The last-run record says 'running' from the start, so a run killed half way is visible to the watchdog.
#   - One run at a time (a file lock). State is written atomically after each accepted send.
# READ-ONLY on GitHub: it never labels, comments or closes. data-compliance-notify-watchdog.ps1 watches this script over a different recipient.
# Run by a Windows scheduled task (registered on the DevOps Lead's say; this script registers nothing). Installed by Install-ScheduledTaskScripts.ps1.
[CmdletBinding()]
param(
    [string]$Repo = 'AI-Rosetta-Stone/ai-triad-data',
    [string]$Dir = '',
    [string]$ChatUri = 'http://127.0.0.1:7420/api/mcp',
    [string]$GhPath = 'gh',
    [int]$ResendHours = 24,
    [int]$LookupRetrySeconds = 20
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
. (Join-Path $PSScriptRoot 'DataComplianceChat.ps1')

function Get-UtcStamp { (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ') }
function Log([string]$m) { Add-Content -LiteralPath $logPath -Value ('{0} {1}' -f (Get-UtcStamp), $m) }
# Write to a sibling file and rename over: a reader, or a run killed half way, never sees a partial file.
function Save-Json([string]$Path, $Value) {
    $tmp = '{0}.{1}.tmp' -f $Path, $PID
    [IO.File]::WriteAllText($tmp, ($Value | ConvertTo-Json -Depth 5 -Compress))
    [IO.File]::Move($tmp, $Path, $true)
}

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

# t/3040: the first call of a run. A lookup that FAILED (no network yet after standby) is not a label that is ABSENT: say which, with gh's own
# exit code and first error line, and try a failed lookup up to 3 times. A 404, or an answer without the label, is absent and is not retried.
# The script is installed on its own, so the module's New-ActionableError is not loaded: the same four fields, on one log line (t/3085).
function Get-LabelError([string]$problem, [string]$next) {
    "Goal: check that the data-compliance label exists in $Repo before scanning. Problem: $problem. Location: data-compliance-notify.ps1, Assert-DataComplianceLabel. Next Steps: $next"
}
function Assert-DataComplianceLabel {
    for ($attempt = 1; ; $attempt++) {
        $out = @(& $GhPath api "repos/$Repo/labels/data-compliance" 2>&1)
        $code = $LASTEXITCODE
        $err = @($out | Where-Object { $_ -is [System.Management.Automation.ErrorRecord] } | ForEach-Object { [string]$_ })
        $text = @($out | Where-Object { $_ -isnot [System.Management.Automation.ErrorRecord] }) -join ''
        if ($code -eq 0 -and $text -match '"name"\s*:\s*"data-compliance"') { return }
        if ($code -eq 0 -or ($err -join ' ') -match 'HTTP 404') { throw (Get-LabelError "the data-compliance label was not found in $Repo; a scan there would read as all clear" "check the repository name, then create the label there if it is missing") }
        $first = [string](@(($err -join "`n") -split "`n" | Where-Object { $_.Trim() }) | Select-Object -First 1)
        if (-not $first) { $first = 'gh printed no error text' }
        $why = "the data-compliance label lookup in $Repo failed (gh exit $code): $($first.Substring(0, [Math]::Min(200, $first.Length)))"
        if ($attempt -ge 3) { throw (Get-LabelError "$why; $attempt attempts, so the run stops without scanning" "check network access and 'gh auth status' for the task's user; the next scheduled run tries again") }
        Log "WARN: $why; attempt $attempt of 3, retrying in $LookupRetrySeconds s"
        Start-Sleep -Seconds $LookupRetrySeconds
    }
}

function Get-OpenIssue {
    Assert-DataComplianceLabel
    foreach ($i in @(Get-GhList ('repos/{0}/issues?labels=data-compliance&state=open&per_page=100' -f $Repo))) {
        if ($i.PSObject.Properties['pull_request']) { continue }
        if (-not $i.number -or $i.state -ne 'open') { throw 'gh api: an item has no number or is not open' }
        $i
    }
}

# The newest 'reopened' event, or $null. An issue closed and reopened BETWEEN two scans looks unchanged in the list.
function Get-ReopenTime([int]$Number) {
    $times = @(Get-GhList ('repos/{0}/issues/{1}/events?per_page=100' -f $Repo, $Number) | Where-Object { $_.event -eq 'reopened' } | ForEach-Object { ConvertTo-Utc ([string]$_.created_at) })
    if ($times.Count) { ($times | Sort-Object)[-1] }
}

function ConvertTo-Utc([string]$s) { [datetime]::Parse($s, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::RoundtripKind).ToUniversalTime() }

# The alert titles the ai-triad-data workflows create (read 2026-12-23). Only one is about summary files.
$summaryClasses = @('Data: summaries lost their key points or claims')
$otherClasses = @('Data: citation-link integrity', 'Data: source_index', 'Data: post-regen leg-c', 'Data: embeddings regeneration', 'Data boundary:', 'Large-file guard', 'data main advanced without CI', 'main-without-ci', 'Tree-size', 'REGEN_INPUTS', 'Watchdog:')
function Get-Recipient([string]$Title, [string]$Key) {
    $plain = $Title -replace '^\[[^\]]*\]\s*', ''
    if (@($summaryClasses | Where-Object { $plain.StartsWith($_, [StringComparison]::OrdinalIgnoreCase) }).Count) { return $powershell }
    if (-not @($otherClasses | Where-Object { $plain.IndexOf($_, [StringComparison]::OrdinalIgnoreCase) -ge 0 }).Count) { Log "WARN: #$Key has a title of no known class; sent to the Linguist for triage: $Title" }
    $linguist
}

# t/2385: start-of-run marker.
Log 'run start (t/2385)'
$lock = $null
$startedAt = Get-UtcStamp
try { $lock = [IO.File]::Open($lockPath, [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None) }
catch [IO.IOException] { Log 'WARN: another run holds the lock; this run does nothing'; exit 0 }
try {
    Save-Json $lastRunPath @{ startedAt = $startedAt; exit = $null }
    $open = @(Get-OpenIssue | Sort-Object number)

    # One entry per issue: sentAt (last delivery) and/or pending (a ping written but not delivered).
    $state = @{}
    if (Test-Path -LiteralPath $statePath) {
        try { (Get-Content -Raw -LiteralPath $statePath | ConvertFrom-Json -AsHashtable -DateKind String).GetEnumerator() | ForEach-Object { $state[$_.Key] = $_.Value } }
        catch { Log "WARN: state file unreadable ($($_.Exception.Message)); every open issue is sent again"; $state = @{} }
    }
    # A closed issue is forgotten.
    $openKeys = @($open | ForEach-Object { [string]$_.number })
    foreach ($k in @($state.Keys)) { if ($k -notin $openKeys) { $state.Remove($k); Log "#$k is no longer open; forgotten" } }
    Save-Json $statePath $state

    $now = (Get-Date).ToUniversalTime()
    $failed = 0; $sent = 0
    foreach ($i in $open) {
        $key = [string]$i.number
        $entry = if ($state[$key] -is [System.Collections.IDictionary]) { $state[$key] } else { @{} }
        $last = $null
        if ($entry['sentAt']) {
            try { $last = ConvertTo-Utc ([string]$entry['sentAt']) } catch { Log "WARN: #$key has an unreadable send time; sending again" }
        }
        $again = if ($last) { 'still open' } else { 'new' }
        if ($last -and ($now - $last).TotalHours -lt $ResendHours) {
            $reopened = Get-ReopenTime ([int]$i.number)
            if (-not $reopened -or $reopened -le $last) { continue }
            $again = 'reopened'
        }
        $title = ([string]$i.title -replace '\s+', ' ').Trim()
        if ($title.Length -gt 150) { $title = $title.Substring(0, 150) }
        $to = Get-Recipient $title $key
        $body = "Data compliance ($again, automated, t/2951): $Repo#$key is open: $title`nhttps://github.com/$Repo/issues/$key`n`nPlease triage it (check the current state on origin/main; a summarizer or harvest writer defect goes to PowerShell) and add ``owner-acked`` when you have. This repeats daily while it stays open."
        $r = Send-DeliveredChat -To $to -Body $body -PendingPing ([string]$entry['pending'])
        if (-not $r.Delivered) {
            $failed++
            Log "ERROR: #$key was not delivered to ${to}: $($r.Detail)"
            if ($r.Ping) { $entry['pending'] = $r.Ping; $state[$key] = $entry; Save-Json $statePath $state }
            continue
        }
        $state[$key] = @{ sentAt = $now.ToString('o') }
        Save-Json $statePath $state
        $sent++
        Log "#$key delivered to $to ($again, $($r.Ping))"
    }
    if ($failed) { throw "$failed of the due messages were not delivered" }
    Save-Json $stampPath @{ at = (Get-UtcStamp); open = $open.Count; sent = $sent }
    Save-Json $lastRunPath @{ startedAt = $startedAt; exit = 0; at = (Get-UtcStamp) }
    Log ('done: {0} open, {1} sent' -f $open.Count, $sent)
    exit 0
} catch {
    Log "ERROR: $($_.Exception.Message)"
    try { Save-Json $lastRunPath @{ startedAt = $startedAt; exit = 1; at = (Get-UtcStamp); error = [string]$_.Exception.Message } } catch { Log "WARN: could not write the last-run record: $($_.Exception.Message)" }
    exit 1
} finally {
    if ($lock) { $lock.Dispose() }
}
