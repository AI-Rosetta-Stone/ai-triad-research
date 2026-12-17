# Tag: unit (t/2393)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    -Resume over a prod run that already finished without success stops with a Precondition naming the run, its conclusion and the go (t/2393).
.DESCRIPTION
    Release AP: after a GateRefused prod run, -Resume re-attached to the finished run and re-judged it, never reading -Go. The stop says so and points at a fresh -StatePath.
    Nothing here dispatches; Get-ReleaseRun is mocked.
#>

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $script:IsoRoot = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    Assert-DataRootIsolated -Root $script:IsoRoot
}

AfterAll {
    Remove-Module AITriad -Force -ErrorAction SilentlyContinue
    Exit-IsolatedDataRoot
}

Describe 'Assert-ReleaseResumeNotFinishedFailed (t/2393)' -Tag 'unit' {
    BeforeAll {
        $script:Sha = 'c07d3009dd55bcc4bc49aab0d4e9c8469a3bea63'
        function script:Invoke-Assert([hashtable]$StepState, [string]$RunStatus, [string]$Conclusion, [string]$Go = 't/2391#5 c07d3009dd55bcc4bc49aab0d4e9c8469a3bea63', [hashtable]$State = @{ go = @{ ref = 't/2391#4 c07d3009dd55bcc4bc49aab0d4e9c8469a3bea63' } }) {
            InModuleScope AITriad -Parameters @{ SS = $StepState; RS = $RunStatus; C = $Conclusion; G = $Go; St = $State; Sha = $script:Sha } {
                param($SS, $RS, $C, $G, $St, $Sha)
                Mock Get-ReleaseRun { [pscustomobject]@{ id = $RunId; status = $RS; conclusion = $C } }
                $ctx = [pscustomobject]@{ Repo = 'AI-Rosetta-Stone/ai-triad-research'; State = $St; CurrentStep = 'prodpreflight' }
                try { Assert-ReleaseResumeNotFinishedFailed -Ctx $ctx -Sha $Sha -StepState $SS -GoRef $G; [pscustomobject]@{ Threw = $false; Message = ''; Class = '' } }
                catch { [pscustomobject]@{ Threw = $true; Message = $_.Exception.Message; Class = $(if ($_.TargetObject -is [System.Collections.IDictionary]) { "$($_.TargetObject['Class'])" } else { '' }) } }
            }
        }
    }

    It 'a recorded run that finished with a failure stops, naming the run, its conclusion, the go it sent and the go now named' {
        $r = script:Invoke-Assert @{ runId = '49936453173' } 'completed' 'failure'
        $r.Threw | Should -BeTrue
        $r.Class | Should -BeIn @('Precondition', '')
        $r.Message | Should -Match '49936453173'
        $r.Message | Should -Match "finished 'failure'"
        $r.Message | Should -Match 't/2391#4'
        $r.Message | Should -Match 't/2391#5'
        $r.Message | Should -Match 'never dispatches a second time'
        $r.Message | Should -Match '-StatePath'
    }

    It 'cancelled and other non-success conclusions stop too' {
        (script:Invoke-Assert @{ runId = '1' } 'completed' 'cancelled').Threw | Should -BeTrue
        (script:Invoke-Assert @{ runId = '1' } 'completed' 'timed_out').Threw | Should -BeTrue
    }

    It 'a run still in progress is re-attached as before' {
        (script:Invoke-Assert @{ runId = '1' } 'in_progress' '').Threw | Should -BeFalse
        (script:Invoke-Assert @{ runId = '1' } 'queued' '').Threw | Should -BeFalse
    }

    It 'a run that finished successfully is re-attached as before' {
        (script:Invoke-Assert @{ runId = '1' } 'completed' 'success').Threw | Should -BeFalse
    }

    It 'no recorded run id (only a dispatchedAt) passes without reading any run' {
        (script:Invoke-Assert @{ dispatchedAt = '2026-12-16T23:56:27Z' } 'completed' 'failure').Threw | Should -BeFalse
    }

    It 'with no go recorded and no -Go given the stop still names both as absent' {
        $r = script:Invoke-Assert @{ runId = '7' } 'completed' 'failure' '' @{}
        $r.Threw | Should -BeTrue
        $r.Message | Should -Match '\(none recorded\)'
        $r.Message | Should -Match '\(no -Go given\)'
    }

    It 'the cmdlet calls it on the re-attach path, before it logs the re-attach' {
        $src = Get-Content -Raw (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'Public' 'Deploy-TaxEditorRelease.ps1')
        $src | Should -Match '(?s)prodState\[''dispatchedAt''\]\) \{\s*Assert-ReleaseResumeNotFinishedFailed .{0,120}\s*Write-ReleaseLog -Ctx \$ctx -Event ''resume'''
    }
}
