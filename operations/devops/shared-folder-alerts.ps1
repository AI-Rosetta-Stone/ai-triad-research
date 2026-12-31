# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/3531 (routes r/11 and r/24; limits t/2954#4): tells the DevOps Lead what is wrong with the shared folders, at once when something is new and
# then once a day while it lasts. Run hourly by scheduled/shared-checkout-drift.ps1, from that task's own worktree, after the drift check.
#   Code checkout: the reasons check-shared-checkout-drift.mjs gave (-DriftJson), and junk or suspicious untracked files that were not there on
#                  the first live run (that run records the baseline).
#   Data checkouts: check-data-checkout-drift.ps1.
# While the code checkout is ONLY behind, the safe fast-forward (shared-checkout-ff.mjs) is tried every run; after a try that sent notices it
# or ended in an error waits 24 h, so nobody is pinged hourly. It never moves the folder when the incoming commits change the packages, since
# that needs an install (t/3740): it says so instead.
# A data checkout whose check timed out is checked once more after TimeoutRetrySeconds (t/3712): a busy computer is not yet something to report.
# A source that cannot be read is an alert, never a zero. Apart from that fast-forward it changes no checkout (git fetch, status, ls-files).
# DRY RUN unless -Live: without it the message is printed; nothing is sent, saved or synced. -RehearseTo sends the real result, marked as a
# rehearsal, to one collaborator and saves and syncs nothing.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Repo,
    [Parameter(Mandatory)][string]$DriftJson,   # the file holding the drift check's one JSON line
    [string]$Dir = '',
    [string]$ChatUri = 'http://127.0.0.1:7420/api/mcp',
    [hashtable]$DataCheckouts,
    [string]$DataCheckScript = '',
    [ValidateRange(0, 600)][int]$TimeoutRetrySeconds = 180,
    [int]$RetryBudgetSeconds = 780,   # the task kills this script at 900 s; no retry that could run past this point is started
    [string]$SyncScript = '',
    [string]$NodePath = 'node',
    [int]$ResendHours = 24,
    [switch]$Live,
    [string]$RehearseTo = ''
)
$ErrorActionPreference = 'Stop'
$elapsed = [Diagnostics.Stopwatch]::StartNew()
if ($Live -and $RehearseTo) { throw 'shared-folder-alerts: Goal: report the shared folders. Problem: -Live and -RehearseTo were both given. Location: shared-folder-alerts.ps1. Next Steps: pass one of them.' }
if (-not $Dir) {
    if (-not $env:LOCALAPPDATA) { throw 'shared-folder-alerts: Goal: report the shared folders. Problem: LOCALAPPDATA is not set and no -Dir was given. Location: shared-folder-alerts.ps1. Next Steps: pass -Dir.' }
    $Dir = Join-Path $env:LOCALAPPDATA 'aitriad'
}
if (-not $SyncScript) { $SyncScript = Join-Path $PSScriptRoot 'shared-checkout-ff.mjs' }
if (-not $DataCheckScript) { $DataCheckScript = Join-Path $PSScriptRoot 'check-data-checkout-drift.ps1' }

$sender = 'd6bbb177-724b-466d-8382-67dd16bb3bb9'   # DevOps Worker
$lead = 'cad2074a-520d-414b-a665-d505a9d24de5'     # DevOps Lead: the recipient (t/3531)
. (Join-Path $PSScriptRoot 'scheduled/DataComplianceChat.ps1')
. (Join-Path $PSScriptRoot 'scheduled/AlertSummary.ps1')
. (Join-Path $PSScriptRoot 'SharedUntrackedJunk.ps1')
$header = 'Shared folders (automated, t/3531)'
$footer = 'Code checkout: sync with docs/shared-tree-divergence.md; never by hand while the dev app runs from it. This repeats daily while anything stays.'
$syncReasons = 'behind-too-many-commits', 'behind-too-long'
$maxFileItems = 20

$statePath = Join-Path $Dir 'shared-folder-alerts-state.json'
$logPath = Join-Path $Dir 'shared-folder-alerts.log'
function Log([string]$m) {
    Write-Output $m
    if ($Live) { Add-Content -LiteralPath $logPath -Value ('{0} {1}' -f (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ'), $m) }
}
# File names and tool output reach chat, which reads Markdown: one code span, with the characters that could leave it or make a link swapped out.
function Format-Plain([string]$Text, [int]$Max = 300) {
    $t = (($Text -replace '[\x00-\x1f]+', ' ') -replace '`', "'" -replace '@', '(at)' -replace '/', [char]0x2215).Trim()
    if ($t.Length -gt $Max) { $t = $t.Substring(0, $Max) + '...' }
    '`' + $t + '`'
}
function New-Item_([string]$Key, [string]$Line) { @{ Owner = $lead; Key = $Key; Line = $Line } }
# Git's paths, read as UTF-8 whatever the console's code page is: the task runs with no console window, where a name such as café came out
# garbled, was not found on disk and was skipped without a word (t/3531).
function Get-UntrackedPath([string]$Root) {
    $psi = [Diagnostics.ProcessStartInfo]::new('git')
    foreach ($a in '-C', $Root, 'ls-files', '--others', '--exclude-standard', '-z') { $psi.ArgumentList.Add($a) }
    $psi.RedirectStandardOutput = $true; $psi.RedirectStandardError = $true; $psi.UseShellExecute = $false; $psi.CreateNoWindow = $true
    $psi.StandardOutputEncoding = [Text.UTF8Encoding]::new($false)
    $proc = [Diagnostics.Process]::Start($psi)
    try {
        $out = $proc.StandardOutput.ReadToEndAsync(); $err = $proc.StandardError.ReadToEndAsync()
        if (-not $proc.WaitForExit(120000)) { $proc.Kill($true); throw 'git ls-files timed out after 120 s' }
        if ($proc.ExitCode -ne 0) { throw "git ls-files failed (exit $($proc.ExitCode)): $($err.GetAwaiter().GetResult())" }
        @($out.GetAwaiter().GetResult() -split "`0" | Where-Object { $_ })
    } finally { $proc.Dispose() }
}

if (-not $env:GIT_OPTIONAL_LOCKS) { $env:GIT_OPTIONAL_LOCKS = '0' }   # a status here must not take the index lock from someone working in the folder
if ($Live) { $null = New-Item -ItemType Directory -Force -Path $Dir }
$lock = $null
if ($Live) {
    try { $lock = [IO.File]::Open((Join-Path $Dir 'shared-folder-alerts.lock'), [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None) }
    catch {
        if (Test-LockContention $_.Exception) { Log "WARN: another run holds the lock; this run does nothing ($($_.Exception.Message))"; exit 0 }
        Log "ERROR: shared-folder-alerts.ps1: the lock in $Dir could not be opened, so nothing was checked: $($_.Exception.Message). Next steps: check the disk and the permissions on that folder."
        exit 1
    }
}
try {
    $record = @{ owners = @{} }
    if (Test-Path -LiteralPath $statePath) {
        try {
            $read = Get-Content -Raw -LiteralPath $statePath | ConvertFrom-Json -AsHashtable -DateKind String
            if ($read -and $read['owners']) { $record = $read }
            else { Log 'WARN: the state file has no owners; what is open is sent again' }
        }
        catch { Log "WARN: state file unreadable ($($_.Exception.Message)); what is open is sent again" }
    }
    $write = {
        $tmp = '{0}.{1}.tmp' -f $statePath, $PID
        [IO.File]::WriteAllText($tmp, ($record | ConvertTo-Json -Depth 6 -Compress))
        [IO.File]::Move($tmp, $statePath, $true)
    }
    $now = [datetime]::UtcNow
    $items = [System.Collections.Generic.List[object]]::new()

    # 1. The code checkout's drift, and the fast-forward while it is only behind.
    $drift = $null
    try {
        $drift = Get-Content -Raw -LiteralPath $DriftJson | ConvertFrom-Json
        if ($drift.verdict -notin 'OK', 'ALERT') { throw "no verdict in $DriftJson" }
    } catch {
        $items.Add((New-Item_ 'code|no-reading' "code checkout: the drift check gave no reading: $(Format-Plain $_.Exception.Message)"))
        $drift = $null
    }
    if ($drift -and $drift.verdict -eq 'ALERT') {
        $reasons = @($drift.reasons)
        $behindOnly = $reasons.Count -gt 0 -and @($reasons | Where-Object { $_ -notin $syncReasons }).Count -eq 0
        $why = ''
        $synced = $false
        if ($behindOnly -and $Live) {
            $holdUntil = $null
            if ($record['syncHoldUntil']) { try { $holdUntil = ConvertTo-AlertUtc ([string]$record['syncHoldUntil']) } catch { Log 'WARN: unreadable sync hold time; trying the sync' } }
            if ($holdUntil -and $now -lt $holdUntil) { $why = "sync not tried until $($record['syncHoldUntil']): $($record['syncWhy'])" }
            else {
                $out = @(& $NodePath $SyncScript --repo $Repo --sender $sender --lead $lead --refuse-install-changes 2>&1 | ForEach-Object { [string]$_ })
                $code = $LASTEXITCODE
                Log "shared-checkout-ff exit=${code}: $(($out -join ' ') -replace '\s+', ' ')"
                $result = $null
                $last = @($out | Where-Object { $_.TrimStart().StartsWith('{') }) | Select-Object -Last 1
                if ($last) { try { $result = $last | ConvertFrom-Json } catch { Log 'WARN: the sync result line is not JSON' } }
                $record.Remove('syncHoldUntil'); $record.Remove('syncWhy')
                if ($code -eq 0) { $synced = $true }
                else {
                    $action = if ($result) { [string]$result.action } else { "exit $code" }
                    $said = if ($result -and $result.PSObject.Properties['reasons']) { @($result.reasons) -join '; ' } else { '' }
                    $why = "$action $said".Trim()
                    # Its own key, so it is sent at once even while an older "behind" line is still inside its day.
                    if ($action -eq 'needs-install') { $items.Add((New-Item_ 'code|needs-install' "code checkout: not updated, it needs a package install: $(Format-Plain $said)")) }
                    $noticed = $result -and $result.PSObject.Properties['notices'] -and @($result.notices).Count -gt 0
                    # Only a refusal that pinged nobody is retried next run. An error ends in its own ping and does not say who else was noticed.
                    # needs-install never holds, notices or not: the next run refuses before any notice, and says it again if this message was lost.
                    if ($action -ne 'needs-install' -and ($noticed -or $action -notin 'app-open', 'busy', 'not-safe', 'install-unfinished')) {
                        $record['syncHoldUntil'] = $now.AddHours(24).ToString('o'); $record['syncWhy'] = $why
                    }
                }
                & $write
            }
        }
        if (-not $synced) {
            $detail = if ($drift.PSObject.Properties['detail']) { "; $(Format-Plain ([string]$drift.detail))" } else { '' }
            $mods = if ($drift.PSObject.Properties['trackedMods'] -and @($drift.trackedMods).Count) { "; changed: $(Format-Plain (@($drift.trackedMods) -join ', '))" } else { '' }
            $still = if ($why) { "; still behind because: $(Format-Plain $why)" } else { '' }
            foreach ($reason in $reasons) {
                $items.Add((New-Item_ "code|$reason" "code checkout: $reason (behind $($drift.behind), ahead $($drift.ahead))$detail$mods$still"))
            }
        }
    }

    # 2. Junk and suspicious untracked files in the code checkout, against the baseline.
    $untracked = $null
    try { $untracked = @(Get-UntrackedPath $Repo) }
    catch { $items.Add((New-Item_ 'code|untracked-unreadable' "code checkout: its untracked files could not be listed: $(Format-Plain $_.Exception.Message)")) }
    if ($null -ne $untracked) {
        $classes = Get-SharedUntrackedJunk -RepoRoot $Repo -Untracked $untracked
        $found = [ordered]@{}
        if ($classes.UnreadablePaths.Count) {
            $items.Add((New-Item_ 'code|unreadable-files' "code checkout: $($classes.UnreadablePaths.Count) untracked file(s) could not be read, so they were not checked: $(Format-Plain ($classes.UnreadablePaths -join ', '))"))
        }
        foreach ($p in $classes.SuspiciousPaths) { $found[$p] = 'suspicious file (no extension, in a source folder)' }
        foreach ($p in $classes.JunkPaths) { $found[$p] = 'empty untracked file' }
        foreach ($p in $classes.ShellFragmentPaths) { $found[$p] = 'empty file named like a shell fragment' }
        $first = -not $record.Contains('baseline')
        $baseline = @(if ($first) { $found.Keys } else { @($record['baseline']) | Where-Object { $found.Contains($_) } })
        if ($first) { Log "baseline: $($baseline.Count) junk or suspicious file(s) already present; only new ones are reported" }
        $record['baseline'] = @($baseline)
        $new = @($found.Keys | Where-Object { $_ -cnotin $baseline })
        foreach ($p in @($new | Select-Object -First $maxFileItems)) { $items.Add((New-Item_ "untracked|$p" "code checkout: $($found[$p]): $(Format-Plain $p)")) }
        if ($new.Count -gt $maxFileItems) { $items.Add((New-Item_ 'untracked|more' "code checkout: $($new.Count - $maxFileItems) more new junk or suspicious files")) }
    }

    # 3. The data checkouts.
    try {
        $with = @{}
        if ($DataCheckouts) { $with.Checkouts = $DataCheckouts }
        $data = & $DataCheckScript @with
        if (-not $data -or -not $data.PSObject.Properties['Checkouts'] -or -not @($data.Checkouts).Count) { throw 'the data check returned no checkout' }
        $checked = @($data.Checkouts)
        $late = @($checked | Where-Object { $_.QueryError -match 'timed out after \d+ s' })
        # 180 s is the longest one checkout's git calls can take (fetch 60, status 60, two counts and a diff at 20 each).
        $needs = $TimeoutRetrySeconds + 180 * $late.Count
        if ($late.Count -and $elapsed.Elapsed.TotalSeconds + $needs -gt $RetryBudgetSeconds) {
            Log "WARN: data check timed out, and there is no time left to check again: the first result is reported"
        } elseif ($late.Count) {
            Log "WARN: data check timed out ($(@($late | ForEach-Object { "$($_.Name): $($_.QueryError)" }) -join ' | ')); checking again in $TimeoutRetrySeconds s"
            Start-Sleep -Seconds $TimeoutRetrySeconds
            $subset = @{}
            foreach ($c in $late) { $subset[$c.Name] = $c.Path }
            # Only a second result that read the folder replaces the first: a failed one can know less (protected or missing work).
            try {
                $again = @((& $DataCheckScript -Checkouts $subset).Checkouts)
                $checked = @($checked | ForEach-Object {
                        $first = $_
                        if (-not $subset.ContainsKey($first.Name)) { return $first }
                        $second = $again | Where-Object { $_ -and $_.Name -eq $first.Name } | Select-Object -First 1
                        if ($second -and -not $second.QueryError) { return $second }
                        $why = if ($second) { $second.QueryError } else { 'no result' }
                        Log "WARN: the second check of $($first.Name) did not read it ($why), so the first result is reported"
                        $first
                    })
            } catch { Log "WARN: the second data check could not run, so the first result is reported: $($_.Exception.Message)" }
        }
        foreach ($c in $checked) {
            if (-not $c.Alarm) { continue }
            $kinds = [ordered]@{}
            if ($c.QueryError) { $kinds['unreadable'] = "could not be checked: $(Format-Plain $c.QueryError)" }
            if (@($c.ProtectedWip).Count) { $kinds['protected-wip'] = "holds protected work in progress, do not sync or restore: $(Format-Plain (@($c.ProtectedWip | ForEach-Object Path) -join ', '))" }
            if (@($c.MissingPaths).Count) { $kinds['missing'] = "$(@($c.MissingPaths).Count) uncommitted path(s) are gone: $(Format-Plain (@($c.MissingPaths) -join ', '))" }
            if ($c.Diverged) { $kinds['diverged'] = "has diverged (ahead $($c.Ahead), behind $($c.Behind))" }
            if ($c.Intersects) { $kinds['collides'] = 'has uncommitted files that the incoming changes also touch' }
            $uncommitted = @($c.TrackedModified).Count + @($c.Untracked).Count
            if ($uncommitted -and $c.AgeHours -gt 24) {
                $age = if ([double]::IsInfinity($c.AgeHours)) { 'unknown age' } else { 'oldest {0:N0} h' -f $c.AgeHours }
                $oldest = if ($c.OldestPath) { ": $(Format-Plain $c.OldestPath 150)" } else { '' }
                $kinds['unsaved'] = "$uncommitted uncommitted file(s), $age$oldest"
            }
            if (-not $kinds.Count) { $kinds['other'] = Format-Plain (@($c.Reasons) -join '; ') }
            foreach ($k in $kinds.Keys) { $items.Add((New-Item_ "data|$($c.Name)|$k" "$($c.Name): $($kinds[$k])")) }
        }
    } catch {
        $items.Add((New-Item_ 'data|check-failed' "data folders: the check could not run: $(Format-Plain $_.Exception.Message)"))
    }

    if (-not $Live) {
        if (-not $items.Count) { $body = 'nothing to report.' }
        else { $body = Format-AlertSummary -Header $header -Plan (@(Get-AlertSummaryPlan -Items @($items) -State @{} -Now $now)[0]) -Footer $footer }
        if (-not $RehearseTo) { Write-Output "--- to $lead`n$body"; exit 0 }
        $r = Send-DeliveredChat -To $RehearseTo -Body "REHEARSAL: nothing was saved or synced.`n`n$body" -PendingPing ''
        if ($r.Delivered) { Write-Output "rehearsal delivered to $RehearseTo ($($r.Ping))"; exit 0 }
        Write-Warning "WARN: shared-folder-alerts: rehearsal not delivered: $($r.Detail)"
        exit 1
    }

    $owners = $record['owners']
    $plans = @(Get-AlertSummaryPlan -Items @($items) -State $owners -Now $now -ResendHours $ResendHours 3>&1 | ForEach-Object {
            if ($_ -is [System.Management.Automation.WarningRecord]) { Log "WARN: $($_.Message)" } else { $_ }
        })
    $sent = Send-AlertSummary -Plans $plans -State $owners -Header $header -Footer $footer -Now $now -Save $write
    foreach ($e in $sent.Errors) { Log "ERROR: $e. Next steps: check the chat daemon at $ChatUri; the next run tries again." }
    Log ('done: {0} open, {1} messages sent' -f $items.Count, $sent.Sent)
    if ($sent.Failed) { exit 1 }
    exit 0
} catch {
    Log "ERROR: shared-folder-alerts.ps1 stopped: $($_.Exception.Message). Next steps: read the lines above, then run it without -Live."
    exit 1
} finally {
    if ($lock) { $lock.Dispose() }
}
