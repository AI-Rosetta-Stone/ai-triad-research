# t/1383: copies the versioned scheduled-task scripts in this folder to %LOCALAPPDATA%\aitriad, where the Windows tasks run them.
# The tasks keep their paths; only the file contents move under version control. Run from a checkout that has the merged scripts.
#   pwsh -NoProfile -File operations/devops/scheduled/Install-ScheduledTaskScripts.ps1 [-WhatIf] [-SkipTaskTriggers]
# Prints one line per file: unchanged, would copy, or copied.
# t/2165 (Lead p/233#1617): it also sets the start MINUTE of the tasks listed in TaskTriggerOffsets.ps1 (the two PR-budget-report tasks, +2 minutes, so they no longer start in the same minute as the hourly drift
# check); nothing else about a task is changed or created, a missing task is a WARN, the new StartBoundary is read back, and -WhatIf only says what it would change. The trigger step runs ONLY for the real
# destination (%LOCALAPPDATA%\aitriad): a test or a trial copy to another folder never touches a real task. -SkipTaskTriggers skips it.
[CmdletBinding(SupportsShouldProcess)]
param([string]$Destination = (Join-Path $env:LOCALAPPDATA 'aitriad'), [switch]$SkipTaskTriggers, [switch]$SkipToolsClone)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'TaskTriggerOffsets.ps1')
. (Join-Path $PSScriptRoot 'ToolsClone.ps1')
$names = 'WrapperStages', 'shared-checkout-drift', 'stuck-pr-ping', 'worktree-sweep', 'pr-budget-report', 'installation-snapshot', 'pr-doctor', 'pr-doctor-watchdog', 'disk-alarm', 'scratch-expiry', 'data-compliance-notify', 'data-compliance-notify-watchdog', 'DataComplianceChat', 'AlertSummary', 'ci-alert-notify', 'Clear-StaleGitLocks', 'ToolsClone', 'ContainedProcess'
# t/3313: helpers kept one folder up that a task script dot-sources; installed beside the scripts.
$parentHelpers = @('CiAlertEscalationVerdict')
if (-not (Test-Path -LiteralPath $Destination)) { throw "Destination $Destination does not exist" }
# No LOCALAPPDATA (a non-Windows runner, where the tests run in CI) means there is no real destination and no Windows task: the clone and trigger steps are skipped, they do not throw.
$realDestination = if ($env:LOCALAPPDATA) { [IO.Path]::GetFullPath((Join-Path $env:LOCALAPPDATA 'aitriad')).TrimEnd('\') } else { $null }
$isReal = [bool]($realDestination -and ([IO.Path]::GetFullPath($Destination).TrimEnd('\') -ieq $realDestination))
# t/2386 (Lead p/233#1642 #3): the lean tools clone is made HERE, once, with its time logged, BEFORE the wrapper scripts that use it are copied, never inside a scheduled tick (a first clone would eat the 180 s
# pre-node budget). Only for the real destination: a trial copy to another folder never creates it. A usable clone is left alone; a wrapper tick re-clones a damaged one once (Initialize-ToolsClone -Heal).
if ($SkipToolsClone -or -not $isReal) { Write-Host 'tools clone: skipped (not the real destination, no LOCALAPPDATA, or -SkipToolsClone)' }
else {
    $tcPaths = Get-ToolsClonePaths -LocalAppData $env:LOCALAPPDATA -Name 'install'
    $tcGit = { param($d, $a) $o = & git -C $d @a 2>&1; [pscustomobject]@{ Out = @($o | ForEach-Object { [string]$_ }); Code = $LASTEXITCODE } }
    $tcUrl = Get-ToolsCloneUrl -SharedRepo 'C:\Users\jsnov\repos\ai-triad-research' -Git $tcGit -LogSink { param($m) Write-Host $m }
    $tcState = Initialize-ToolsClone -Paths $tcPaths -Url $tcUrl -Git $tcGit -LogSink { param($m) Write-Host $m } -WhatIf:$WhatIfPreference
    if ($tcState -eq 'ok') { Write-Host ('tools clone: unchanged ({0}; {1} ref(s); origin/main {2})' -f $tcPaths.Clone, @(& git -C $tcPaths.Clone for-each-ref).Count, (& git -C $tcPaths.Clone rev-parse --short refs/remotes/origin/main)) }
}
foreach ($n in @($names) + $parentHelpers) {
    $src = Join-Path $(if ($n -in $parentHelpers) { Split-Path -Parent $PSScriptRoot } else { $PSScriptRoot }) "$n.ps1"
    $dst = Join-Path $Destination "$n.ps1"
    if (-not (Test-Path -LiteralPath $src)) { throw "Missing repo copy $src" }
    $same = (Test-Path -LiteralPath $dst) -and ((Get-FileHash $src).Hash -eq (Get-FileHash $dst).Hash)
    if ($same) { Write-Host "$n.ps1: unchanged"; continue }
    if ($PSCmdlet.ShouldProcess($dst, "copy $src")) { Copy-Item -LiteralPath $src -Destination $dst -Force; Write-Host "$n.ps1: copied" }
    else { Write-Host "$n.ps1: would copy" }
}

if ($SkipTaskTriggers -or -not $isReal) {
    Write-Host 'task triggers: skipped (not the real destination, no LOCALAPPDATA, or -SkipTaskTriggers)'
    return
}
$current = @{}
foreach ($name in $script:TaskStartMinutes.Keys) {
    $t = Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
    if ($t -and @($t.Triggers).Count -gt 0) { $current[$name] = [string]$t.Triggers[0].StartBoundary }
}
foreach ($p in @(Get-TriggerOffsetPlan -Current $current)) {
    switch ($p.Action) {
        'unchanged' { Write-Host "$($p.Name): trigger unchanged ($($p.To))" }
        'missing'   { Write-Host "WARN: $($p.Name): no such scheduled task (or it has no trigger); it is not created here" }
        'change' {
            if ($PSCmdlet.ShouldProcess($p.Name, "start $($p.From) -> $($p.To)")) {
                $task = Get-ScheduledTask -TaskName $p.Name
                $task.Triggers[0].StartBoundary = $p.To
                Set-ScheduledTask -TaskName $p.Name -Trigger $task.Triggers | Out-Null
                $back = [string](Get-ScheduledTask -TaskName $p.Name).Triggers[0].StartBoundary
                if ($back -ne $p.To) { throw ("  Goal:       move {0}'s start minute`n  Problem:    after Set-ScheduledTask the trigger reads '{1}', not '{2}'`n  Location:   operations/devops/scheduled/Install-ScheduledTaskScripts.ps1`n  Next Steps: 1. Read the task in Task Scheduler. 2. Fix it by hand once and tell the DevOps Lead." -f $p.Name, $back, $p.To) }
                Write-Host "$($p.Name): trigger changed $($p.From) -> $back (read back)"
            } else { Write-Host "$($p.Name): trigger would change $($p.From) -> $($p.To)" }
        }
    }
}
