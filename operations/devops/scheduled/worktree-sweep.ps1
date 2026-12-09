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
    $fr = Invoke-GitFetchRetry $wt
    $f = @($fr.Out)
    $f | ForEach-Object { Log "fetch: $_" }
    if ($fr.Code -ne 0) { throw ("git fetch failed (exit $($fr.Code)): " + (($f | Select-Object -Last 3) -join ' | ')) }
    Invoke-WorktreeCheckout $wt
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
