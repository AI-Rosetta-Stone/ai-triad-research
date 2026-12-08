# t/1596: removes the scratch data worktree made by New-ScratchDataWorktree.ps1 when the run ends. NEVER forces: `git worktree remove` without --force
# refuses a worktree with changes, and this script says so instead of working around it. Commit and push (or discard) the changes first.
#
#   pwsh -File operations/devops/Remove-ScratchDataWorktree.ps1 -Role <role-slug> -Ticket t1596 [-DataRepo <path>] [-DeleteBranch]
#
# -DeleteBranch also deletes the local branch, only with git's safe delete (-d: refuses an unmerged branch). The ticket folder is removed only when it is empty.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Role,
    [Parameter(Mandatory)][string]$Ticket,
    [string]$DataRepo = '',
    [string]$ScratchRoot = 'C:\tmp',
    [switch]$DeleteBranch
)
$ErrorActionPreference = 'Stop'
function Stop-Actionable { param([string]$Goal, [string]$Problem, [string]$Location, [string]$NextSteps) throw "Goal: $Goal`nProblem: $Problem`nLocation: $Location`nNext Steps: $NextSteps" }
$goal = "remove the scratch data worktree for ticket $Ticket"
if ($Role -notmatch '^[a-z0-9][a-z0-9_-]*$') { Stop-Actionable $goal "the role '$Role' is not a plain lowercase slug." 'parameter -Role' 'Use the slug you created it with.' }
if ($Ticket -notmatch '^t\d+([-_][a-z0-9_-]+)?$') { Stop-Actionable $goal "the ticket '$Ticket' does not look like t<number>." 'parameter -Ticket' 'Use the reference you created it with.' }
if (-not $DataRepo) {
    $top = (& git rev-parse --show-toplevel 2>$null)
    try { $cfg = Get-Content -Raw -LiteralPath (Join-Path $top '.aitriad.json') | ConvertFrom-Json; if ($cfg.data_root) { $DataRepo = [IO.Path]::GetFullPath((Join-Path $top ([string]$cfg.data_root))) } } catch { }
}
if (-not $DataRepo) { Stop-Actionable $goal 'the data repo could not be found.' 'parameter -DataRepo' 'Pass -DataRepo <path to ai-triad-data>.' }
$ticketDir = Join-Path (Join-Path $ScratchRoot $Role) $Ticket
$target = Join-Path $ticketDir 'data'
if (-not (Test-Path -LiteralPath $target)) { Stop-Actionable $goal "$target does not exist." "$target" 'Nothing to remove.' }
$registered = (& git -C $DataRepo worktree list --porcelain 2>&1 | Where-Object { $_ -like 'worktree *' } | ForEach-Object { ([IO.Path]::GetFullPath($_.Substring(9))).TrimEnd('\', '/').Replace('\', '/').ToLowerInvariant() })
$want = ([IO.Path]::GetFullPath($target)).TrimEnd('\', '/').Replace('\', '/').ToLowerInvariant()
if ($registered -notcontains $want) { Stop-Actionable $goal "$target is not a registered worktree of $DataRepo, so it is NOT removed (this script never deletes a plain folder)." "$target" 'If it is a plain copy, remove it by hand after checking it.' }
$branch = (& git -C $target rev-parse --abbrev-ref HEAD 2>$null | Out-String).Trim()
$out = & git -C $DataRepo worktree remove $target 2>&1 | Out-String
if ($LASTEXITCODE -ne 0) { Stop-Actionable $goal "git worktree remove refused: $($out.Trim())" "$target" 'Commit and push (or discard) the changes, never stash; this script never forces.' }
Write-Host "Removed the scratch data worktree $target"
if ($DeleteBranch -and $branch -and $branch -ne 'HEAD') {
    $b = & git -C $DataRepo branch -d $branch 2>&1 | Out-String
    if ($LASTEXITCODE -ne 0) { Write-Warning "the branch $branch was kept: $($b.Trim())" } else { Write-Host "Deleted the merged local branch $branch" }
}
if ((Test-Path -LiteralPath $ticketDir) -and -not (Get-ChildItem -LiteralPath $ticketDir -Force)) { Remove-Item -LiteralPath $ticketDir -Force }
