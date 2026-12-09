# t/564 (PI-approved via TL p/9#546): the 12:00Z / 18:00Z team PR-budget report.
# Run by the Windows scheduled tasks "AITriad PR budget report 1200Z" and "... 1800Z".
# Read-only on GitHub; sends Interweave chat pings only (to the Tech Lead and affected PR owners).
# Runs from a detached worktree fast-forwarded to origin/main, never the shared checkout.
# Remove: schtasks /Delete /TN "AITriad PR budget report 1200Z" /F
#         schtasks /Delete /TN "AITriad PR budget report 1800Z" /F
#         then delete this file and the worktree: git -C <repo> worktree remove --force .worktrees/budget-report
$ErrorActionPreference = 'Stop'
$repo = 'C:\Users\jsnov\repos\ai-triad-research'
$wt = Join-Path $repo '.worktrees\budget-report'
$log = Join-Path $env:LOCALAPPDATA 'aitriad\pr-budget-report.log'
$sender = 'cad2074a-520d-414b-a665-d505a9d24de5'   # DevOps Lead
$tl = 'ad4e628f-977f-474e-ae78-f0600f1b1066'       # Tech Lead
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
try {
    Log '--- start'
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
    & git -C $wt checkout -q --detach origin/main 2>&1 | ForEach-Object { Log "checkout: $_" }
    Log ("at origin/main {0}" -f (& git -C $wt rev-parse --short HEAD))
    Push-Location $wt
    try {
        $out = & node operations/devops/pr-budget-report.mjs --send --sender $sender --tl $tl 2>&1
        $code = $LASTEXITCODE
    } finally { Pop-Location }
    $out | ForEach-Object { Log "report: $_" }
    Log "exit $code"
    exit $code
} catch {
    Log "ERROR: $($_.Exception.Message)"
    exit 1
}
