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
            $ctx = [pscustomobject]@{ Repo = 'o/r'; Warnings = [System.Collections.Generic.List[string]]::new(); RollbackTarget = 'rev-old'; CurrentStep = 'soak' }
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
        $global:SoakFake = @{ Steps = @((New-SoakStep 'Log in to Azure' 'success'), (New-SoakStep $global:SoakName 'success')); NoSteps = $false; Alert = $null; RunConclusion = 'success' }
        Mock Wait-ReleaseRun -ModuleName AITriad {
            $f = $global:SoakFake
            $rj = [pscustomobject]@{ name = 'retire-previous-revision'; conclusion = 'success' }
            if (-not $f.NoSteps) { $rj | Add-Member -NotePropertyName steps -NotePropertyValue @($f.Steps) }
            @{ Run = [pscustomobject]@{ conclusion = $f.RunConclusion; html_url = 'u' }; Jobs = @($rj, [pscustomobject]@{ name = 'tag-known-good'; conclusion = 'success' }) }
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
        # Line-based reader (powershell-yaml is not a dependency): the steps of one top-level job as @{ Name; Id }.
        function script:Get-JobSteps([string[]]$Lines, [string]$Job) {
            $in = $false; $steps = @(); $cur = $null
            foreach ($l in $Lines) {
                if (-not $in) { if ($l -match "^  $([regex]::Escape($Job)):\s*$") { $in = $true }; continue }
                if ($l -match '^  [A-Za-z0-9_-]+:\s*$') { break }   # the next job
                if ($l -match '^      - (?:name:\s*(.+?)\s*$|(\w+):)') {
                    if ($cur) { $steps += $cur }
                    $cur = @{ Name = $null; Id = $null }
                    if ($Matches[1]) { $cur.Name = $Matches[1].Trim("'", '"') }
                }
                elseif ($cur -and $l -match '^        name:\s*(.+?)\s*$') { $cur.Name = $Matches[1].Trim("'", '"') }
                elseif ($cur -and $l -match '^        id:\s*(\S+)\s*$') { $cur.Id = $Matches[1] }
            }
            if ($cur) { $steps += $cur }
            $steps
        }
        function script:Test-SoakStep($Lines) {
            @(script:Get-JobSteps $Lines 'retire-previous-revision' | Where-Object { $_.Name -like $script:Pattern -and $_.Id -eq 'soak' }).Count
        }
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
