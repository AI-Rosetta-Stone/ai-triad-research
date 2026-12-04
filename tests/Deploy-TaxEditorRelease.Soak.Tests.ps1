# Tag: unit (Deploy-TaxEditorRelease)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Invoke-ReleaseSoakStep (t/974 item 1): the soak passes only on a POSITIVE signal (the soak step of the
    retire-previous-revision job concluded success), never on the mere absence of an alert.
#>

BeforeAll {
    Set-StrictMode -Version Latest
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    function global:New-SoakStep { param([string]$Name, [string]$Conclusion) [pscustomobject]@{ name = $Name; status = 'completed'; conclusion = $Conclusion } }
    function global:Invoke-Soak {
        InModuleScope AITriad {
            $ctx = [pscustomobject]@{ Repo = 'o/r'; Warnings = [System.Collections.Generic.List[string]]::new(); RollbackTarget = $global:SoakFake.Rollback; CurrentStep = 'soak' }
            $st = @{}
            try { $r = Invoke-ReleaseSoakStep -Ctx $ctx -RunId '77' -DeployStarted ([datetime]::UtcNow) -StepState $st; [pscustomobject]@{ Result = $r; Error = $null } }
            catch { [pscustomobject]@{ Result = $null; Error = $_ } }
        }
    }
    $global:SoakName = 'Soak ' + [char]0x2014 + ' 15 minutes of health + full smoke on the serving revision'
}

AfterAll {
    Remove-Item function:global:New-SoakStep, function:global:Invoke-Soak -ErrorAction SilentlyContinue
    Remove-Variable -Name SoakName, SoakFake -Scope Global -ErrorAction SilentlyContinue
}

Describe 'Invoke-ReleaseSoakStep positive soak signal' -Tag 'unit' {
    BeforeEach {
        $global:SoakFake = @{ Steps = @((New-SoakStep 'Log in to Azure' 'success'), (New-SoakStep $global:SoakName 'success'), (New-SoakStep 'Re-authenticate after the soak' 'success')); NoSteps = $false; NoRetire = $false; DeploySteps = $null; Rollback = 'rev-old'; RetireConclusion = 'success'; Alert = $null; RunConclusion = 'success' }
        Mock Wait-ReleaseRun -ModuleName AITriad {
            $f = $global:SoakFake
            $rj = [pscustomobject]@{ name = 'retire-previous-revision'; conclusion = $f.RetireConclusion }
            if (-not $f.NoSteps) { $rj | Add-Member -NotePropertyName steps -NotePropertyValue @($f.Steps) }
            @{ Run = [pscustomobject]@{ conclusion = $f.RunConclusion; html_url = 'u' }; Jobs = @($(if (-not $f.NoRetire) { $rj }), $(if ($null -ne $f.DeploySteps) { [pscustomobject]@{ name = 'deploy'; conclusion = 'success'; steps = @($f.DeploySteps) } }), [pscustomobject]@{ name = 'tag-known-good'; conclusion = 'success' }) }
        }
        Mock Get-ReleaseSoakAlert -ModuleName AITriad { $global:SoakFake.Alert }
        Mock Write-ReleaseLog -ModuleName AITriad { }
    }
    It 'the soak step concluded success: SoakPassed' {
        $o = Invoke-Soak
        $o.Error | Should -BeNullOrEmpty
        $o.Result.SoakPassed | Should -BeTrue
    }
    It 'the soak step is absent: stops GateRefused naming the run and the URL, never SoakPassed' {
        $global:SoakFake.Steps = @((New-SoakStep 'Log in to Azure' 'success'))
        $o = Invoke-Soak
        $o.Result | Should -BeNullOrEmpty
        $o.Error.Exception.Message | Should -Match 'not positively confirmed'
        $o.Error.Exception.Message | Should -Match 'step not found'
        ($o.Error.Exception.Message + ($o.Error.TargetObject | Out-String)) | Should -Match '77'
        ($o.Error.Exception.Message + ($o.Error.TargetObject | Out-String)) | Should -Match 'actions/runs/77'
    }
    It 'the job carries no steps at all: cannot confirm, stops' {
        $global:SoakFake.NoSteps = $true
        $o = Invoke-Soak
        $o.Result | Should -BeNullOrEmpty
        $o.Error.Exception.Message | Should -Match 'not positively confirmed'
    }
    It 'soak step conclusion <c>: stops' -ForEach @(@{ c = 'failure' }, @{ c = 'skipped' }, @{ c = 'cancelled' }) {
        $global:SoakFake.Steps = @((New-SoakStep $global:SoakName $c))
        $o = Invoke-Soak
        $o.Result | Should -BeNullOrEmpty
        $o.Error.Exception.Message | Should -Match "is '$c'"
    }
    It 'soak step success but the re-authenticate step skipped (passed was false or missing): refused, names passed=true' {
        $global:SoakFake.Steps = @((New-SoakStep $global:SoakName 'success'), (New-SoakStep 'Re-authenticate after the soak' 'skipped'))
        $o = Invoke-Soak
        $o.Result | Should -BeNullOrEmpty
        $o.Error.Exception.Message | Should -Match 'did not report passed=true'
        $o.Error.Exception.Message | Should -Match "is 'skipped'"
    }
    It 'the re-authenticate step failed: refused' {
        $global:SoakFake.Steps = @((New-SoakStep $global:SoakName 'success'), (New-SoakStep 'Re-authenticate after the soak' 'failure'))
        $o = Invoke-Soak
        $o.Result | Should -BeNullOrEmpty
        $o.Error.Exception.Message | Should -Match "did not report passed=true.*is 'failure'"
    }
    It 'the re-authenticate step absent: refused' {
        $global:SoakFake.Steps = @((New-SoakStep $global:SoakName 'success'))
        $o = Invoke-Soak
        $o.Result | Should -BeNullOrEmpty
        $o.Error.Exception.Message | Should -Match "did not report passed=true.*is 'step not found'"
    }
    It 'the retire-previous-revision job <why>: refused with the accurate did-not-run message, not "no alert was seen"' -ForEach @(
        @{ why = 'skipped'; skipped = $true }
        @{ why = 'absent from the run'; skipped = $false }
    ) {
        if ($skipped) { $global:SoakFake.RetireConclusion = 'skipped' } else { $global:SoakFake.NoRetire = $true }
        $o = Invoke-Soak
        $o.Result | Should -BeNullOrEmpty
        $o.Error.Exception.Message | Should -Match 'retire-previous-revision job did not run'
        $o.Error.Exception.Message | Should -Match 'skips it when AC2 failed, when an earlier rollback fired, or when there is no previous revision'
        $o.Error.Exception.Message | Should -Match 'soak was not confirmed'
        $o.Error.Exception.Message | Should -Not -Match 'no soak alert was seen'
    }
    It 'skipped job, cause read from the deploy job steps: <why>' -ForEach @(
        @{ why = 'AC2 failed'; steps = @(@{ n = 'AC2 rollback verdict (t/4309 C1)'; c = 'success' }); has = 'Cause: AC2 failed'; hasNot = 'earlier gate rollback' }
        @{ why = 'an earlier rollback fired'; steps = @(@{ n = 'Rollback on failure'; c = 'success' }); has = 'Cause: an earlier gate rollback fired'; hasNot = 'AC2 failed \(the' }
        @{ why = 'both'; steps = @(@{ n = 'AC2 rollback verdict (t/4309 C1)'; c = 'success' }, @{ n = 'Verify the restored revision after a gate rollback (t/353)'; c = 'success' }); has = 'AC2 failed .* and an earlier gate rollback fired'; hasNot = 'cannot tell' }
    ) {
        $global:SoakFake.RetireConclusion = 'skipped'
        $global:SoakFake.DeploySteps = @($steps | ForEach-Object { New-SoakStep $_.n $_.c }) + @(New-SoakStep 'Capture current active revisions' 'success')
        $m = (Invoke-Soak).Error.Exception.Message
        $m | Should -Match $has
        $m | Should -Not -Match $hasNot
    }
    It 'skipped job, neither AC2 nor rollback steps ran and no previous revision was known: names no previous revision (inferred)' {
        $global:SoakFake.RetireConclusion = 'skipped'; $global:SoakFake.Rollback = $null
        $global:SoakFake.DeploySteps = @((New-SoakStep 'AC2 rollback verdict (t/4309 C1)' 'skipped'), (New-SoakStep 'Rollback on failure' 'skipped'))
        (Invoke-Soak).Error.Exception.Message | Should -Match 'most likely no previous revision existed'
    }
    It 'skipped job, neither set of steps ran but a previous revision was known: says what it was NOT and that it cannot tell' {
        $global:SoakFake.RetireConclusion = 'skipped'
        $global:SoakFake.DeploySteps = @((New-SoakStep 'AC2 rollback verdict (t/4309 C1)' 'skipped'), (New-SoakStep 'Rollback on failure' 'skipped'))
        $m = (Invoke-Soak).Error.Exception.Message
        $m | Should -Match 'cannot tell the cause'
        $m | Should -Match 'NOT AC2 failed and NOT an earlier gate rollback'
        $m | Should -Match 'rev-old'
    }
    It 'skipped job, no deploy job steps in the data: lists all three causes and says it cannot tell' {
        $global:SoakFake.RetireConclusion = 'skipped'
        $m = (Invoke-Soak).Error.Exception.Message
        $m | Should -Match 'cannot tell which of three causes'
        $m | Should -Match 'AC2 failed, an earlier gate rollback fired, or no previous revision existed'
    }
    It 'the stop gives the resume path: run summary, rollback command, and that there is no accept-without-soak switch' {
        $global:SoakFake.RetireConclusion = 'skipped'
        $e = (Invoke-Soak).Error
        $e.Exception.Message | Should -Match 'Open the run summary: https://github.com/o/r/actions/runs/77'
        $e.Exception.Message | Should -Match 'Deploy-TaxEditorRelease -Rollback -RevisionName rev-old'
        $e.Exception.Message | Should -Match 'no accept-without-soak switch'
        $e.Exception.Message | Should -Match 'tag known-good'
        $e.TargetObject['ReleaseClass'] | Should -Be 'GateRefused'
    }
    It 'an alert still stops first even when the job is skipped' {
        $global:SoakFake.RetireConclusion = 'skipped'
        $global:SoakFake.Alert = [pscustomobject]@{ Kind = 'new issue'; Number = 5; Url = 'http://x/5' }
        (Invoke-Soak).Error.Exception.Message | Should -Match 'soak failed although the run is green'
    }
    It 'an alert still stops first, with the alert wording, even when the soak step shows success' {
        $global:SoakFake.Alert = [pscustomobject]@{ Kind = 'new issue'; Number = 5; Url = 'http://x/5' }
        $o = Invoke-Soak
        $o.Result | Should -BeNullOrEmpty
        $o.Error.Exception.Message | Should -Match 'soak failed although the run is green'
    }
    It 'a run that did not conclude success still stops with the run-conclusion message' {
        $global:SoakFake.RunConclusion = 'failure'
        $o = Invoke-Soak
        $o.Error.Exception.Message | Should -Match "concluded 'failure'"
    }
}

Describe 'the workflow still has the soak step the code looks for (t/974 item 1, TL p/37#487)' -Tag 'unit' {
    BeforeAll {
        $script:Wf = Join-Path $PSScriptRoot '..' '.github' 'workflows' 'deploy-azure.yml'
        $script:Pattern = InModuleScope AITriad { $script:ReleaseSoakStepNamePattern }
        $script:PassedName = InModuleScope AITriad { $script:ReleaseSoakPassedStepName }
        # Line-based reader (powershell-yaml is not a dependency): the steps of one top-level job as @{ Name; Id }.
        function script:Get-JobSteps([string[]]$Lines, [string]$Job) {
            $in = $false; $steps = @(); $cur = $null
            foreach ($l in $Lines) {
                if (-not $in) { if ($l -match "^  $([regex]::Escape($Job)):\s*$") { $in = $true }; continue }
                if ($l -match '^  [A-Za-z0-9_-]+:\s*$') { break }   # the next job
                if ($l -match '^      - (?:name:\s*(.+?)\s*$|(\w+):)') {
                    if ($cur) { $steps += $cur }
                    $cur = @{ Name = $null; Id = $null; If = $null }
                    if ($Matches[1]) { $cur.Name = $Matches[1].Trim("'", '"') }
                }
                elseif ($cur -and $l -match '^        name:\s*(.+?)\s*$') { $cur.Name = $Matches[1].Trim("'", '"') }
                elseif ($cur -and $l -match '^        if:\s*(.+?)\s*$') { $cur.If = $Matches[1] }
                elseif ($cur -and $l -match '^        id:\s*(\S+)\s*$') { $cur.Id = $Matches[1] }
            }
            if ($cur) { $steps += $cur }
            $steps
        }
        function script:Test-PassedStep($Lines) {
            @(script:Get-JobSteps $Lines 'retire-previous-revision' | Where-Object { $_.Name -eq $script:PassedName -and $_.If -match 'steps\.soak\.outputs\.passed' }).Count
        }
        function script:Test-SoakStep($Lines) {
            @(script:Get-JobSteps $Lines 'retire-previous-revision' | Where-Object { $_.Name -like $script:Pattern -and $_.Id -eq 'soak' }).Count
        }
    }
    It 'the passed-signal step name is the one the code uses' {
        $script:PassedName | Should -Be 'Re-authenticate after the soak'
    }
    It 'the real workflow: the re-authenticate step is in the job and runs only when steps.soak.outputs.passed is true' {
        script:Test-PassedStep (Get-Content -LiteralPath $script:Wf) | Should -Be 1
    }
    It 'a copy with the re-authenticate step renamed fails' {
        $lines = Get-Content -LiteralPath $script:Wf
        $m = $lines -replace '^(      - name: )Re-authenticate after the soak\s*$', '${1}Log in again'
        $m | Should -Not -Be $lines
        script:Test-PassedStep $m | Should -Be 0
    }
    It 'a copy with the re-authenticate condition changed fails' {
        $lines = Get-Content -LiteralPath $script:Wf
        $m = $lines -replace "^        if: steps\.soak\.outputs\.passed == 'true'\s*$", '        if: always()'
        $m | Should -Not -Be $lines
        script:Test-PassedStep $m | Should -Be 0
    }
    It 'the pattern is the one the code uses' {
        $script:Pattern | Should -Be 'Soak*15 minutes*'
    }
    It 'the real workflow: retire-previous-revision has exactly one step named like the pattern with id soak' {
        script:Test-SoakStep (Get-Content -LiteralPath $script:Wf) | Should -Be 1
    }
    It 'a copy with the step renamed fails (the check can fail)' {
        $m = (Get-Content -LiteralPath $script:Wf) -replace '^(      - name: )Soak.*15 minutes.*$', '${1}Soak -- fifteen minute check'
        $m | Should -Not -Be (Get-Content -LiteralPath $script:Wf)
        script:Test-SoakStep $m | Should -Be 0
    }
    It 'a copy with the soak id changed fails' {
        $lines = Get-Content -LiteralPath $script:Wf
        $m = $lines -replace '^        id: soak\s*$', '        id: soaked'
        $m | Should -Not -Be $lines
        script:Test-SoakStep $m | Should -Be 0
    }
}
