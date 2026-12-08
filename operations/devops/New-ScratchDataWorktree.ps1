# t/1596 (t/1592 item 2, PI: stop running out of disk): a run that must WRITE to ai-triad-data gets a git WORKTREE of it under the scratch layout, not a
# full copy. A worktree shares the object database with the data repo (no copy of history), and only the checked-out files are new on disk.
#
#   pwsh -File operations/devops/New-ScratchDataWorktree.ps1 -Role <role-slug> -Ticket t1596 -Branch <branch> [-From origin/main]
#
# Makes <ScratchRoot>\<role-slug>\<ticket>\data (ScratchRoot defaults to C:\tmp), which is where the scratch expiry (t/1595) looks, and writes the
# `.scratch-role` marker in the role folder. Prints the AI_TRIAD_DATA_ROOT line to use. -Branch that already exists is checked out as is (git refuses it
# when another worktree holds it: the message says so); a new -Branch is created from -From (default origin/main). Reading only? Do not use this:
# point AI_TRIAD_DATA_ROOT at the ONE shared read-only data checkout instead.
#
# REFUSES (nothing is created) when: the role or ticket is not a plain slug (no path separators or dots), the target is not under ScratchRoot, the target
# already exists, the data repo is not a git repo, or free disk on the target's drive is under -MinFreeGB (default 100, the disk alarm's threshold, t/1593).
# An unreadable free-space figure also refuses (fail closed). Remove it when the run ends: Remove-ScratchDataWorktree.ps1.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Role,
    [Parameter(Mandatory)][string]$Ticket,
    [Parameter(Mandatory)][string]$Branch,
    [string]$From = 'origin/main',
    [string]$DataRepo = '',
    [string]$ScratchRoot = 'C:\tmp',
    [double]$MinFreeGB = 100,
    [scriptblock]$GetFreeGB = { param($path) $r = [IO.Path]::GetPathRoot([IO.Path]::GetFullPath($path)); [math]::Round(([IO.DriveInfo]::new($r)).AvailableFreeSpace / 1GB, 1) }
)
$ErrorActionPreference = 'Stop'

function Stop-Actionable {
    param([string]$Goal, [string]$Problem, [string]$Location, [string]$NextSteps)
    throw "Goal: $Goal`nProblem: $Problem`nLocation: $Location`nNext Steps: $NextSteps"
}
$goal = "make a scratch worktree of ai-triad-data for ticket $Ticket"

if ($Role -notmatch '^[a-z0-9][a-z0-9_-]*$') { Stop-Actionable $goal "the role '$Role' is not a plain lowercase slug (letters, digits, - and _)." 'parameter -Role' 'Use your collaborator slug, for example devops-worker.' }
if ($Ticket -notmatch '^t\d+([-_][a-z0-9_-]+)?$') { Stop-Actionable $goal "the ticket '$Ticket' does not look like t<number> (an optional -suffix is allowed)." 'parameter -Ticket' 'Use the ticket reference without a slash, for example t1596.' }
if ($Branch -notmatch '^[A-Za-z0-9][A-Za-z0-9._/-]*$' -or $Branch -match '\.\.') { Stop-Actionable $goal "the branch name '$Branch' is not a plain branch name." 'parameter -Branch' 'Use letters, digits, . _ - and /, with no "..".' }

if (-not $DataRepo) {
    $cfg = $null
    try { $cfg = Get-Content -Raw -LiteralPath (Join-Path (& git rev-parse --show-toplevel 2>$null) '.aitriad.json') | ConvertFrom-Json } catch { $cfg = $null }
    $dr = if ($cfg -and $cfg.data_root) { [string]$cfg.data_root } else { '' }
    if ($dr) { $DataRepo = [IO.Path]::GetFullPath((Join-Path (& git rev-parse --show-toplevel) $dr)) }
}
if (-not $DataRepo) { Stop-Actionable $goal 'the data repo could not be found (no -DataRepo and no data_root in .aitriad.json).' 'parameter -DataRepo' 'Pass -DataRepo <path to ai-triad-data>.' }
$null = & git -C $DataRepo rev-parse --git-dir 2>&1
if ($LASTEXITCODE -ne 0) { Stop-Actionable $goal "$DataRepo is not a git repo." "-DataRepo $DataRepo" 'Point -DataRepo at the ai-triad-data checkout.' }

$roleDir = Join-Path $ScratchRoot $Role
$target = Join-Path (Join-Path $roleDir $Ticket) 'data'
$canon = { param($p) ([IO.Path]::GetFullPath($p)).TrimEnd('\', '/').Replace('\', '/').ToLowerInvariant() }
if (-not ((& $canon $target).StartsWith((& $canon $ScratchRoot) + '/'))) { Stop-Actionable $goal "the target $target is not under the scratch root $ScratchRoot." "$target" 'Check -Role and -Ticket.' }
if (Test-Path -LiteralPath $target) { Stop-Actionable $goal "the target $target already exists." "$target" 'Reuse it, or remove it first with Remove-ScratchDataWorktree.ps1.' }

$free = $null
try { $free = [double](& $GetFreeGB $target) } catch { $free = $null }
if ($null -eq $free) { Stop-Actionable $goal 'the free disk space could not be read, so nothing was created (fail closed).' "$target" 'Check the drive, then retry.' }
if ($free -lt $MinFreeGB) { Stop-Actionable $goal "only $free GB free, under the $MinFreeGB GB threshold (the disk alarm's, t/1593); nothing was created." "$target" 'Free disk first (scratch expiry, the worktree sweep), or lower -MinFreeGB deliberately.' }

New-Item -ItemType Directory -Force -Path (Split-Path $target -Parent) | Out-Null
$marker = Join-Path $roleDir '.scratch-role'
if (-not (Test-Path -LiteralPath $marker)) { Set-Content -LiteralPath $marker -Value "scratch role folder (t/1595): <role>\<ticket> folders under it expire after 3 idle days unless they hold a KEEP file" }

$exists = $false
$null = & git -C $DataRepo show-ref --verify --quiet "refs/heads/$Branch" 2>&1
if ($LASTEXITCODE -eq 0) { $exists = $true }
$gitArgs = if ($exists) { @('worktree', 'add', $target, $Branch) } else { @('worktree', 'add', '-b', $Branch, $target, $From) }
$out = & git -C $DataRepo @gitArgs 2>&1 | Out-String
if ($LASTEXITCODE -ne 0) {
    Remove-Item -LiteralPath (Split-Path $target -Parent) -Force -ErrorAction SilentlyContinue   # only if empty
    $hint = if ($out -match 'already (checked out|used by worktree)') { 'The branch is checked out in another worktree: use a new -Branch name, or remove that worktree.' } else { 'Read the git message above.' }
    Stop-Actionable $goal "git worktree add failed: $($out.Trim())" "git -C $DataRepo $($gitArgs -join ' ')" $hint
}
Write-Host "Scratch data worktree: $target (branch $Branch$(if (-not $exists) { ", new from $From" }))"
Write-Host "Use it:  `$env:AI_TRIAD_DATA_ROOT = '$target'"
Write-Host "Remove it when the run ends:  pwsh -File operations/devops/Remove-ScratchDataWorktree.ps1 -Role $Role -Ticket $Ticket -DataRepo '$DataRepo'"
[pscustomobject]@{ Path = $target; Branch = $Branch; DataRoot = $target; FreeGBBefore = $free }
