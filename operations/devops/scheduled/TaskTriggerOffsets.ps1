#Requires -Version 7.0
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

<#
.SYNOPSIS
    Pure helpers for the start-minute offsets of the scheduled tasks (t/2165, Lead p/233#1617). Dot-sourced by Install-ScheduledTaskScripts.ps1; no I/O here.
.DESCRIPTION
    The two PR-budget-report tasks ("... 1200Z", "... 1800Z") fired at the top of the hour, the same minute as the hourly drift check, and collided on `git fetch` ('cannot lock ref
    refs/remotes/origin/main', 12-16 12:22Z). The Lead ruled (t/2165#22): offset the two budget-report triggers by 2 minutes, in the installer, not by hand in Task Scheduler. Only the
    MINUTE changes: the date, the hour and the UTC offset in the task's StartBoundary stay exactly as they are.
#>

# The wanted start minute per task. Pinned by tests/ScheduledTaskScripts.Tests.ps1; add a task here, not in Task Scheduler.
$script:TaskStartMinutes = [ordered]@{
    'AITriad PR budget report 1200Z' = 2
    'AITriad PR budget report 1800Z' = 2
}

function Get-OffsetStartBoundary {
    <#
    .SYNOPSIS
        PURE. The StartBoundary string with its minute set to $Minute (seconds set to 00); anything not shaped like an ISO date-time with a time part throws an actionable error.
    #>
    [CmdletBinding()]
    [OutputType([string])]
    param(
        [Parameter(Mandatory)] [string] $StartBoundary,
        [Parameter(Mandatory)] [ValidateRange(0, 59)] [int] $Minute
    )
    if ($StartBoundary -notmatch '^(?<date>\d{4}-\d{2}-\d{2})T(?<h>\d{2}):(?<m>\d{2}):(?<s>\d{2})(?<rest>.*)$') {
        throw ("  Goal:       change a scheduled task's start minute`n  Problem:    the StartBoundary '{0}' is not an ISO date-time (yyyy-MM-ddTHH:mm:ss plus an optional offset)`n  Location:   operations/devops/scheduled/TaskTriggerOffsets.ps1 (Get-OffsetStartBoundary)`n  Next Steps: 1. Read the task with Get-ScheduledTask and fix its trigger by hand once; do not guess." -f $StartBoundary)
    }
    '{0}T{1}:{2:00}:00{3}' -f $Matches.date, $Matches.h, $Minute, $Matches.rest
}

function Get-TriggerOffsetPlan {
    <#
    .SYNOPSIS
        PURE. For each wanted task, what to do given the tasks' CURRENT first-trigger StartBoundary: 'unchanged', 'change' (with the new StartBoundary) or 'missing' (no such task: never created here).
    .PARAMETER Current
        Hashtable: task name -> current StartBoundary string (a task that does not exist is absent).
    .PARAMETER Wanted
        Ordered hashtable: task name -> wanted minute (default: $script:TaskStartMinutes).
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)] [hashtable] $Current,
        [System.Collections.IDictionary] $Wanted = $script:TaskStartMinutes
    )
    foreach ($name in $Wanted.Keys) {
        if (-not $Current.ContainsKey($name) -or [string]::IsNullOrWhiteSpace([string]$Current[$name])) {
            [pscustomobject]@{ Name = $name; Action = 'missing'; From = $null; To = $null }
            continue
        }
        $to = Get-OffsetStartBoundary -StartBoundary ([string]$Current[$name]) -Minute ([int]$Wanted[$name])
        [pscustomobject]@{ Name = $name; Action = $(if ($to -eq [string]$Current[$name]) { 'unchanged' } else { 'change' }); From = [string]$Current[$name]; To = $to }
    }
}
