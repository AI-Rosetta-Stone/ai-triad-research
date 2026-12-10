# Tag: unit (t/1780)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    t/1780: the release revision list holds every revision, inactive ones included (`az containerapp revision list --all`), because step 9 retires
    the previous revision and that retired revision is the rollback target. A rollback to an inactive revision goes on; a name absent even from the
    full list still stops with P13. The serving-set readers filter on traffic or Active.
#>

BeforeAll {
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
}

Describe 'Get-ReleaseRevisions lists all revisions (t/1780)' -Tag 'unit' {
    It 'passes --all to az and maps an inactive revision with Active false and no traffic' {
        $seen = InModuleScope AITriad {
            $global:ArgsSeen = $null
            Mock Invoke-ReleaseAzJson { $global:ArgsSeen = @($Arguments); @(
                    [pscustomobject]@{ name = 'app--deploy-new'; properties = [pscustomobject]@{ active = $true; trafficWeight = 100; runningState = 'Running' } }
                    [pscustomobject]@{ name = 'app--deploy-old'; properties = [pscustomobject]@{ active = $false; trafficWeight = 0; runningState = 'Stopped' } }) }
            $ctx = [pscustomobject]@{ Facts = [pscustomobject]@{ ResourceGroup = 'rg' } }
            $revs = @(Get-ReleaseRevisions -Ctx $ctx -App 'app')
            [pscustomobject]@{ Args = $global:ArgsSeen; Revs = $revs }
        }
        $seen.Args | Should -Contain '--all'
        @($seen.Revs).Count | Should -Be 2
        ($seen.Revs | Where-Object Name -eq 'app--deploy-old').Active | Should -BeFalse
        ($seen.Revs | Where-Object Name -eq 'app--deploy-old').TrafficWeight | Should -Be 0
    }
}

Describe 'Invoke-ReleaseRollback target lookup (t/1780)' -Tag 'unit' {
    BeforeAll {
        function script:Roll([string]$Name, [bool]$Active) {
            InModuleScope AITriad -Parameters @{ N = $Name; A = $Active } {
                param($N, $A)
                Mock Invoke-ReleasePreflightStep { }
                Mock New-ReleaseStop { [System.Exception]::new("STOP: $Problem") }
                Mock Get-ReleaseRevisions { @([pscustomobject]@{ Name = 'app--deploy-new'; TrafficWeight = 100; Active = $true }, [pscustomobject]@{ Name = 'app--deploy-old'; TrafficWeight = 0; Active = $A }) }
                Mock Find-ReleaseExistingRun { throw 'REACHED-RUN-CHECK' }
                $ctx = [pscustomobject]@{ Facts = [pscustomobject]@{ ProdApp = 'app'; ResourceGroup = 'rg' } }
                try { $null = Invoke-ReleaseRollback -Ctx $ctx -RevisionName $N; 'returned' } catch { $_.Exception.Message + ' ' + ($_ | Out-String) }
            }
        }
    }
    It 'an inactive target (the revision step 9 retired) is accepted: the rollback goes on to the in-flight check' {
        script:Roll 'app--deploy-old' $false | Should -Match 'REACHED-RUN-CHECK'
    }
    It 'a target absent from the full list still stops with P13' {
        $m = script:Roll 'app--deploy-gone' $true
        $m | Should -Match 'does not exist'
        $m | Should -Not -Match 'REACHED-RUN-CHECK'
    }
}

Describe 'the stall message names a live revision (t/1780)' -Tag 'unit' {
    It 'Get-ReleaseRevisionStateText skips a newer retired revision' {
        $t = InModuleScope AITriad {
            Mock Get-ReleaseRevisions { @(
                    [pscustomobject]@{ Name = 'app--live'; Active = $true; TrafficWeight = 100; Provisioning = 'Provisioned'; RunningState = 'Running'; CreatedAt = [datetime]'2026-12-09' }
                    [pscustomobject]@{ Name = 'app--retired-newer'; Active = $false; TrafficWeight = 0; Provisioning = 'Provisioned'; RunningState = 'Stopped'; CreatedAt = [datetime]'2026-12-10' }) }
            Get-ReleaseRevisionStateText -Ctx ([pscustomobject]@{ Facts = [pscustomobject]@{ ProdApp = 'app'; StagingApp = 'app-s' } }) -Workflow 'deploy-azure.yml'
        }
        $t | Should -Match '^app--live:'
    }
}
