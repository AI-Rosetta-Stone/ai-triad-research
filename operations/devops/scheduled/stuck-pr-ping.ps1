# t/535: the twice-daily stuck-PR ping (Lead p/233#34, #376). REGISTERED 2026-11-30 on the PI's yes (TL p/9#972) as the scheduled task
# "AITriad stuck-PR ping" (06:05 and 18:05 local). Remove with: schtasks /Delete /TN "AITriad stuck-PR ping" /F
# Owner: DevOps Lead. Sender: the DevOps Worker's id, as the sweep does (chat refuses a send to yourself).
#
# Runs operations/devops/stuck-pr-ping.mjs --send from ITS OWN detached worktree (.worktrees\stuck-pr-ping), re-detached at origin/main on every run,
# never main-tools (the Lead's enqueues and the sweep re-detach that one) and never the shared checkout. The script reads the stuck-pr-alert-* labels and
# alert comments through gh (the signed-in user's keyring; the task must run as that user, only when logged on) and sends through the local Interweave
# daemon at 127.0.0.1:7420. Its ledger is %LOCALAPPDATA%\aitriad\stuck-pr-pings.json (once per PR, head and blocker; a failed send is not recorded, so the next run retries).
# Pings the DevOps Lead only when THIS wrapper fails or the script prints WARN lines; the owners' pings are the script's own.
# Manual check without sending:  pwsh -NoProfile -File "$env:LOCALAPPDATA\aitriad\stuck-pr-ping.ps1" -DryRun
param([switch]$DryRun)
$ErrorActionPreference = 'Stop'
# t/2385 step 1: start-of-run marker - a run that dies before its first real log line still leaves a trace.
# Null-safe (t/1593, CI test-powershell #6330): $env:LOCALAPPDATA is null on a Linux CI runner that dot-sources this script; skip the marker then, never throw.
if ($env:LOCALAPPDATA) {
    try {
        $t2385Dir = Join-Path $env:LOCALAPPDATA 'aitriad'
        if (-not (Test-Path $t2385Dir)) { New-Item -ItemType Directory -Path $t2385Dir -Force | Out-Null }
        Add-Content -Path (Join-Path $t2385Dir 'stuck-pr-ping.log') -Value ("{0} run start (t/2385)" -f (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ'))
    } catch { Write-Warning "t/2385: could not write the start-of-run marker for stuck-pr-ping.ps1: $_" }
}
$repo = 'C:\Users\jsnov\repos\ai-triad-research'
$wt = Join-Path $repo '.worktrees\stuck-pr-ping'
# t/2386: the task fetches into, and adds its worktree from, the lean tools clone (ToolsClone.ps1), not the shared checkout ($repo above stays the shared one: the clone's URL is read from it).
. (Join-Path $PSScriptRoot 'ToolsClone.ps1')
$script:SharedRepo = $repo
$script:ToolsPaths = Get-ToolsClonePaths -LocalAppData $env:LOCALAPPDATA -Name 'stuck-pr-ping'; $repo = $script:ToolsPaths.Clone; $wt = $script:ToolsPaths.Worktree
$log = Join-Path $env:LOCALAPPDATA 'aitriad\stuck-pr-ping.log'
$sender = 'd6bbb177-724b-466d-8382-67dd16bb3bb9' # DevOps Worker
$lead = 'cad2074a-520d-414b-a665-d505a9d24de5'   # DevOps Lead
function Log([string]$m) { Add-Content -Path $script:log -Value ("{0} {1}" -f (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ'), $m) }
# t/1753 (Lead p/233#894): the stages before the work are BOUNDED. A git call that stalls (12-09: runs that never reported, 5 to 10 min lost before node started, ended by the task's
# 20 min limit without a trace) is killed WITH its child processes after min(GitStageTimeoutSeconds, what is left of PreNodeBudgetSeconds), and the run STOPS with an ERROR and the failure ping;
# a timed-out fetch is NOT retried (retries stay for the quick 'cannot lock ref' and DNS failures). Every bounded call logs one 'stage' line with its elapsed seconds. The budgets are
# checked against the task's 1200 s limit by tests/ScheduledWrapperStages.Tests.ps1 (pre-node 180 s + node hard cap 930 s + margin 60 s = 1170 s). Validated: a whole number in a range, else a throw, never a default.
$script:GitStageTimeoutSeconds = 120
$script:PreNodeBudgetSeconds = 180
# t/2076: the stage, fetch, checkout and heal helpers the six wrappers share (installed next to this script). WrapperName is this wrapper's own: it names its git trace files.
$script:WrapperName = [IO.Path]::GetFileNameWithoutExtension($PSCommandPath)
try { . (Join-Path $PSScriptRoot 'WrapperStages.ps1') } catch { Log ('ERROR: WrapperStages.ps1 could not be loaded, the run stops: ' + $_.Exception.Message.Split([char]10)[0].TrimEnd()); exit 1 }
$script:GitStageTimeoutSeconds = Get-ValidSeconds 'git stage timeout' $script:GitStageTimeoutSeconds 5 300
$script:PreNodeBudgetSeconds = Get-ValidSeconds 'pre-node budget' $script:PreNodeBudgetSeconds 30 600
$script:PreNodeClock = [Diagnostics.Stopwatch]::StartNew()
$script:StageTimes = [System.Collections.Generic.List[string]]::new()
. (Join-Path $PSScriptRoot 'ContainedProcess.ps1')
# t/1772: the dirty check before the fetch (bounded; a function so it is tested). Returns git's porcelain output, trimmed: empty means clean. A timeout stops the run naming the status read.
function Get-WorktreeDirtyText {
    param([string]$Dir, [scriptblock]$Runner = { param($d, $a) Invoke-GitBounded -Dir $d -GitArgs $a -Stage 'status' })
    $sr = & $Runner $Dir @('status', '--porcelain')
    Assert-NotTimedOut $sr 'git status --porcelain'
    return (@($sr.Out) -join [Environment]::NewLine).Trim()
}
function Ping([string]$body) {
    try {
        $a = @{ sender = $sender; to = $lead; body = $body } | ConvertTo-Json -Compress
        $rpc = @{ jsonrpc = '2.0'; id = 1; method = 'tools/call'; params = @{ name = 'app_run'; arguments = @{ app = 'chat'; command = 'send'; args = @($a) } } } | ConvertTo-Json -Depth 6 -Compress
        $resp = Invoke-RestMethod -Uri 'http://127.0.0.1:7420/api/mcp' -Method Post -ContentType 'application/json' -Headers @{ Accept = 'application/json, text/event-stream' } -Body $rpc
        $out = $resp.result.structuredContent.result.stdout
        if ($out -and $out -match '"ping"') { Log "pinged: $out" } else { Log "WARN: ping not confirmed: $out" }
    } catch { Log "WARN: ping failed: $($_.Exception.Message)" }
}
try {
    Log ('--- start' + $(if ($DryRun) { ' (dry run: nothing is sent)' } else { '' }))
    # t/2386: a missing, corrupt or stale-locked tools clone is re-cloned ONCE here with a WARN naming why; a failed re-clone throws (the ERROR path below). The clone is MADE by the installer, not by a tick.
    $tcGit = { param($d, $a) Invoke-GitBounded -Dir $d -GitArgs $a -Stage ('tools clone ' + $a[0]) }
    $null = Initialize-ToolsClone -Paths $script:ToolsPaths -Url { Get-ToolsCloneUrl -SharedRepo $script:SharedRepo -Git $tcGit -LogSink { param($m) Log $m } } -Git $tcGit -LogSink { param($m) Log $m } -Heal
    # t/1396: a .git entry alone proves nothing (an empty .git folder makes git walk UP to the repo above); git must say THIS dir is its own top level.
    if (Test-Path $wt) { Assert-WorktreeIsOwnTopLevel $wt }
    if (-not (Test-Path $wt)) { throw "worktree $wt is missing; not creating it from a scheduled task (git worktree add --detach .worktrees/stuck-pr-ping origin/main)" }
    $dirty = Get-WorktreeDirtyText $wt
    if ($dirty) { throw "stuck-pr-ping worktree has local changes; not re-detaching over them: $dirty" }
    # git's own error lines go into the ping, not just the log (p/233#345: an exit 128 with no cause).
    $fr = Invoke-GitFetchRetry $wt
    $f = @($fr.Out)
    $f | ForEach-Object { Log "fetch: $_" }
    if ($fr.Code -ne 0) { throw ("git fetch failed (exit $($fr.Code)): " + (($f | Select-Object -Last 3) -join ' | ')) }
    Invoke-WorktreeCheckout $wt
    Log ('stage pre-node: done {0:N1} s after the wrapper started' -f $script:PreNodeClock.Elapsed.TotalSeconds)
    Log ("at origin/main {0}" -f (& git -C $wt rev-parse --short HEAD))
    # A scheduled task's PATH may lack these. The script needs node, gh, pwsh (Get-StuckPRAlerts.ps1) and git.
    foreach ($d in 'C:\Program Files\nodejs', 'C:\Program Files\GitHub CLI', 'C:\Program Files\PowerShell\7', 'C:\Program Files\Git\cmd') {
        if (-not (Test-Path $d)) { throw "expected tool folder $d is missing" }
        if (($env:PATH -split ';') -notcontains $d) { $env:PATH = "$d;$env:PATH" }
    }
    $auth = @(& gh auth status 2>&1 | ForEach-Object { "$_" })
    if ($LASTEXITCODE -ne 0) { throw ("gh is not signed in for this user: " + (($auth | Select-Object -First 2) -join ' | ')) }
    $nodeArgs = @('operations/devops/stuck-pr-ping.mjs')
    if (-not $DryRun) { $nodeArgs += '--send' }
    Push-Location $wt
    try {
        $out = & node @nodeArgs 2>&1
        $code = $LASTEXITCODE
    } finally { Pop-Location }
    $out | ForEach-Object { Log "ping: $_" }
    Log "exit $code"
    # Only the script's own WARN lines ('WARN: ...'); the owners' messages are printed only in a dry run.
    $warns = @($out | ForEach-Object { "$_" } | Where-Object { $_ -match '^(WARN\b|\S+: WARN\b)' })
    if ($code -ne 0) {
        Ping ("Stuck-PR ping (automated, t/535) did NOT finish cleanly: exit $code. Unsent messages are retried on the next run.`n`n``````text`n" + (($out | Select-Object -Last 15) -join "`n") + "`n``````")
    } elseif ($warns.Count -gt 0) {
        Ping ("Stuck-PR ping (automated, t/535) ran with $($warns.Count) WARN line(s).`n`n``````text`n" + (($warns | Select-Object -First 20) -join "`n") + "`n``````")
    }
    exit $code
} catch {
    Log "ERROR: $($_.Exception.Message)"
    Ping "Stuck-PR ping (automated, t/535) wrapper error: $($_.Exception.Message). Nothing was sent by this run."
    exit 1
}
# REGISTER (only after the go; twice a day, as the user, only when logged on):
#   schtasks /Create /TN "AITriad stuck-PR ping" /SC DAILY /ST 06:05 /RI 720 /DU 24:00 /TR "pwsh.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File \"C:\Users\jsnov\AppData\Local\aitriad\stuck-pr-ping.ps1\"" /F
# REMOVE:  schtasks /Delete /TN "AITriad stuck-PR ping" /F   then delete this file and the .worktrees\stuck-pr-ping worktree.
