# t/2386 (t/2165 design #27, Lead GO p/233#1642): a lean clone for the scheduled wrappers that only need the TOOL scripts at origin/main
# (pr-doctor, stuck-pr-ping, pr-budget-report). They used the SHARED checkout (about 8,900 refs, the busiest repo on the machine) for two things, `git fetch origin main` and the host of
# `git worktree add`; the fetch's connectivity check scales with the ref count and the machine's load (68.9 s at 19:01Z, 131 s at 22:19Z). Here: ONE single-branch, no-tags, blobless, no-checkout clone,
# %LOCALAPPDATA%\aitriad\tools-clone, and one linked worktree per wrapper under %LOCALAPPDATA%\aitriad\tools\<name> (a shared working tree would let two ticks check out over each other).
# shared-checkout-drift is NOT changed: it measures and fast-forwards the shared checkout itself.
#
# WHO MAKES THE CLONE: Install-ScheduledTaskScripts.ps1, once, with its time logged (Initialize-ToolsClone without -Heal), never inside a tick, so the wrapper's 180 s pre-node budget cannot be eaten by a first clone.
# SELF-HEAL (a wrapper tick, Initialize-ToolsClone -Heal): a clone that is missing, corrupt (not a git dir, or no origin/main) or has a stale *.lock is re-cloned ONCE, with a WARN line that says why; a failed
# re-clone throws (the wrapper's ERROR path), it never loops and never falls back silently. The re-clone also removes the wrappers' worktrees under tools\ (their .git files point into the old clone and the next
# tick of each recreates its own); that directory holds only tool checkouts. A lock file (tools-clone.lock) keeps two wrappers from re-cloning at the same time.
# NAMING: no parameter here may be called $Log (nor any name a wrapper also uses as a variable): PowerShell variables are case-insensitive and DYNAMICALLY scoped, so a callee's `$Log` parameter hides the
# wrapper's `$log` file path from the wrapper's own Log function (the 04:10Z doctor tick of 12-17: "Cannot evaluate parameter 'Path' ... script block"). The log sink is -LogSink.
# Everything that runs git takes the runner as a scriptblock { param($Dir, $GitArgs) } returning { Out; Code }, so the tests inject it.

function Get-ToolsClonePaths {
    param([string]$LocalAppData, [Parameter(Mandatory)][string]$Name)
    if ([string]::IsNullOrWhiteSpace($LocalAppData)) { throw "Get-ToolsClonePaths: LOCALAPPDATA is empty, so there is no place for the tools clone" }
    if ($Name -notmatch '^[A-Za-z0-9._-]+$') { throw "Get-ToolsClonePaths: '$Name' is not a plain worktree name" }
    $root = Join-Path $LocalAppData 'aitriad'
    $tools = Join-Path $root 'tools'
    [pscustomobject]@{ Root = $root; Clone = (Join-Path $root 'tools-clone'); ToolsDir = $tools; Worktree = (Join-Path $tools $Name); LockFile = (Join-Path $root 'tools-clone.lock') }
}

# Why a clone is not usable, or $null when it is. A lock younger than StaleLockMinutes is a git that is working right now, not damage.
function Get-ToolsCloneProblem {
    param([Parameter(Mandatory)][string]$Clone, [Parameter(Mandatory)][scriptblock]$Git, [int]$StaleLockMinutes = 10, [datetime]$Now = (Get-Date))
    if (-not (Test-Path -LiteralPath $Clone)) { return "missing: $Clone does not exist" }
    $gd = Join-Path $Clone '.git'
    if (-not (Test-Path -LiteralPath $gd)) { return "corrupt: $Clone has no .git" }
    $r = & $Git $Clone @('rev-parse', '--git-dir')
    if ($r.Code -ne 0) { return ('corrupt: git rev-parse --git-dir failed (exit {0}): {1}' -f $r.Code, ((@($r.Out) | Select-Object -First 2) -join ' | ')) }
    $o = & $Git $Clone @('rev-parse', '--verify', '-q', 'refs/remotes/origin/main')
    if ($o.Code -ne 0) { return 'corrupt: there is no refs/remotes/origin/main' }
    $locks = @(Get-ChildItem -LiteralPath $gd -Filter '*.lock' -File -ErrorAction SilentlyContinue) + @(Get-ChildItem -LiteralPath (Join-Path $gd 'refs') -Filter '*.lock' -File -Recurse -ErrorAction SilentlyContinue)
    $stale = @($locks | Where-Object { ($Now - $_.LastWriteTime).TotalMinutes -gt $StaleLockMinutes })
    if ($stale.Count) { return ('stale lock: {0} (last written {1:o}, more than {2} min ago)' -f $stale[0].FullName, $stale[0].LastWriteTime, $StaleLockMinutes) }
    return $null
}

function Get-ToolsCloneUrl {
    param([Parameter(Mandatory)][string]$SharedRepo, [Parameter(Mandatory)][scriptblock]$Git, [scriptblock]$LogSink = { param($m) })
    $r = & $Git $SharedRepo @('remote', 'get-url', 'origin')
    $u = ((@($r.Out) | Where-Object { $_ }) | Select-Object -First 1)
    if ($r.Code -eq 0 -and $u) { return [string]$u }
    & $LogSink ('WARN: could not read the origin url of {0} (exit {1}); using the project URL' -f $SharedRepo, $r.Code)
    return 'https://github.com/AI-Rosetta-Stone/ai-triad-research.git'
}

# Returns 'ok' (usable, nothing done), 'cloned' (did not exist; install mode) or 'recloned' (healed). Throws when the (re-)clone fails.
function Initialize-ToolsClone {
    param(
        [Parameter(Mandatory)]$Paths, [Parameter(Mandatory)]$Url, [Parameter(Mandatory)][scriptblock]$Git,
        [scriptblock]$LogSink = { param($m) }, [switch]$Heal, [switch]$WhatIf, [int]$StaleLockMinutes = 10, [int]$LockStaleMinutes = 15, [datetime]$Now = (Get-Date)
    )
    $problem = Get-ToolsCloneProblem -Clone $Paths.Clone -Git $Git -StaleLockMinutes $StaleLockMinutes -Now $Now
    if (-not $problem) { return 'ok' }
    # -Url is a string, or a scriptblock that is run only now that a clone is needed (a healthy tick never reads the shared checkout's config).
    if ($Url -is [scriptblock]) { $Url = [string](& $Url) }
    if ($WhatIf) { & $LogSink ('tools clone: would clone {0} into {1} ({2})' -f $Url, $Paths.Clone, $problem); return 'would-clone' }
    if ($Heal) { & $LogSink ('WARN: the tools clone is not usable ({0}); re-cloning it ONCE from {1}; the wrappers'' worktrees under {2} are recreated by their next ticks' -f $problem, $Url, $Paths.ToolsDir) }
    else { & $LogSink ('tools clone: {0}; cloning {1} into {2}' -f $problem, $Url, $Paths.Clone) }
    $fail = {
        param($why)
        throw ("  Goal:       make the lean tools clone`n  Problem:    {0}`n  Location:   operations/devops/scheduled/ToolsClone.ps1 Initialize-ToolsClone ({1})`n  Next Steps: 1. Read the log line above. 2. Delete {2} and {3} by hand if they are half-made, then run Install-ScheduledTaskScripts.ps1 again. 3. Tell the DevOps Lead." -f $why, $(if ($Heal) { 'heal, one attempt' } else { 'install' }), $Paths.Clone, $Paths.ToolsDir)
    }
    # Only ever delete the two exact folders this module owns.
    $expectClone = (Join-Path $Paths.Root 'tools-clone'); $expectTools = (Join-Path $Paths.Root 'tools')
    if ($Paths.Clone -ne $expectClone -or $Paths.ToolsDir -ne $expectTools) { & $fail ('refusing to delete {0} or {1}: they are not the tools-clone and tools folders of {2}' -f $Paths.Clone, $Paths.ToolsDir, $Paths.Root) }
    $held = $false
    if (Test-Path -LiteralPath $Paths.LockFile) {
        $age = ($Now - (Get-Item -LiteralPath $Paths.LockFile).LastWriteTime).TotalMinutes
        if ($age -le $LockStaleMinutes) { & $fail ('another process is making the clone right now ({0} is {1:N1} min old); this tick stops and the next one tries again' -f $Paths.LockFile, $age) }
        Remove-Item -LiteralPath $Paths.LockFile -Force
        & $LogSink ('WARN: removed the stale clone lock {0} ({1:N0} min old)' -f $Paths.LockFile, $age)
    }
    New-Item -ItemType File -Path $Paths.LockFile -ErrorAction Stop | Out-Null; $held = $true
    try {
        $sw = [Diagnostics.Stopwatch]::StartNew()
        foreach ($d in @($Paths.Clone, $Paths.ToolsDir)) { if (Test-Path -LiteralPath $d) { Remove-Item -LiteralPath $d -Recurse -Force -ErrorAction Stop } }
        $c = & $Git $Paths.Root @('clone', '-q', '--single-branch', '--branch', 'main', '--no-tags', '--filter=blob:none', '--no-checkout', $Url, $Paths.Clone)
        if ($c.Code -ne 0) { & $fail ('git clone failed (exit {0}): {1}' -f $c.Code, ((@($c.Out) | Select-Object -Last 3) -join ' | ')) }
        $after = Get-ToolsCloneProblem -Clone $Paths.Clone -Git $Git -StaleLockMinutes $StaleLockMinutes -Now (Get-Date)
        if ($after) { & $fail ('the new clone is still not usable: {0}' -f $after) }
        & $LogSink ('tools clone: made {0} in {1:N1} s' -f $Paths.Clone, $sw.Elapsed.TotalSeconds)
    } finally { if ($held -and (Test-Path -LiteralPath $Paths.LockFile)) { Remove-Item -LiteralPath $Paths.LockFile -Force -ErrorAction SilentlyContinue } }
    if ($Heal) { return 'recloned' } else { return 'cloned' }
}
