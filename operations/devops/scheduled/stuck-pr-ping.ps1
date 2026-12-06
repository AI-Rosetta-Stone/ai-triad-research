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
$repo = 'C:\Users\jsnov\repos\ai-triad-research'
$wt = Join-Path $repo '.worktrees\stuck-pr-ping'
$log = Join-Path $env:LOCALAPPDATA 'aitriad\stuck-pr-ping.log'
$sender = 'd6bbb177-724b-466d-8382-67dd16bb3bb9' # DevOps Worker
$lead = 'cad2074a-520d-414b-a665-d505a9d24de5'   # DevOps Lead
function Log([string]$m) { Add-Content -Path $log -Value ("{0} {1}" -f (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ'), $m) }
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
    # t/1396: a .git entry alone proves nothing (an empty .git folder makes git walk UP to the repo above); git must say THIS dir is its own top level.
    if (Test-Path $wt) {
        $top = (& git -C $wt rev-parse --show-toplevel 2>$null | Out-String).Trim()
        $norm = { param([string]$p) [IO.Path]::GetFullPath($p).TrimEnd([IO.Path]::DirectorySeparatorChar, [IO.Path]::AltDirectorySeparatorChar) }
        if (-not $top -or (& $norm $top) -ine (& $norm $wt)) { throw "WARN-fatal: $wt is not a worktree (git says its top level is '$top'); refusing to run git there (it would act on the repo above it)" }
    }
    if (-not (Test-Path $wt)) { throw "worktree $wt is missing; not creating it from a scheduled task (git worktree add --detach .worktrees/stuck-pr-ping origin/main)" }
    $dirty = (& git -C $wt status --porcelain 2>&1 | Out-String).Trim()
    if ($dirty) { throw "stuck-pr-ping worktree has local changes; not re-detaching over them: $dirty" }
    # git's own error lines go into the ping, not just the log (p/233#345: an exit 128 with no cause).
    $f = @(& git -C $wt fetch -q origin 2>&1 | ForEach-Object { "$_" })
    $f | ForEach-Object { Log "fetch: $_" }
    if ($LASTEXITCODE -ne 0) { throw ("git fetch failed (exit $LASTEXITCODE): " + (($f | Select-Object -Last 3) -join ' | ')) }
    $c = @(& git -C $wt checkout -q --detach origin/main 2>&1 | ForEach-Object { "$_" })
    $c | ForEach-Object { Log "checkout: $_" }
    if ($LASTEXITCODE -ne 0) { throw ("git checkout --detach origin/main failed (exit $LASTEXITCODE): " + (($c | Select-Object -Last 3) -join ' | ')) }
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
