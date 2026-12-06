# t/9 (PI yes via TL p/12#265; TL p/12#244; Security p/278#9): the daily worktree sweep.
# Run by the Windows scheduled task "AITriad worktree sweep daily". Owner: DevOps Lead.
# REPORT-ONLY for the first 3 days: nothing is removed. Removal mode is turned on (drop --report-only
# below) only after the PI has reviewed the logs at <git common dir>\worktree-sweep\<date>.log.
# Runs from .worktrees\main-tools re-detached at origin/main, never the shared checkout. The script
# itself refuses (exit 1, nothing run) unless its running copy equals origin/main's.
# Pings the DevOps Lead over the local Interweave daemon when the sweep prints WARN lines or fails.
# Remove: schtasks /Delete /TN "AITriad worktree sweep daily" /F   then delete this file.
$ErrorActionPreference = 'Stop'
$repo = 'C:\Users\jsnov\repos\ai-triad-research'
$wt = Join-Path $repo '.worktrees\main-tools'
$log = Join-Path $env:LOCALAPPDATA 'aitriad\worktree-sweep.log'
$sender = 'd6bbb177-724b-466d-8382-67dd16bb3bb9' # DevOps Worker's id, as the drift task does: chat refuses a send to yourself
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
    Log '--- start'
    # t/1396: a .git entry alone proves nothing (an empty .git folder makes git walk UP to the repo above); git must say THIS dir is its own top level.
    if (Test-Path $wt) {
        $top = (& git -C $wt rev-parse --show-toplevel 2>$null | Out-String).Trim()
        $norm = { param([string]$p) [IO.Path]::GetFullPath($p).TrimEnd([IO.Path]::DirectorySeparatorChar, [IO.Path]::AltDirectorySeparatorChar) }
        if (-not $top -or (& $norm $top) -ine (& $norm $wt)) { throw "WARN-fatal: $wt is not a worktree (git says its top level is '$top'); refusing to run git there (it would act on the repo above it)" }
    }
    if (-not (Test-Path $wt)) { throw "worktree $wt is missing; not creating it from a scheduled task" }
    $dirty = (& git -C $wt status --porcelain 2>&1 | Out-String).Trim()
    if ($dirty) { throw "main-tools has local changes; not re-detaching over them: $dirty" }
    # git's own error lines go into the ping, not just the log (p/233#345: an exit 128 with no cause).
    $f = @(& git -C $wt fetch -q origin 2>&1 | ForEach-Object { "$_" })
    $f | ForEach-Object { Log "fetch: $_" }
    if ($LASTEXITCODE -ne 0) { throw ("git fetch failed (exit $LASTEXITCODE): " + (($f | Select-Object -Last 3) -join ' | ')) }
    $c = @(& git -C $wt checkout -q --detach origin/main 2>&1 | ForEach-Object { "$_" })
    $c | ForEach-Object { Log "checkout: $_" }
    if ($LASTEXITCODE -ne 0) { throw ("git checkout --detach origin/main failed (exit $LASTEXITCODE): " + (($c | Select-Object -Last 3) -join ' | ')) }
    Log ("at origin/main {0}" -f (& git -C $wt rev-parse --short HEAD))
    # run-worktree-sweep.mjs spawns `sh`. A scheduled task's PATH has Git\cmd only (git.exe), not
    # Git\bin (sh.exe): without this the sweep fails with "spawnSync sh ENOENT" (seen 2026-11-26T00:01Z).
    $gitBin = 'C:\Program Files\Git\bin'
    if (-not (Test-Path (Join-Path $gitBin 'sh.exe'))) { throw "sh.exe not found in $gitBin" }
    $env:PATH = "$gitBin;$env:PATH"
    Push-Location $wt
    try {
        $out = & node operations/devops/run-worktree-sweep.mjs --report-only 2>&1
        $code = $LASTEXITCODE
    } finally { Pop-Location }
    $out | ForEach-Object { Log "sweep: $_" }
    Log "exit $code"
    # Only real WARN lines ('<script>: WARN ...' or 'WARN <script>: ...'). A bare 'WARN' match counted the
    # summary line ('... 0 WARN ...'), so every clean run reported 1 WARN (p/233#344, #349).
    $warns = @($out | ForEach-Object { "$_" } | Where-Object { $_ -match '^(\S+: WARN\b|WARN\b)' })
    if ($code -ne 0) {
        Ping ("Worktree sweep (automated, t/9, report-only) did NOT run: exit $code. Nothing was removed.`n`n``````text`n" + (($out | Select-Object -Last 15) -join "`n") + "`n``````")
    } elseif ($warns.Count -gt 0) {
        Ping ("Worktree sweep (automated, t/9, report-only) ran with $($warns.Count) WARN line(s). Nothing was removed.`n`n``````text`n" + (($warns | Select-Object -First 20) -join "`n") + "`n``````")
    }
    exit $code
} catch {
    Log "ERROR: $($_.Exception.Message)"
    Ping "Worktree sweep (automated, t/9) wrapper error: $($_.Exception.Message). Nothing was removed."
    exit 1
}
