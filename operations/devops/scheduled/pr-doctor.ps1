# t/1499 (PR doctor 3/3, design t/1495#2): the scheduled wrapper for the PR doctor sweep. Versioned here (t/1383 pattern); the Windows task
# "AITriad PR doctor" runs a copy in %LOCALAPPDATA%\aitriad (Install-ScheduledTaskScripts.ps1 puts it there). Every 30 minutes it runs
# `node operations/devops/pr-doctor-sweep.mjs` from its OWN detached origin/main worktree (.worktrees\pr-doctor, created if missing, re-detached every run,
# never the shared checkout). The t/1396 guard runs first: the worktree path must be its own git top level before any other git call on it.
#
# THE DEFAULT IS A DRY RUN: with no switch the sweep only logs what it WOULD do (pr-doctor-sweep.mjs's own default). Going live is a CHANGE OF THE TASK
# COMMAND LINE, made by the DevOps Lead on the TL's go, one class at a time:  -SendPings  (the ping classes, which include approved-green-not-queued: the doctor never enqueues, t/1611)  and/or  -ActClasses rerun (the only acting class; an old -ActClasses enqueue is ignored with a WARN).
# -InitLedger is for the very first run only (a missing ledger is otherwise untrusted: the sweep acts on nothing and pings).
# -ChaseStalled (t/2999, OFF by default) passes --chase-stalled: late-review chases and the daily stalled list. It sends only together with -SendPings, and
# adding it to the task command line needs its own go (DevOps Lead t/2999#59).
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
    [string]$DailyCap = '',
    [switch]$InitLedger,
    [switch]$ChaseStalled,
    [switch]$NoAppToken,
    [switch]$ForceToolsClone,   # t/2386: use the lean tools clone even with an explicit -Repo (the Pester test of the clone path; the task passes neither)
    [string]$StageTimeoutArg = '',   # t/2932: tests only; empty keeps the built-in git stage limit
    [string]$PreNodeArg = '',        # t/2932: tests only; empty keeps the built-in pre-node budget
    [string]$NodeLimitArg = ''       # t/2932: tests only; empty keeps the built-in node hard limit
)
$ErrorActionPreference = 'Stop'
# t/2385 step 1: start-of-run marker - a run that dies before its first real log line still leaves a trace.
# Null-safe (t/1593, CI test-powershell #6330): $env:LOCALAPPDATA is null on a Linux CI runner that dot-sources this script; skip the marker then, never throw.
if ($env:LOCALAPPDATA) {
    try {
        $t2385Dir = Join-Path $env:LOCALAPPDATA 'aitriad'
        if (-not (Test-Path $t2385Dir)) { New-Item -ItemType Directory -Path $t2385Dir -Force | Out-Null }
        Add-Content -Path (Join-Path $t2385Dir 'pr-doctor-wrapper.log') -Value ("{0} run start (t/2385)" -f (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ'))
    } catch { Write-Warning "t/2385: could not write the start-of-run marker for pr-doctor.ps1: $_" }
}
$repo = $Repo
$wt = Join-Path $repo (Join-Path '.worktrees' $WorktreeName)
# t/2386: the task fetches into, and adds its worktree from, the lean tools clone (ToolsClone.ps1), not the shared checkout. An explicit -Repo (the Pester test's temp repo) keeps the old behaviour.
. (Join-Path $PSScriptRoot 'ToolsClone.ps1')
$script:SharedRepo = $Repo
$script:UsingToolsClone = ($ForceToolsClone -or -not $PSBoundParameters.ContainsKey('Repo'))
if ($script:UsingToolsClone) { $script:ToolsPaths = Get-ToolsClonePaths -LocalAppData $env:LOCALAPPDATA -Name $WorktreeName; $repo = $script:ToolsPaths.Clone; $wt = $script:ToolsPaths.Worktree }
$log = $WrapperLogPath
$sender = 'd6bbb177-724b-466d-8382-67dd16bb3bb9'   # DevOps Worker: the sender (chat refuses a send to yourself). Same pattern as installation-snapshot, shared-checkout-drift, stuck-pr-ping, worktree-sweep and the watchdog (t/1503#4 (8)).
$lead = 'cad2074a-520d-414b-a665-d505a9d24de5'     # DevOps Lead: the recipient
function Log([string]$m) { Add-Content -Path $script:log -Value ("{0} {1}" -f (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ'), $m) }
# t/1753 (Lead p/233#894): the stages before the work are BOUNDED. A git call that stalls (12-09: runs that never reported, 5 to 10 min lost before node started, ended by the task's
# 20 min limit without a trace) is killed WITH its child processes after min(GitStageTimeoutSeconds, what is left of PreNodeBudgetSeconds), and the run STOPS with an ERROR and the failure ping;
# a timed-out fetch is NOT retried (retries stay for the quick 'cannot lock ref' and DNS failures). Every bounded call logs one 'stage' line with its elapsed seconds. The budgets are
# checked against the task's 1200 s limit by tests/ScheduledWrapperStages.Tests.ps1 (pre-node + node hard cap 930 s + margin 60 s <= 1200 s; was 180 + 930 + 60 = 1170, now 210 + 930 + 60 = 1200). Validated: a whole number in a range, else a throw, never a default.
$script:GitStageTimeoutSeconds = 120
# TEMPORARY STOPGAP (t/2876, TL ruling p/9#2323; REVERT BY: 180 once t/2871's underlying cause is fixed and verified; the revert is tracked in t/2876, not left to closing t/2871).
# 12-22 10:40 EST: the fetch succeeded in 105.8 s and the checkout (a writing stage, 60 s minimum) was then NOT STARTED with 54 s of the old 180 s left, so no PR was checked. 210 s is the most the task
# limit allows (1200 - 930 node cap - 60 margin). It keeps a 120 s fetch AND the 60 s writer minimum: 210 - 120 = 90 s, of which the guard and the two rev-parse stages use about 15 to 25 s. Not changed: the 120 s per-git limit, the 60 s writer minimum, the 60/day valve.
$script:PreNodeBudgetSeconds = 210
# t/2932: tests shorten the two limits through these (validated below like the constants); the scheduled task passes neither.
if ($StageTimeoutArg) { $script:GitStageTimeoutSeconds = $StageTimeoutArg }
if ($PreNodeArg) { $script:PreNodeBudgetSeconds = $PreNodeArg }
# t/2076: the stage, fetch, checkout and heal helpers the six wrappers share (installed next to this script). WrapperName is this wrapper's own: it names its git trace files.
$script:WrapperName = [IO.Path]::GetFileNameWithoutExtension($PSCommandPath)
try { . (Join-Path $PSScriptRoot 'WrapperStages.ps1') } catch { Log ('ERROR: WrapperStages.ps1 could not be loaded, the run stops: ' + $_.Exception.Message.Split([char]10)[0].TrimEnd()); exit 1 }
# t/1927 rule 3 (Security t/1927#2 (1)): the daily action cap is a WRAPPER ARGUMENT, validated here and again by the sweep (validateDailyCap, 1 to 100), never a code
# default raised silently. Empty means "not given": the sweep's own default applies. A value that is not a whole number from 1 to 100 stops the run before anything is read.
function Get-ValidDailyCap($Value) {
    if ($null -eq $Value -or "$Value" -eq '') { return $null }
    if ("$Value" -notmatch '^[0-9]{1,6}$' -or [int64]"$Value" -lt 1 -or [int64]"$Value" -gt 100) {
        throw ("  Goal:       run the PR doctor with a valid daily action cap`n  Problem:    -DailyCap must be a whole number from 1 to 100; got '{0}'. It is not replaced by a default.`n  Location:   operations/devops/scheduled/pr-doctor.ps1 (-DailyCap, t/1927; the sweep's validateDailyCap)`n  Next Steps: omit -DailyCap (the sweep default applies) or pass a whole number from 1 to 100; raising the ceiling needs Security." -f $Value)
    }
    return [int]"$Value"
}
$script:DailyCapValue = Get-ValidDailyCap $DailyCap
$script:GitStageTimeoutSeconds = Get-ValidSeconds 'git stage timeout' $script:GitStageTimeoutSeconds 5 300
$script:PreNodeBudgetSeconds = Get-ValidSeconds 'pre-node budget' $script:PreNodeBudgetSeconds 30 600
$script:TaskLimitSeconds = 1200      # the task's execution limit (PT20M)
$script:NodeHardLimitSeconds = 930   # 15 min 30 s: the sweep's 15 min budget plus 30 s
if ($NodeLimitArg) { $script:NodeHardLimitSeconds = $NodeLimitArg }
$script:NodeHardLimitSeconds = Get-ValidSeconds 'node hard limit' $script:NodeHardLimitSeconds 60 1100
$script:PreNodeClock = [Diagnostics.Stopwatch]::StartNew()
$script:StageTimes = [System.Collections.Generic.List[string]]::new()
. (Join-Path $PSScriptRoot 'ContainedProcess.ps1')
# t/2932 (TL t/2871#38): a fetch only updates the doctor's OWN code, so a fetch that times out or fails transiently no longer cancels the sweep: the run uses the last checkout that a SUCCESSFUL fetch
# recorded, if it is intact and at most 6 h old. Every read of PR state stays live. Anything else (auth, certificate, not a repo) stops the run, as does an unusable record.
# t/2971 (TL t/2871#61): the same holds when the fetch worked but the CHECKOUT failed, timed out or was not started (t/2939), after the checkout's own lock sweep and retry: the recorded commit must be HEAD and
# git status must be empty, untracked files included, else no sweep. The budgets are unchanged, so a checkout that spent the pre-node budget normally ends here with a refusal.
# t/2871#38 also stops the fetch trace (t/2128) for the doctor: it runs this untraced runner. The copied fetch functions above are unchanged.
function Invoke-DoctorFetch {
    param([string]$Dir)
    # an INHERITED GIT_TRACE* (or GIT_CURL_VERBOSE) would be passed to the child: clear them for this call only, then put them back.
    $saved = @{}
    foreach ($v in @(Get-ChildItem Env: | Where-Object { $_.Name -like 'GIT_TRACE*' -or $_.Name -eq 'GIT_CURL_VERBOSE' })) { $saved[$v.Name] = $v.Value; [Environment]::SetEnvironmentVariable($v.Name, $null) }
    try { $script:LastFetch = Invoke-GitBounded -Dir $Dir -GitArgs @('-c', 'http.lowSpeedLimit=1000', '-c', 'http.lowSpeedTime=20', '-c', 'gc.auto=0', '-c', 'maintenance.auto=false', 'fetch', '-q', 'origin', 'main') -Stage 'git fetch' }
    finally { foreach ($n in $saved.Keys) { [Environment]::SetEnvironmentVariable($n, $saved[$n]) } }
    return $script:LastFetch
}
# Transient = the retried errors of Invoke-GitFetchRetry (pinned equal by a test) plus connection-level and server 5xx failures.
$script:RetriedFetchPattern = 'cannot lock ref|Could not resolve host|Temporary failure in name resolution|Unable to create ''[^'']+\.lock'': File exists|Operation too slow'
$script:TransientFetchPattern = $script:RetriedFetchPattern + '|Failed to connect|Connection (timed out|was reset|reset by peer|refused)|Recv failure|returned error: (5\d\d|429)|early EOF|unexpected disconnect|SSL_ERROR_SYSCALL|HTTP/2 stream \d+ was not closed cleanly|remote end hung up|failed to receive handshake|Empty reply from server'
# A failure that says one of these stops the run even when the same output also carries a transient message (a hang-up often follows an auth error).
$script:StopFetchPattern = 'Authentication failed|could not read (Username|Password)|returned error: 40[13]|SSL certificate|certificate problem|Repository not found|not a git repository'
# Returns @{ Ok; Why }: Ok = the fetch worked; otherwise Why is the transient reason. A failure that is not transient throws.
function Get-DoctorFetchOutcome {
    param([string]$Dir)
    $script:LastFetch = $null
    # a retry wait never runs past the pre-node budget in force (reduced while a last-good copy exists): the time held back for the fallback stays held back.
    $wait = { param($s) Start-Sleep -Seconds ([Math]::Max(0, [Math]::Min($s, [Math]::Floor($script:PreNodeBudgetSeconds - $script:PreNodeClock.Elapsed.TotalSeconds)))) }
    # t/2932#10: EVERY attempt is checked for a stopping message before the retry can discard it; a later temporary error cannot override it.
    $run = {
        param($d)
        $a = Invoke-DoctorFetch -Dir $d
        $said = (@($a.Out) -join ' ')
        if (($a.Code -ne 0 -or $a.TimedOut) -and $said -match $script:StopFetchPattern) {
            $script:LastFetch = $null   # so the timeout arm below cannot turn this into a fallback
            throw ('ERROR: git fetch failed and the failure is not transient (exit {0}): {1}; the run stops here so older code does not run as if it were current' -f $a.Code, ((@($a.Out) | Select-Object -Last 3) -join ' | '))
        }
        $a
    }
    try { $r = Invoke-GitFetchRetry -Dir $Dir -Runner $run -Sleep $wait }
    catch {
        if ($script:LastFetch -and $script:LastFetch.TimedOut) { return @{ Ok = $false; Why = $_.Exception.Message } }
        throw
    }
    @($r.Out) | ForEach-Object { Log "fetch: $_" }
    if ($r.Code -eq 0) { return @{ Ok = $true; Why = '' } }
    $text = (@($r.Out) -join ' ')
    if ($text -match $script:TransientFetchPattern) { return @{ Ok = $false; Why = ('git fetch failed (exit {0}): {1}' -f $r.Code, $text.Substring(0, [Math]::Min(200, $text.Length))) } }
    throw ('ERROR: git fetch failed and the failure is not transient (exit {0}): {1}; the run stops here so older code does not run as if it were current' -f $r.Code, ((@($r.Out) | Select-Object -Last 3) -join ' | '))
}
# The record is the provenance of the fallback: the commit and the time of the last successful fetch AND checkout (never a file date).
function Save-LastGood {
    param([string]$Dir, [string]$Path)
    $h = Invoke-GitBounded -Dir $Dir -GitArgs @('rev-parse', 'HEAD') -Stage 'record rev-parse'
    $head = [string](@($h.Out) | Select-Object -First 1)
    if ($h.Code -ne 0 -or $head -notmatch '^[0-9a-f]{40}$') { Log ('WARN: the last-good record was NOT updated (rev-parse HEAD exit {0}); a later fetch failure falls back only to the older record, while it is under 6 h old' -f $h.Code); return }
    try { @{ head = $head; at = (Get-Date).ToUniversalTime().ToString('o') } | ConvertTo-Json -Compress | Set-Content -LiteralPath $Path }
    catch { Log ('WARN: the last-good record was NOT written ({0}); a later fetch failure falls back only to an older record, while it is under 6 h old' -f $_.Exception.Message.Split([char]10)[0]) }
}
# t/2971#9: every lock file a writer of THIS checkout could hold, by the stale-lock sweep's own listing: its git directory, plus the common directory and refs (other worktrees' directories excepted).
# Any one of them refuses the copy, whatever its age or size: what is safe to remove is the sweep's decision, never this check's.
function Get-WorktreeLocks {
    param([string]$Dir)
    . (Join-Path $PSScriptRoot 'Clear-StaleGitLocks.ps1')
    $d = Get-StaleLockGitDirs $Dir
    if (-not $d) { throw 'the git directories of the worktree cannot be read' }
    @(Get-StaleLockCandidates -GitDir $d.GitDir -Common $d.Common -Strict | ForEach-Object { $_.FullName })
}
# Returns @{ Head; AgeMinutes } for a checkout that may run, else throws naming why it may not.
function Get-LastGoodCheckout {
    param([string]$Dir, [string]$Path, [datetime]$Now = [datetime]::UtcNow, [double]$MaxAgeHours = 6)
    $refuse = { param([string]$why) throw ('ERROR: the last good checkout is not used: ' + $why) }
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { & $refuse 'there is no record of a successful update' }
    try {
        $rec = Get-Content -Raw -LiteralPath $Path | ConvertFrom-Json
        $at = if ($rec.at -is [datetime]) { $rec.at.ToUniversalTime() } else { [datetime]::Parse([string]$rec.at, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::RoundtripKind).ToUniversalTime() }
        $head = [string]$rec.head
    } catch { & $refuse ('its record cannot be read (' + $_.Exception.Message.Split([char]10)[0] + ')') }
    if ($head -notmatch '^[0-9a-f]{40}$') { & $refuse 'its record holds no commit id' }
    $age = $Now.ToUniversalTime() - $at
    if ($age.TotalSeconds -lt 0) { & $refuse ('its record is dated in the future ({0:o})' -f $at) }
    if ($age.TotalHours -gt $MaxAgeHours) { & $refuse ('its last successful update was {0:N1} h ago ({1}), over {2} h' -f $age.TotalHours, $head.Substring(0, 9), $MaxAgeHours) }
    $gitDir = Get-WorktreeGitDir $Dir
    if (-not $gitDir -or -not (Test-Path -LiteralPath $gitDir -PathType Container)) { & $refuse 'it is not a linked worktree' }
    try { $locks = @(Get-WorktreeLocks $Dir) } catch { & $refuse ('its lock files cannot be checked (' + $_.Exception.Message.Split([char]10)[0] + ')') }
    if ($locks.Count) { & $refuse ('damaged: a lock file is present, so a writer may be active or a checkout half applied ({0})' -f (($locks | Select-Object -First 3) -join ' | ')) }
    $h = Invoke-GitBounded -Dir $Dir -GitArgs @('rev-parse', 'HEAD') -Stage 'fallback rev-parse'
    # t/2871: a check that ran out of time says nothing about the copy, so it is refused as unchecked, never as damaged.
    if ($h.TimedOut) { & $refuse ('it could not be checked: rev-parse HEAD did not finish in the time left (exit {0})' -f $h.Code) }
    if ($h.Code -ne 0) { & $refuse ('damaged: rev-parse HEAD failed (exit {0})' -f $h.Code) }
    if ([string](@($h.Out) | Select-Object -First 1) -cne $head) { & $refuse ('its HEAD is not the recorded commit {0}' -f $head.Substring(0, 9)) }
    $st = Invoke-GitBounded -Dir $Dir -GitArgs @('status', '--porcelain', '--untracked-files=normal') -Stage 'fallback status'
    if ($st.TimedOut) { & $refuse ('it could not be checked: git status did not finish in the time left (exit {0})' -f $st.Code) }
    if ($st.Code -ne 0) { & $refuse ('damaged: git status failed (exit {0})' -f $st.Code) }
    $dirty = @(@($st.Out) | Where-Object { $_ })
    if ($dirty.Count) { & $refuse ('damaged: {0} file(s) differ from {1} or are untracked ({2})' -f $dirty.Count, $head.Substring(0, 9), (($dirty | Select-Object -First 3) -join ' | ')) }
    @{ Head = $head; AgeMinutes = [int][Math]::Max(0, [Math]::Floor($age.TotalMinutes)) }
}
# The sweep must still get its whole hard limit inside the task's limit, with 60 s to spare.
function Assert-TimeForNode {
    param([double]$ElapsedSeconds)
    $room = $script:TaskLimitSeconds - $script:NodeHardLimitSeconds - 60
    if ($ElapsedSeconds -gt $room) { throw ('ERROR: the last good checkout is not used: {0:N0} s have passed and the sweep needs its {1} s limit inside the task''s {2} s (at most {3} s may pass first)' -f $ElapsedSeconds, $script:NodeHardLimitSeconds, $script:TaskLimitSeconds, $room) }
}
function Get-StaleStreak([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path)) { return 0 }
    try { return [int](Get-Content -Raw -LiteralPath $Path | ConvertFrom-Json).staleStreak } catch { Log 'WARN: the last-run record is unreadable; the old-code count restarts at 0'; return 0 }
}
# t/1831: the token stage says what happened. A mint that THROWS is already a WARN with a fallback (below); a mint that returns an EMPTY token without throwing would otherwise make node
# start without the App token and read as the user (summary 'reads=user') with nothing in this log saying why. The value is never logged.
function Get-AppTokenStage {
    param([string]$Token, [double]$Seconds)
    if ([string]::IsNullOrEmpty($Token)) { return ('WARN: the reviewer-App token is EMPTY after Invoke-AsAgentApp (no error was raised, {0:N1} s); node is started without it and reads as the user (reads=user), not as the App' -f $Seconds) }
    return ('stage app token: minted in {0:N1} s (the value is never logged)' -f $Seconds)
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
# t/2932: a run on old code is recorded as such, never as clean. The count grows with each such completion, restarts only on a completion with current code, and is kept by a run that failed.
function Write-LastRun([int]$code, [switch]$Failed) {
    $rec = [ordered]@{ at = (Get-Date).ToUniversalTime().ToString('o'); exit = $code }
    $prior = Get-StaleStreak $LastRunPath
    if ($Failed) { $rec.staleStreak = $prior }
    elseif ($script:OldCode) { $rec.staleStreak = $prior + 1; $rec.oldCode = @{ head = $script:OldCode.Head; ageMinutes = $script:OldCode.AgeMinutes } }
    else { $rec.staleStreak = 0 }
    $rec | ConvertTo-Json -Compress | Set-Content -LiteralPath $LastRunPath
}
$script:OldCode = $null
$LastGoodPath = Join-Path (Split-Path -Parent $LastRunPath) 'pr-doctor-last-good.json'
try {
    Log '--- start'
    # t/2386: a missing, corrupt or stale-locked tools clone is re-cloned ONCE here with a WARN naming why; a failed re-clone throws (the ERROR path below). The clone is MADE by the installer, not by a tick.
    if ($script:UsingToolsClone) {
        $tcGit = { param($d, $a) Invoke-GitBounded -Dir $d -GitArgs $a -Stage ('tools clone ' + $a[0]) }
        $null = Initialize-ToolsClone -Paths $script:ToolsPaths -Url { Get-ToolsCloneUrl -SharedRepo $script:SharedRepo -Git $tcGit -LogSink { param($m) Log $m } } -Git $tcGit -LogSink { param($m) Log $m } -Heal
    }
    # t/1396 guard: the worktree path must be its own git top level, checked before any other git call on it.
    if (Test-Path $wt) { Assert-WorktreeIsOwnTopLevel $wt }
    if (-not (Test-Path $wt)) {
        $first = Get-DoctorFetchOutcome $repo   # no checkout exists yet, so there is nothing to fall back to
        if (-not $first.Ok) { throw ('ERROR: the first fetch failed and there is no checkout to run: ' + $first.Why) }
        $wa = Invoke-GitBounded -Dir $repo -GitArgs @('worktree', 'add', '-q', '--detach', $wt, 'origin/main') -Stage 'worktree add'
        @($wa.Out) | ForEach-Object { Log "worktree: $_" }
        Assert-NotTimedOut $wa 'git worktree add'
    }
    # t/2932: while a record exists, part of the pre-node budget is held back from the fetch so the fallback checks still fit.
    # t/2871: 75 s, not 45: on 12-24 07:10 EST a loaded PC spent 25.6 s on the fallback rev-parse and left git status 3 s. At most 36% of the budget, so it is 75 s of the real 210 s and a test budget stays usable. This lowers the pre-node deadline while the fetch runs (135 s of 210); it is not the fetch timeout: each git stage is still capped at 120 s, less what earlier stages used.
    $budget = $script:PreNodeBudgetSeconds
    if (Test-Path -LiteralPath $LastGoodPath) { $script:PreNodeBudgetSeconds = [Math]::Max(1, $budget - [Math]::Min(75, [Math]::Floor($budget * 0.36))) }
    if ($script:PreNodeBudgetSeconds -ne $budget) { Log ('fetch budget: {0} s of the {1} s pre-node budget; the rest is held back for the fallback checks' -f $script:PreNodeBudgetSeconds, $budget) }
    try { $fetched = Get-DoctorFetchOutcome $wt } finally { $script:PreNodeBudgetSeconds = $budget }
    $updateFailure = ''
    if ($fetched.Ok) {
        try {
            Invoke-WorktreeCheckout $wt
            Log ('stage pre-node: done {0:N1} s after the wrapper started' -f $script:PreNodeClock.Elapsed.TotalSeconds)
        } catch { $updateFailure = 'the checkout failed: ' + $_.Exception.Message }
    } else { $updateFailure = $fetched.Why }
    if (-not $updateFailure) {
        Save-LastGood -Dir $wt -Path $LastGoodPath
    } else {
        Log ('WARN: ' + $updateFailure)
        try { $script:OldCode = Get-LastGoodCheckout -Dir $wt -Path $LastGoodPath }
        catch { throw ($_.Exception.Message + '; after: ' + $updateFailure) }
        Log ('WARN: running the sweep on OLD CODE: commit {0}, last updated {1} min ago (the fetch or checkout failed; PR state is still read live)' -f $script:OldCode.Head, $script:OldCode.AgeMinutes)
        Log ('stage pre-node: done {0:N1} s after the wrapper started' -f $script:PreNodeClock.Elapsed.TotalSeconds)
    }
    foreach ($d in 'C:\Program Files\nodejs', 'C:\Program Files\GitHub CLI', 'C:\Program Files\Git\cmd') {
        if ((Test-Path $d) -and (($env:PATH -split ';') -notcontains $d)) { $env:PATH = "$d;$env:PATH" }
    }
    $node = Join-Path $wt 'operations\devops\pr-doctor-sweep.mjs'
    $nodeArgs = @($node, "--ledger=$LedgerPath", "--log=$LogPath")
    if ($SendPings) { $nodeArgs += '--send-pings' }
    if ($ActClasses) { $nodeArgs += "--act-classes=$ActClasses" }
    if ($InitLedger) { $nodeArgs += '--init-ledger' }
    if ($ChaseStalled) { $nodeArgs += '--chase-stalled' }
    if ($null -ne $script:DailyCapValue) { $nodeArgs += "--max-actions-per-day=$($script:DailyCapValue)" }
    # t/1753: node runs under a HARD cap that kills its whole process tree. Its own run budget (15 min, #6487) is the normal end; this is the backstop for a stall that budget cannot see.
    $runNode = {
        param([string[]]$a)
        # t/2932: checked HERE, at the start of node on both the App-token and the plain path, so a slow token mint counts.
        if ($script:OldCode) { Assert-TimeForNode $script:PreNodeClock.Elapsed.TotalSeconds }
        $r = Invoke-BoundedProcess -File 'node' -ArgumentList $a -TimeoutSeconds $script:NodeHardLimitSeconds -Stage 'node'
        if ($r.TimedOut) { Log ('ERROR: node ran past its hard limit of {0} s and was killed with its child processes (the sweep budget is 15 min)' -f $script:NodeHardLimitSeconds); Log (Get-StallSnapshot) }
        $r
    }
    $res = $null
    $ran = @{ node = $false }   # set once node has started inside the App-token block: a failure after that must NOT run the sweep a second time
    if (-not $NoAppToken) {
        try {
            $mod = Join-Path $wt 'operations\devops\AgentAppToken.psm1'
            if (-not (Test-Path -LiteralPath $mod)) { throw "AgentAppToken.psm1 not found in the worktree" }
            Import-Module $mod -Force
            $tokenClock = [Diagnostics.Stopwatch]::StartNew()
            $res = Invoke-AsAgentApp -Role reviewer -ScriptBlock {
                Log (Get-AppTokenStage -Token $env:GH_TOKEN -Seconds $tokenClock.Elapsed.TotalSeconds)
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
    Write-LastRun $code -Failed:($code -ne 0)
    if ($code -eq 0 -and $script:OldCode) {
        $streak = Get-StaleStreak $LastRunPath
        Log ('completed on OLD CODE ({0}, {1} min old), {2} in a row: not a clean run' -f $script:OldCode.Head.Substring(0, 9), $script:OldCode.AgeMinutes, $streak)
        if ($streak -ge 3) { $null = Send-Alert 'old-code-streak' (Format-Body 'PR doctor (automated, t/2932): three or more runs in a row completed on OLD CODE because the fetch or the checkout failed.' ('commit {0}, last updated {1} min ago; the run refuses once that is over 6 h. Last update failure: {2}' -f $script:OldCode.Head, $script:OldCode.AgeMinutes, $updateFailure)) }
        else { Clear-Alert }
        exit 0
    }
    if ($code -eq 0) { Clear-Alert; Log 'clean: no alert'; exit 0 }
    $key = "node-exit-${code}:" + (Get-Hash (($res.Out | Where-Object { $_ -match '^(WARN|valve|.*mode=)' } | Select-Object -Last 5) -join '|'))
    $null = Send-Alert $key (Format-Body "PR doctor sweep (automated, t/1499) exited $code. See the PR doctor log." (($res.Out | Select-Object -Last 15) -join [Environment]::NewLine))
    exit 1
} catch {
    $msg = $_.Exception.Message
    Log "ERROR: $msg"
    try { Write-LastRun 1 -Failed } catch { Log ('WARN: the last-run record could not be written: ' + $_.Exception.Message.Split([char]10)[0]) }
    $null = Send-Alert ('wrapper-error:' + (Get-Hash $msg)) (Format-Body 'PR doctor wrapper ERROR (automated, t/1499): the run did not complete, so no PR was checked.' $msg)
    exit 1
}
