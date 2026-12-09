# t/1499 (PR doctor 3/3, design t/1495#2): the scheduled wrapper for the PR doctor sweep. Versioned here (t/1383 pattern); the Windows task
# "AITriad PR doctor" runs a copy in %LOCALAPPDATA%\aitriad (Install-ScheduledTaskScripts.ps1 puts it there). Every 30 minutes it runs
# `node operations/devops/pr-doctor-sweep.mjs` from its OWN detached origin/main worktree (.worktrees\pr-doctor, created if missing, re-detached every run,
# never the shared checkout). The t/1396 guard runs first: the worktree path must be its own git top level before any other git call on it.
#
# THE DEFAULT IS A DRY RUN: with no switch the sweep only logs what it WOULD do (pr-doctor-sweep.mjs's own default). Going live is a CHANGE OF THE TASK
# COMMAND LINE, made by the DevOps Lead on the TL's go, one class at a time:  -SendPings  (the ping classes, which include approved-green-not-queued: the doctor never enqueues, t/1611)  and/or  -ActClasses rerun (the only acting class; an old -ActClasses enqueue is ignored with a WARN).
# -InitLedger is for the very first run only (a missing ledger is otherwise untrusted: the sweep acts on nothing and pings).
# TOKENS (Security t/1495#5 (1)): the sweep's reads and comments use the REVIEWER-APP token. This wrapper mints it with Invoke-AsAgentApp (the token lives only
# for the node run and is revoked after), hands it to node as $env:PR_DOCTOR_APP_TOKEN, and CLEARS GH_TOKEN inside the block, so the user's gh (the only thing
# allowed to rerun a check) never carries the App token. If the App token cannot be minted the sweep falls back to the user's gh
# for reads and comments (the fallback Security accepted) and this wrapper logs a WARN. Nothing here reads or prints a token.
# ALERTS go to the DevOps Lead, once per NEW state (a state file; a clean run clears it): a node exit that is not 0, or a wrapper failure (the guard refusing,
# a git failure). The watchdog (pr-doctor-watchdog.ps1) is a SEPARATE task that catches a dead schedule.
# Register (NOT done by this change; only on the Lead's say, as the user, only when logged on):
#   schtasks /Create /TN "AITriad PR doctor" /SC DAILY /ST 00:10 /RI 30 /DU 24:00 /TR "pwsh.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File \"C:\Users\jsnov\AppData\Local\aitriad\pr-doctor.ps1\"" /F
#   then set ExecutionTimeLimit PT20M, StartWhenAvailable, MultipleInstances IgnoreNew (Set-ScheduledTask), as for 'AITriad installation snapshot'.
# Remove:  schtasks /Delete /TN "AITriad PR doctor" /F   then delete this file, the state/last-run files and the .worktrees\pr-doctor worktree.
# The parameters exist so the Pester test can point the script at a temp repo, temp files and a stub chat endpoint; the defaults are what the task uses.
param(
    [string]$Repo = 'C:\Users\jsnov\repos\ai-triad-research',
    [string]$WorktreeName = 'pr-doctor',
    [string]$LedgerPath = (Join-Path $env:LOCALAPPDATA 'aitriad\pr-doctor.json'),
    [string]$LogPath = (Join-Path $env:LOCALAPPDATA 'aitriad\pr-doctor.log'),
    [string]$WrapperLogPath = (Join-Path $env:LOCALAPPDATA 'aitriad\pr-doctor-wrapper.log'),
    [string]$StatePath = (Join-Path $env:LOCALAPPDATA 'aitriad\pr-doctor-alert-state.json'),
    [string]$LastRunPath = (Join-Path $env:LOCALAPPDATA 'aitriad\pr-doctor-last-run.json'),
    [string]$ChatUri = 'http://127.0.0.1:7420/api/mcp',
    [switch]$SendPings,
    [string]$ActClasses = '',
    [switch]$InitLedger,
    [switch]$NoAppToken
)
$ErrorActionPreference = 'Stop'
$repo = $Repo
$wt = Join-Path $repo (Join-Path '.worktrees' $WorktreeName)
$log = $WrapperLogPath
$sender = 'd6bbb177-724b-466d-8382-67dd16bb3bb9'   # DevOps Worker: the sender (chat refuses a send to yourself). Same pattern as installation-snapshot, shared-checkout-drift, stuck-pr-ping, worktree-sweep and the watchdog (t/1503#4 (8)).
$lead = 'cad2074a-520d-414b-a665-d505a9d24de5'     # DevOps Lead: the recipient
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
function Format-Body([string]$head, [string]$text) { $nl = [Environment]::NewLine; $fence = '`' * 3; return $head + $nl + $nl + $fence + 'text' + $nl + $text + $nl + $fence }
function Get-Hash([string]$t) { [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes($t))).Replace('-', '').Substring(0, 16).ToLowerInvariant() }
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
function Send-Alert([string]$key, [string]$body) {
    $prior = $null
    if (Test-Path -LiteralPath $StatePath) { try { $prior = (Get-Content -Raw -LiteralPath $StatePath | ConvertFrom-Json).key } catch { Log 'WARN: alert state unreadable; treating this alert as new' } }
    if ($prior -eq $key) { Log "already pinged for this state ($key)"; return $true }
    if (Send-Ping $body) { @{ key = $key } | ConvertTo-Json -Compress | Set-Content -LiteralPath $StatePath; return $true }
    return $false   # not recorded: the next run retries
}
function Clear-Alert { if (Test-Path -LiteralPath $StatePath) { Remove-Item -LiteralPath $StatePath -Force } }
function Write-LastRun([int]$code) { @{ at = (Get-Date).ToUniversalTime().ToString('o'); exit = $code } | ConvertTo-Json -Compress | Set-Content -LiteralPath $LastRunPath }
try {
    Log '--- start'
    # t/1396 guard: the worktree path must be its own git top level, checked before any other git call on it.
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
    foreach ($d in 'C:\Program Files\nodejs', 'C:\Program Files\GitHub CLI', 'C:\Program Files\Git\cmd') {
        if ((Test-Path $d) -and (($env:PATH -split ';') -notcontains $d)) { $env:PATH = "$d;$env:PATH" }
    }
    $node = Join-Path $wt 'operations\devops\pr-doctor-sweep.mjs'
    $nodeArgs = @($node, "--ledger=$LedgerPath", "--log=$LogPath")
    if ($SendPings) { $nodeArgs += '--send-pings' }
    if ($ActClasses) { $nodeArgs += "--act-classes=$ActClasses" }
    if ($InitLedger) { $nodeArgs += '--init-ledger' }
    $runNode = {
        param([string[]]$a)
        $o = @(& node @a 2>&1 | ForEach-Object { "$_" })
        [pscustomobject]@{ Out = $o; Code = $LASTEXITCODE }
    }
    $res = $null
    $ran = @{ node = $false }   # set once node has started inside the App-token block: a failure after that must NOT run the sweep a second time
    if (-not $NoAppToken) {
        try {
            $mod = Join-Path $wt 'operations\devops\AgentAppToken.psm1'
            if (-not (Test-Path -LiteralPath $mod)) { throw "AgentAppToken.psm1 not found in the worktree" }
            Import-Module $mod -Force
            $res = Invoke-AsAgentApp -Role reviewer -ScriptBlock {
                # GH_TOKEN is the App token inside this block. Copy it for node's reads and comments, then CLEAR it so the user's gh calls
                # (rerun) does not carry the App token. The value is never logged.
                $ran.node = $true
                $env:PR_DOCTOR_APP_TOKEN = $env:GH_TOKEN
                $env:GH_TOKEN = $null
                try { & $runNode (@($nodeArgs) + '--app-token-env=PR_DOCTOR_APP_TOKEN') } finally { $env:PR_DOCTOR_APP_TOKEN = $null }
            }
        } catch {
            Log "WARN: the reviewer-App token could not be used ($($_.Exception.Message.Split([char]10)[0])); running without it: reads and comments fall back to the user's gh."
            if ($ran.node) { throw }
        }
    }
    if (-not $res) { $res = & $runNode $nodeArgs }
    $res.Out | ForEach-Object { Log "sweep: $_" }
    $code = [int]$res.Code
    Log "node exit $code"
    Write-LastRun $code
    if ($code -eq 0) { Clear-Alert; Log 'clean: no alert'; exit 0 }
    $key = "node-exit-${code}:" + (Get-Hash (($res.Out | Where-Object { $_ -match '^(WARN|valve|.*mode=)' } | Select-Object -Last 5) -join '|'))
    $null = Send-Alert $key (Format-Body "PR doctor sweep (automated, t/1499) exited $code. See the PR doctor log." (($res.Out | Select-Object -Last 15) -join [Environment]::NewLine))
    exit 1
} catch {
    $msg = $_.Exception.Message
    Log "ERROR: $msg"
    try { Write-LastRun 1 } catch { }
    $null = Send-Alert ('wrapper-error:' + (Get-Hash $msg)) (Format-Body 'PR doctor wrapper ERROR (automated, t/1499): the run did not complete, so no PR was checked.' $msg)
    exit 1
}
