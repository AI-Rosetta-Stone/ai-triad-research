# t/1383: copies the versioned scheduled-task scripts in this folder to %LOCALAPPDATA%\aitriad, where the Windows tasks run them.
# The tasks keep their paths; only the file contents move under version control. Run from a checkout that has the merged scripts.
#   pwsh -NoProfile -File operations/devops/scheduled/Install-ScheduledTaskScripts.ps1 [-WhatIf]
# Prints one line per file: unchanged, would copy, or copied. Never edits a task.
[CmdletBinding(SupportsShouldProcess)]
param([string]$Destination = (Join-Path $env:LOCALAPPDATA 'aitriad'))
$ErrorActionPreference = 'Stop'
$names = 'shared-checkout-drift', 'stuck-pr-ping', 'worktree-sweep', 'pr-budget-report', 'installation-snapshot', 'pr-doctor', 'pr-doctor-watchdog', 'disk-alarm', 'scratch-expiry', 'Clear-StaleGitLocks'
if (-not (Test-Path -LiteralPath $Destination)) { throw "Destination $Destination does not exist" }
foreach ($n in $names) {
    $src = Join-Path $PSScriptRoot "$n.ps1"
    $dst = Join-Path $Destination "$n.ps1"
    if (-not (Test-Path -LiteralPath $src)) { throw "Missing repo copy $src" }
    $same = (Test-Path -LiteralPath $dst) -and ((Get-FileHash $src).Hash -eq (Get-FileHash $dst).Hash)
    if ($same) { Write-Host "$n.ps1: unchanged"; continue }
    if ($PSCmdlet.ShouldProcess($dst, "copy $src")) { Copy-Item -LiteralPath $src -Destination $dst -Force; Write-Host "$n.ps1: copied" }
    else { Write-Host "$n.ps1: would copy" }
}
