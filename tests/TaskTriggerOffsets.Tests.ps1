# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/2165 (Lead p/233#1617): the two PR-budget-report tasks start 2 minutes after the hour, set by the installer, so they no longer share a minute with the hourly drift check.
# The helpers are pure (operations/devops/scheduled/TaskTriggerOffsets.ps1); the installer test uses a TEMP destination, so no real scheduled task is read or changed.
# Run: Invoke-Pester -Path tests/TaskTriggerOffsets.Tests.ps1

#Requires -Module Pester

BeforeAll {
    $script:Dir = Join-Path $PSScriptRoot '..' 'operations' 'devops' 'scheduled'
    . (Join-Path $script:Dir 'TaskTriggerOffsets.ps1')
}

Describe 'Get-OffsetStartBoundary: only the minute changes' {
    It '<In> with minute <Min> -> <Out>' -ForEach @(
        @{ In = '2026-11-25T07:00:00-05:00'; Min = 2; Out = '2026-11-25T07:02:00-05:00' }
        @{ In = '2026-11-25T13:00:00-05:00'; Min = 2; Out = '2026-11-25T13:02:00-05:00' }
        @{ In = '2026-11-25T13:02:00-05:00'; Min = 2; Out = '2026-11-25T13:02:00-05:00' }
        @{ In = '2026-11-25T13:47:30-05:00'; Min = 2; Out = '2026-11-25T13:02:00-05:00' }
        @{ In = '2026-11-25T07:00:00Z'; Min = 5; Out = '2026-11-25T07:05:00Z' }
        @{ In = '2026-11-25T07:00:00'; Min = 0; Out = '2026-11-25T07:00:00' }
    ) {
        Get-OffsetStartBoundary -StartBoundary $In -Minute $Min | Should -Be $Out
    }
    It 'refuses a string that is not an ISO date-time, and a minute outside 0-59, with the actionable error' {
        { Get-OffsetStartBoundary -StartBoundary '07:00' -Minute 2 } | Should -Throw '*not an ISO date-time*'
        { Get-OffsetStartBoundary -StartBoundary '' -Minute 2 } | Should -Throw
        { Get-OffsetStartBoundary -StartBoundary '2026-11-25T07:00:00-05:00' -Minute 60 } | Should -Throw
    }
}

Describe 'Get-TriggerOffsetPlan' {
    It 'pins the wanted tasks and minutes: exactly the two budget-report tasks, both at minute 2' {
        @($script:TaskStartMinutes.Keys) | Should -Be @('AITriad PR budget report 1200Z', 'AITriad PR budget report 1800Z')
        $script:TaskStartMinutes['AITriad PR budget report 1200Z'] | Should -Be 2
        $script:TaskStartMinutes['AITriad PR budget report 1800Z'] | Should -Be 2
    }
    It 'plans a change for both tasks at the top of the hour, with the new boundary' {
        $cur = @{ 'AITriad PR budget report 1200Z' = '2026-11-25T07:00:00-05:00'; 'AITriad PR budget report 1800Z' = '2026-11-25T13:00:00-05:00' }
        $p = @(Get-TriggerOffsetPlan -Current $cur)
        $p.Count | Should -Be 2
        $p.Action | Should -Be @('change', 'change')
        $p[0].To | Should -Be '2026-11-25T07:02:00-05:00'
        $p[1].To | Should -Be '2026-11-25T13:02:00-05:00'
    }
    It 'is idempotent: a task already at minute 2 is unchanged (a second install changes nothing)' {
        $cur = @{ 'AITriad PR budget report 1200Z' = '2026-11-25T07:02:00-05:00'; 'AITriad PR budget report 1800Z' = '2026-11-25T13:02:00-05:00' }
        (Get-TriggerOffsetPlan -Current $cur).Action | Should -Be @('unchanged', 'unchanged')
    }
    It 'a task that does not exist (or has an empty boundary) is missing, never created; one change does not hide the other' {
        $p = @(Get-TriggerOffsetPlan -Current @{ 'AITriad PR budget report 1800Z' = '2026-11-25T13:00:00-05:00' })
        $p[0].Action | Should -Be 'missing'; $p[1].Action | Should -Be 'change'
        (Get-TriggerOffsetPlan -Current @{ 'AITriad PR budget report 1200Z' = ''; 'AITriad PR budget report 1800Z' = ' ' }).Action | Should -Be @('missing', 'missing')
    }
}

Describe 'Install-ScheduledTaskScripts.ps1 trigger step' {
    It 'is skipped for any destination but the real one (a trial copy never touches a task), and the source names the offsets file and the read-back' {
        $d = Join-Path ([IO.Path]::GetTempPath()) ('t2165-inst-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
        New-Item -ItemType Directory -Path $d | Out-Null
        try {
            $out = & pwsh -NoProfile -File (Join-Path $script:Dir 'Install-ScheduledTaskScripts.ps1') -Destination $d | Out-String
            $out | Should -Match 'task triggers: skipped'
            $out | Should -Match 'tools clone: skipped'   # t/2386: a trial copy never creates the tools clone
            Test-Path (Join-Path $d 'ToolsClone.ps1') | Should -BeTrue -Because 'the wrappers dot-source it from the folder they run in'
            $out | Should -Not -Match 'trigger changed|trigger unchanged|trigger would change'
        } finally { Remove-Item -LiteralPath $d -Recurse -Force -ErrorAction SilentlyContinue }
        # The CI runner is Linux, where LOCALAPPDATA is not set: the installer must skip the trigger step, not throw (this failed test-powershell (2) on #7702's first head).
        $d2 = Join-Path ([IO.Path]::GetTempPath()) ('t2165-inst2-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
        New-Item -ItemType Directory -Path $d2 | Out-Null
        try {
            $inst = Join-Path $script:Dir 'Install-ScheduledTaskScripts.ps1'
            $noLocal = & pwsh -NoProfile -Command "Remove-Item Env:LOCALAPPDATA -ErrorAction SilentlyContinue; & '$inst' -Destination '$d2'; exit `$LASTEXITCODE" 2>&1 | Out-String
            $noLocal | Should -Match 'task triggers: skipped'
            $noLocal | Should -Not -Match 'Cannot bind|null|Exception'
            @(Get-ChildItem $d2 -Filter *.ps1).Count | Should -Be (@(Get-ChildItem $script:Dir -Filter *.ps1 | Where-Object { $_.Name -notin 'Install-ScheduledTaskScripts.ps1', 'TaskTriggerOffsets.ps1' }).Count + 1)   # + CiAlertEscalationVerdict.ps1 (t/3313)
        } finally { Remove-Item -LiteralPath $d2 -Recurse -Force -ErrorAction SilentlyContinue }
        $src = Get-Content -Raw -LiteralPath (Join-Path $script:Dir 'Install-ScheduledTaskScripts.ps1')
        $src | Should -Match "TaskTriggerOffsets\.ps1"
        $src | Should -Match '\(read back\)'
        $src | Should -Match 'ShouldProcess\(\$p\.Name'
    }
}
