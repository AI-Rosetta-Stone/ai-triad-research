# t/557 (TL p/9#556, same pattern as the PI-approved t/564 report): hourly shared-checkout drift check.
# Run by the Windows scheduled task "AITriad shared-checkout drift hourly".
# Read-only on GitHub and on the shared checkout (git fetch, rev-list, status). On a NEW drift state it
# pings the DevOps Lead once over the local Interweave daemon, then records the state so the same state
# isn't pinged again. Never syncs, resets or stashes: syncing stays the manual procedure.
# Remove: schtasks /Delete /TN "AITriad shared-checkout drift hourly" /F ; then delete this file.
# t/1383: versioned here. The Windows task runs a copy in %LOCALAPPDATA%\aitriad (Install-ScheduledTaskScripts.ps1 puts it there). The parameters
# exist so the Pester test can point the script at a temp repo; the defaults are what the task uses.
param(
    [string]$Repo = 'C:\Users\jsnov\repos\ai-triad-research',
    [string]$WorktreeName = 'budget-report',
    [string]$LogPath = (Join-Path $env:LOCALAPPDATA 'aitriad\shared-checkout-drift.log')
)
$ErrorActionPreference = 'Stop'
$repo = $Repo
$wt = Join-Path $repo (Join-Path '.worktrees' $WorktreeName)
$log = $LogPath
$lead = 'cad2074a-520d-414b-a665-d505a9d24de5'   # DevOps Lead: the recipient
$sender = 'd6bbb177-724b-466d-8382-67dd16bb3bb9' # DevOps Worker (t/557's owner): chat refuses a send to yourself
function Log([string]$m) { Add-Content -Path $log -Value ("{0} {1}" -f (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ'), $m) }
# t/1657: a fetch that fails on a benign wake-up race ('cannot lock ref': two tasks fetching at the same instant) or a DNS blip right after a wake
# ('Could not resolve host') is retried, with a WARN per retry; anything else is returned at once. Returns { Out (lines), Code }. Runner and Sleep are injectable for the Pester test.
function Invoke-GitFetchRetry {
    param([string]$Dir, [scriptblock]$Runner = { param($d) $o = @(& git -C $d fetch -q origin 2>&1 | ForEach-Object { "$_" }); [pscustomobject]@{ Out = $o; Code = $LASTEXITCODE } }, [scriptblock]$Sleep = { param($s) Start-Sleep -Seconds $s }, [int[]]$DelaysSeconds = @(5, 30, 120))
    $attempt = 0
    while ($true) {
        $r = & $Runner $Dir
        if ($r.Code -eq 0) { return $r }
        $text = (@($r.Out) -join ' ')
        $retryable = $text -match 'cannot lock ref|Could not resolve host|Temporary failure in name resolution'
        if (-not $retryable -or $attempt -ge $DelaysSeconds.Count) { return $r }
        Log ('WARN: git fetch failed with a retryable error (try {0} of {1}): {2}; retrying in {3} s' -f ($attempt + 1), ($DelaysSeconds.Count + 1), $text.Substring(0, [Math]::Min(160, $text.Length)), $DelaysSeconds[$attempt])
        & $Sleep $DelaysSeconds[$attempt]
        $attempt++
    }
}
# t/1670: the task's own worktree must reach origin/main or the run STOPS (the old code ran for hours after a failed checkout and logged 'clean': the CRLF phantom, 2026-12-08).
# A tracked modification that differs from HEAD only in line endings or whitespace (a content-clean phantom) is healed with a forced checkout, with a WARN naming the files;
# any real change, and any other checkout failure, throws. Runner is injectable for the Pester test. Only ever called on the task's own worktree.
function Invoke-WorktreeCheckout {
    param([string]$Dir, [scriptblock]$Runner = { param($d, $a) $o = @(& git -C $d @a 2>&1 | ForEach-Object { "$_" }); [pscustomobject]@{ Out = $o; Code = $LASTEXITCODE } }, [scriptblock]$Exists = { param($p) Test-Path -LiteralPath $p })
    $r = & $Runner $Dir @('checkout', '-q', '--detach', 'origin/main')
    @($r.Out) | ForEach-Object { Log "checkout: $_" }
    if ($r.Code -eq 0) { return }
    $text = (@($r.Out) -join ' ')
    if ($text -match 'would be overwritten|Please commit your changes or stash') {
        $st = & $Runner $Dir @('status', '--porcelain', '--untracked-files=no')
        $files = @($st.Out | Where-Object { $_ })
        $df = & $Runner $Dir @('diff', 'HEAD', '--ignore-cr-at-eol', '--ignore-all-space', '--quiet')
        if ($st.Code -eq 0 -and $files.Count -gt 0 -and $df.Code -eq 0) {
            # t/1688 (Security p/275#32 a): never force in the MAIN working tree (the 12-08 incident class): only a LINKED worktree, where --git-dir differs from --git-common-dir.
            $gd = & $Runner $Dir @('rev-parse', '--git-dir')
            $cd = & $Runner $Dir @('rev-parse', '--git-common-dir')
            $abs = { param($o) $p = @($o.Out) | Select-Object -First 1; if ($o.Code -ne 0 -or -not $p) { return $null }; $full = if ([IO.Path]::IsPathRooted($p)) { $p } else { [IO.Path]::Combine($Dir, $p) }; [IO.Path]::GetFullPath($full).TrimEnd('\', '/') }
            $gdAbs = & $abs $gd; $cdAbs = & $abs $cd
            $cmp = if ($IsWindows) { [StringComparison]::OrdinalIgnoreCase } else { [StringComparison]::Ordinal }
            if (-not $gdAbs -or -not $cdAbs -or [string]::Equals($gdAbs, $cdAbs, $cmp)) {
                throw ('git checkout --detach origin/main refused: {0} is not a linked worktree (git-dir {1}, common dir {2}); a forced checkout is only ever done in a task''s own linked worktree, never in the main working tree' -f $Dir, $gdAbs, $cdAbs)
            }
            # t/1688 (Security p/275#32 c): a forced checkout replaces an untracked or ignored file standing where origin/main ADDS one; list them and refuse.
            $in = & $Runner $Dir @('-c', 'core.quotepath=false', 'diff', '--name-only', '--no-renames', '--diff-filter=A', 'HEAD', 'origin/main')
            if ($in.Code -ne 0) { throw ('could not read the files origin/main adds in {0} (exit {1}); not forcing' -f $Dir, $in.Code) }
            $hit = @(@($in.Out) | Where-Object { $_ -and (& $Exists ([IO.Path]::Combine($Dir, $_))) })
            if ($hit.Count) { throw ('git checkout --detach origin/main refused: {0} holds {1} untracked or ignored file(s) a forced checkout would overwrite ({2}); not forcing' -f $Dir, $hit.Count, (($hit | Select-Object -First 5) -join ' | ')) }
            Log ('WARN: healing {0} modified file(s) in {1} that differ from HEAD only in line endings or whitespace ({2}); forcing the checkout' -f $files.Count, $Dir, (($files | Select-Object -First 5) -join ' | '))
            $f = & $Runner $Dir @('checkout', '-f', '--detach', 'origin/main')
            @($f.Out) | ForEach-Object { Log "checkout -f: $_" }
            if ($f.Code -eq 0) { return }
            throw ('git checkout -f --detach origin/main failed after healing a phantom (exit {0}): {1}' -f $f.Code, ((@($f.Out) | Select-Object -Last 3) -join ' | '))
        }
        throw ('git checkout --detach origin/main refused: {0} has local changes that are more than line endings ({1}); not forcing, and the run stops so the old code does not run as if it were current' -f $Dir, (($files | Select-Object -First 5) -join ' | '))
    }
    throw ('git checkout --detach origin/main failed (exit {0}): {1}' -f $r.Code, ((@($r.Out) | Select-Object -Last 3) -join ' | '))
}
try {
    # t/557 (TL p/9#691): the 00:00Z run on 2026-11-26 was killed at the task's 15-minute limit (result
    # 267014) with nothing in this log to explain it: it had started its work 5 minutes late under load.
    # Log every start with how far past the hour it is, and WARN when that is over 2 minutes.
    $now = (Get-Date).ToUniversalTime()
    $late = [int]($now - $now.Date.AddHours($now.Hour)).TotalSeconds
    Log ("start: {0} s past the hour{1}" -f $late, $(if ($late -gt 120) { ' (WARN: late start; the task limit is 30 min from the scheduled time)' } else { '' }))
    # t/557 (2026-12-06): a plain dir without .git made `git -C $wt checkout` resolve to the SHARED checkout and detach it hourly. Require the worktree's own .git file.
    # t/1396: a .git entry alone proves nothing (an empty .git folder makes git walk UP to the repo above); git must say THIS dir is its own top level.
    if (Test-Path $wt) {
        $top = (& git -C $wt rev-parse --show-toplevel 2>$null | Out-String).Trim()
        $norm = { param([string]$p) [IO.Path]::GetFullPath($p).TrimEnd([IO.Path]::DirectorySeparatorChar, [IO.Path]::AltDirectorySeparatorChar) }
        if (-not $top -or (& $norm $top) -ine (& $norm $wt)) { throw "WARN-fatal: $wt is not a worktree (git says its top level is '$top'); refusing to run git there (it would act on the repo above it)" }
    }
    if (-not (Test-Path $wt)) {
        Invoke-GitFetchRetry $repo | Out-Null
        & git -C $repo worktree add -q --detach $wt origin/main 2>&1 | ForEach-Object { Log "worktree: $_" }
    }
    (Invoke-GitFetchRetry $wt).Out | ForEach-Object { Log "fetch: $_" }
    Invoke-WorktreeCheckout $wt
    $script = Join-Path $wt 'operations\devops\check-shared-checkout-drift.mjs'
    $json = (& node $script --repo $repo 2>$null | Out-String).Trim()
    $code = $LASTEXITCODE
    if (-not $json) { Log "ERROR: no output from the drift check (exit $code)"; exit 1 }
    $r = $json | ConvertFrom-Json
    Log ("verdict={0} new={1} behind={2} ahead={3} reasons={4}" -f $r.verdict, $r.isNewState, $r.behind, $r.ahead, (@($r.reasons) -join ','))
    # t/604 (TL standing rule p/9#583): a behind-only alert goes to shared-checkout-ff.mjs, which checks the
    # five safe-case conditions, notices recent writers, waits 5 min for a hold, re-checks and fast-forwards
    # with git hooks off. Exit 0 = fast-forwarded, 3 = stopped or held (it already pinged the Lead): both
    # record the state. Exit 2 = not the safe case, 1 = error: fall through to the plain alert ping below.
    $behindOnly = $r.isNewState -and (@($r.reasons) | Where-Object { $_ -notin @('behind-too-many-commits', 'behind-too-long') }).Count -eq 0
    if ($behindOnly) {
        $ff = Join-Path $wt 'operations\devops\shared-checkout-ff.mjs'
        $ffOut = (& node $ff --repo $repo --sender $sender --lead $lead 2>&1 | Out-String).Trim()
        $ffCode = $LASTEXITCODE
        Log "shared-checkout-ff exit=${ffCode}: $($ffOut -replace '\s+', ' ')"
        if ($ffCode -eq 0 -or $ffCode -eq 3) {
            & node $script --repo $repo --record 2>$null | Out-Null
            Log "recorded after shared-checkout-ff (exit $ffCode)"
            exit 0
        }
    }
    if ($r.isNewState) {
        $body = "Shared-checkout drift ALERT (automated, t/557; ``check-shared-checkout-drift.mjs``): $(@($r.reasons) -join ', '). Sync per docs/shared-tree-divergence.md.`n`n``````json`n$json`n``````"
        $args = @{ sender = $sender; to = $lead; body = $body } | ConvertTo-Json -Compress
        $rpc = @{ jsonrpc = '2.0'; id = 1; method = 'tools/call'; params = @{ name = 'app_run'; arguments = @{ app = 'chat'; command = 'send'; args = @($args) } } } | ConvertTo-Json -Depth 6 -Compress
        $resp = Invoke-RestMethod -Uri 'http://127.0.0.1:7420/api/mcp' -Method Post -ContentType 'application/json' -Headers @{ Accept = 'application/json, text/event-stream' } -Body $rpc
        $out = $resp.result.structuredContent.result.stdout
        if ($out -and $out -match '"ping"') {
            & node $script --repo $repo --record 2>$null | Out-Null
            Log "pinged and recorded: $out"
        } else {
            Log "WARN: ping not confirmed; state NOT recorded, so the next run retries: $out"
        }
    }
    exit 0
} catch {
    Log "ERROR: $($_.Exception.Message)"
    exit 1
}
