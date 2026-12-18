# t/1593 (t/1592 item 5, PI: stop running out of disk): a daily check that pings the Tech Lead and the DevOps Lead when the
# drive has under $ThresholdGB free, with the top 10 folders by size.
# Run by a Windows scheduled task (the DevOps Lead registers it after the dry-run day; this script registers nothing).
# READ-ONLY: it measures and pings. It never deletes, moves or cleans anything.
# State change rule (so a full disk does not ping daily): ping on ok -> low, and on low -> still low but at least $WorseByGB GB
# less free than at the last ping. Anything else logs one WARN/OK line. Back to ok is recorded (no ping) so the next dip pings again.
# A ping that is not confirmed does NOT record the state, so the next run retries.
# The folder scan has a time budget; folders it did not reach are named in a WARN and in the ping (never a silent pass).
# Same pattern as shared-checkout-drift.ps1: own log, a ping over the local Interweave daemon, installed by Install-ScheduledTaskScripts.ps1.
# Tests dot-source this file and call Invoke-DiskAlarm with stubs (tests/DiskAlarm.Tests.ps1).
[CmdletBinding()]
param(
    [string]$Drive = 'C',
    [double]$ThresholdGB = 100,
    [double]$WorseByGB = 10,
    [int]$ScanBudgetSeconds = 300,
    [string]$Repo = 'C:\Users\jsnov\repos\ai-triad-research',
    [string]$LogPath = '',
    [string]$StatePath = ''
)
$ErrorActionPreference = 'Stop'
# t/2385 step 1: start-of-run marker - a run that dies before its first real log line still leaves a trace.
# Null-safe (t/1593, CI test-powershell #6330): $env:LOCALAPPDATA is null on a Linux CI runner that dot-sources this script; skip the marker then, never throw.
if ($env:LOCALAPPDATA) {
    try {
        $t2385Dir = Join-Path $env:LOCALAPPDATA 'aitriad'
        if (-not (Test-Path $t2385Dir)) { New-Item -ItemType Directory -Path $t2385Dir -Force | Out-Null }
        Add-Content -Path (Join-Path $t2385Dir 'disk-alarm.log') -Value ("{0} run start (t/2385)" -f (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ'))
    } catch { Write-Warning "t/2385: could not write the start-of-run marker for disk-alarm.ps1: $_" }
}
$script:Recipients = @('ad4e628f-977f-474e-ae78-f0600f1b1066', 'cad2074a-520d-414b-a665-d505a9d24de5')   # Tech Lead, DevOps Lead
$script:Sender = 'd6bbb177-724b-466d-8382-67dd16bb3bb9'                                                   # DevOps Worker (chat refuses a send to yourself)

# Param defaults are evaluated even when the file is dot-sourced, and $env:LOCALAPPDATA is null on a Linux runner (Join-Path then throws, so a
# dot-sourcing test run failed before any test ran: CI test-powershell, #6330). So LogPath and StatePath default to '' and are resolved here:
# LOCALAPPDATA when set, else the temp folder with a WARN (never a silent fallback).
function Resolve-DiskAlarmPaths {
    [CmdletBinding()]
    param([string]$LogPath, [string]$StatePath)
    $base = $null
    if ($env:LOCALAPPDATA) { $base = Join-Path $env:LOCALAPPDATA 'aitriad' }
    elseif ($LogPath -eq '' -or $StatePath -eq '') {
        $base = Join-Path ([IO.Path]::GetTempPath()) 'aitriad'
        Write-Warning "disk-alarm: LOCALAPPDATA is not set; using $base for the log and state files"
    }
    [pscustomobject]@{
        LogPath = $(if ($LogPath) { $LogPath } else { Join-Path $base 'disk-alarm.log' })
        StatePath = $(if ($StatePath) { $StatePath } else { Join-Path $base 'disk-alarm.state.json' })
    }
}

# The roots to size. Each root is built on its own: one that cannot be built (an empty or odd path, a drive that does not exist on this host) is skipped with a
# Write-Warning that the caller logs, never an exception that loses the whole folder list. Paths are joined with [IO.Path]::Combine and split with string
# operations, NOT Join-Path / Split-Path: those resolve a drive-qualified path ('C:\nope\repo') against the host's drives and throw on Linux (CI, #6330).
function Get-DiskScanRoots {
    [CmdletBinding()]
    param([string]$Repo)
    $local = $env:LOCALAPPDATA; $home1 = $HOME
    $roots = [System.Collections.Generic.List[string]]::new()
    $add = {
        param([string]$Name, [scriptblock]$Build)
        try { $p = & $Build; if ($p) { $roots.Add([string]$p) } else { Write-Warning "scan root $Name skipped: it could not be built from its inputs" } }
        catch { Write-Warning "scan root $Name skipped: $($_.Exception.Message)" }
    }
    & $add 'C:\tmp' { 'C:\tmp' }
    & $add 'C:\rs' { 'C:\rs' }
    & $add '<repo>\.worktrees' { if (-not $Repo) { return $null }; [IO.Path]::Combine($Repo, '.worktrees') }
    & $add '<repo parent>\ai-triad-data' {
        if (-not $Repo) { return $null }
        $t = $Repo.TrimEnd([char]'\', [char]'/'); $i = $t.LastIndexOfAny([char[]]@('\', '/'))
        if ($i -le 0) { return $null }
        [IO.Path]::Combine($t.Substring(0, $i), 'ai-triad-data')
    }
    if ($local) { foreach ($n in 'Temp', 'npm-cache', 'pnpm') { & $add "LOCALAPPDATA\$n" { [IO.Path]::Combine($local, $n) } } }
    if ($home1) { foreach ($n in '.cache', '.npm') { & $add "~\$n" { [IO.Path]::Combine($home1, $n) } } }
    @($roots)
}

# Bytes under a folder, not following junctions or symlinks (they would double count or leave the tree). Stops at $Deadline and
# reports Partial. An unreadable entry is counted in Skipped (the caller WARNs), never ignored silently.
function Get-FolderBytes {
    param([string]$Path, [datetime]$Deadline)
    $bytes = [long]0; $skipped = 0; $partial = $false
    $stack = [System.Collections.Generic.Stack[string]]::new(); $stack.Push($Path)
    while ($stack.Count -gt 0) {
        if ([datetime]::UtcNow -gt $Deadline) { $partial = $true; break }
        $dir = $stack.Pop()
        try {
            $di = [IO.DirectoryInfo]::new($dir)
            foreach ($f in $di.EnumerateFiles()) { if (-not $f.Attributes.HasFlag([IO.FileAttributes]::ReparsePoint)) { $bytes += $f.Length } }
            foreach ($d in $di.EnumerateDirectories()) { if (-not $d.Attributes.HasFlag([IO.FileAttributes]::ReparsePoint)) { $stack.Push($d.FullName) } }
        } catch { $skipped++ }
    }
    [pscustomobject]@{ Bytes = $bytes; Skipped = $skipped; Partial = $partial }
}

# The immediate children of each root, sized, largest first. { Top; Unscanned; Skipped; Missing }.
function Get-TopFolders {
    param([string[]]$Roots, [int]$BudgetSeconds, [int]$Top = 10)
    $deadline = [datetime]::UtcNow.AddSeconds($BudgetSeconds)
    $rows = [System.Collections.Generic.List[object]]::new(); $unscanned = [System.Collections.Generic.List[string]]::new(); $skipped = 0; $missing = @()
    foreach ($root in $Roots) {
        if (-not (Test-Path -LiteralPath $root)) { $missing += $root; continue }
        $children = @(Get-ChildItem -LiteralPath $root -Force -Directory -ErrorAction SilentlyContinue | Where-Object { -not $_.Attributes.HasFlag([IO.FileAttributes]::ReparsePoint) })
        $loose = [long]0
        foreach ($lf in @(Get-ChildItem -LiteralPath $root -Force -File -ErrorAction SilentlyContinue)) { if (-not $lf.Attributes.HasFlag([IO.FileAttributes]::ReparsePoint)) { $loose += $lf.Length } }
        if ($loose -gt 0) { $rows.Add([pscustomobject]@{ Path = (Join-Path $root '(loose files in this folder)'); GB = [math]::Round($loose / 1GB, 1); Bytes = $loose }) }
        foreach ($c in $children) {
            if ([datetime]::UtcNow -gt $deadline) { $unscanned.Add($c.FullName); continue }
            $r = Get-FolderBytes -Path $c.FullName -Deadline $deadline
            $skipped += $r.Skipped
            if ($r.Partial) { $unscanned.Add($c.FullName + ' (partial)') }
            $rows.Add([pscustomobject]@{ Path = $c.FullName; GB = [math]::Round($r.Bytes / 1GB, 1); Bytes = $r.Bytes })
        }
    }
    [pscustomobject]@{ Top = @($rows | Sort-Object Bytes -Descending | Select-Object -First $Top); Unscanned = @($unscanned); Skipped = $skipped; Missing = $missing }
}

function Send-DiskAlarmPing {
    param([string]$To, [string]$Body)
    $a = @{ sender = $script:Sender; to = $To; body = $Body } | ConvertTo-Json -Compress
    $rpc = @{ jsonrpc = '2.0'; id = 1; method = 'tools/call'; params = @{ name = 'app_run'; arguments = @{ app = 'chat'; command = 'send'; args = @($a) } } } | ConvertTo-Json -Depth 6 -Compress
    $resp = Invoke-RestMethod -Uri 'http://127.0.0.1:7420/api/mcp' -Method Post -ContentType 'application/json' -Headers @{ Accept = 'application/json, text/event-stream' } -Body $rpc
    [string]$resp.result.structuredContent.result.stdout
}

# PURE. 'ping' | 'record-ok' | 'quiet-low' | 'quiet-ok'. $Previous is the state file's { state, freeGB } or $null.
function Get-DiskAlarmAction {
    param([double]$FreeGB, [double]$ThresholdGB, [double]$WorseByGB, $Previous)
    if ($FreeGB -ge $ThresholdGB) { if ($Previous -and $Previous.state -eq 'low') { return 'record-ok' } else { return 'quiet-ok' } }
    if (-not $Previous -or $Previous.state -ne 'low') { return 'ping' }
    if ($FreeGB -le ([double]$Previous.freeGB - $WorseByGB)) { return 'ping' }
    'quiet-low'
}

function Invoke-DiskAlarm {
    param(
        [string]$Drive = 'C', [double]$ThresholdGB = 100, [double]$WorseByGB = 10, [int]$ScanBudgetSeconds = 300,
        [string]$Repo, [string]$LogPath, [string]$StatePath,
        [scriptblock]$GetDrive = { param($d) $i = [IO.DriveInfo]::new($d); @{ FreeBytes = $i.AvailableFreeSpace; TotalBytes = $i.TotalSize } },
        [scriptblock]$GetFolders = { param($roots, $budget) Get-TopFolders -Roots $roots -BudgetSeconds $budget },
        [scriptblock]$Send = { param($to, $body) Send-DiskAlarmPing -To $to -Body $body }
    )
    function Log([string]$m) { Add-Content -Path $LogPath -Value ("{0} {1}" -f (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ'), $m) }
    New-Item -ItemType Directory -Force -Path (Split-Path $LogPath -Parent) | Out-Null
    $d = & $GetDrive $Drive
    $freeGB = [math]::Round($d.FreeBytes / 1GB, 1)
    $usedPct = if ($d.TotalBytes -gt 0) { [math]::Round(100 * (1 - $d.FreeBytes / $d.TotalBytes), 1) } else { -1 }
    $prev = $null
    if (Test-Path -LiteralPath $StatePath) {
        try { $prev = Get-Content -Raw -LiteralPath $StatePath | ConvertFrom-Json }
        catch { Log "WARN: state file $StatePath unreadable ($($_.Exception.Message)); treating as no previous state, so a low disk pings now" }
    }
    $action = Get-DiskAlarmAction -FreeGB $freeGB -ThresholdGB $ThresholdGB -WorseByGB $WorseByGB -Previous $prev
    Log ("{0}: free={1} GB used={2}% threshold={3} GB action={4}" -f $Drive, $freeGB, $usedPct, $ThresholdGB, $action)
    $save = { param($state) (@{ state = $state; freeGB = $freeGB; at = (Get-Date).ToUniversalTime().ToString('o') } | ConvertTo-Json -Compress) | Set-Content -LiteralPath $StatePath }
    switch ($action) {
        'quiet-ok' { return 0 }
        'record-ok' { & $save 'ok'; Log "OK: ${Drive}: is back over the threshold ($freeGB GB free); state recorded"; return 0 }
        'quiet-low' { Log "WARN: ${Drive}: still low ($freeGB GB free, last ping at $($prev.freeGB) GB); not pinging again until it is $WorseByGB GB worse"; return 0 }
    }
    # ping
    $scan = $null
    try {
        $rootWarnings = $null
        $roots = Get-DiskScanRoots -Repo $Repo -WarningVariable rootWarnings -WarningAction SilentlyContinue
        foreach ($w in @($rootWarnings)) { Log "WARN: $w" }
        $scan = & $GetFolders $roots $ScanBudgetSeconds
    }
    catch { Log "WARN: the folder scan failed ($($_.Exception.Message)); pinging without the folder list" }
    $lines = @()
    if ($scan) {
        $lines += $scan.Top | ForEach-Object { '- {0,7} GB  {1}' -f $_.GB, $_.Path }
        if ($scan.Unscanned.Count -gt 0) { Log "WARN: scan time budget ($ScanBudgetSeconds s) reached; $($scan.Unscanned.Count) folder(s) not fully sized"; $lines += "WARN: scan budget reached; $($scan.Unscanned.Count) folder(s) not fully sized (sizes above are lower bounds)." }
        if ($scan.Skipped -gt 0) { Log "WARN: $($scan.Skipped) folder(s) unreadable during the scan"; $lines += "WARN: $($scan.Skipped) folder(s) were unreadable." }
        if ($scan.Missing.Count -gt 0) { Log "WARN: scan roots missing: $($scan.Missing -join ', ')" }
    } else { $lines += 'WARN: no folder list (the scan failed; see the log).' }
    $body = "Disk alarm (automated, t/1593): $Drive`: has $freeGB GB free ($usedPct% used), under the $ThresholdGB GB threshold.`n`nTop folders by size:`n$($lines -join "`n")`n`nCleanup: the TL's scratch expiry and the worktree sweep (t/1592). This check only reports."
    $confirmed = 0
    foreach ($to in $script:Recipients) {
        try {
            $out = & $Send $to $body
            if ($out -and $out -match '"ping"') { $confirmed++; Log "pinged ${to}: $out" } else { Log "WARN: ping to $to not confirmed: $out" }
        } catch { Log "WARN: ping to $to failed: $($_.Exception.Message)" }
    }
    if ($confirmed -eq $script:Recipients.Count) { & $save 'low'; Log 'recorded state low' }
    else { Log "WARN: only $confirmed of $($script:Recipients.Count) pings confirmed; state NOT recorded, so the next run retries" }
    return 0
}

# A dead alarm must not be silent (Lead review of #6330): any exception from the run is logged as ERROR and pinged to the DevOps Lead ONCE PER DAY.
# The day is recorded in a sibling file (<StatePath>.failure), not the state file, because a corrupt or locked state file may be the failure itself.
# A failed or unconfirmed ping is not recorded, so the next run retries. Exit 1 either way.
function Invoke-DiskAlarmSafe {
    param(
        [string]$Drive = 'C', [double]$ThresholdGB = 100, [double]$WorseByGB = 10, [int]$ScanBudgetSeconds = 300,
        [string]$Repo, [string]$LogPath, [string]$StatePath,
        [scriptblock]$GetDrive, [scriptblock]$GetFolders, [scriptblock]$Send,
        [string]$Today = (Get-Date).ToUniversalTime().ToString('yyyy-MM-dd')
    )
    $p = @{}
    foreach ($k in $PSBoundParameters.Keys) { if ($k -ne 'Today') { $p[$k] = $PSBoundParameters[$k] } }
    try { return (Invoke-DiskAlarm @p) }
    catch {
        $msg = $_.Exception.Message
        $stamp = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
        $logIt = { param($m) try { New-Item -ItemType Directory -Force -Path (Split-Path $LogPath -Parent) | Out-Null; Add-Content -Path $LogPath -Value "$stamp $m" } catch { } }
        & $logIt "ERROR: $msg"
        $marker = "$StatePath.failure"
        $last = try { (Get-Content -Raw -LiteralPath $marker -ErrorAction Stop).Trim() } catch { '' }
        if ($last -eq $Today) { & $logIt "WARN: failure already reported to the DevOps Lead today ($Today); not pinging again"; return 1 }
        $send = if ($Send) { $Send } else { { param($to, $body) Send-DiskAlarmPing -To $to -Body $body } }
        try {
            $out = & $send $script:Recipients[1] "Disk alarm FAILED (automated, t/1593): the daily check could not run: $msg. Nobody is being warned about low disk until this is fixed. Log: $LogPath"
            if ($out -and $out -match '"ping"') { Set-Content -LiteralPath $marker -Value $Today; & $logIt "pinged the DevOps Lead about the failure: $out" }
            else { & $logIt "WARN: failure ping not confirmed ($out); will retry next run" }
        } catch { & $logIt "WARN: failure ping failed ($($_.Exception.Message)); will retry next run" }
        return 1
    }
}

if ($MyInvocation.InvocationName -ne '.') {
    $paths = Resolve-DiskAlarmPaths -LogPath $LogPath -StatePath $StatePath
    exit (Invoke-DiskAlarmSafe -Drive $Drive -ThresholdGB $ThresholdGB -WorseByGB $WorseByGB -ScanBudgetSeconds $ScanBudgetSeconds -Repo $Repo -LogPath $paths.LogPath -StatePath $paths.StatePath)
}
