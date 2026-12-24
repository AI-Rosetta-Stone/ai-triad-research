# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/2958: the staging/prod parity ALERT must distinguish direction. A digest mismatch alone is not
# an alert: when staging is AHEAD of prod (the normal between-releases state -- staging deploys
# first, prod promotes later) the skew issue is a false alarm and must stay silent. Only behind-prod
# or diverged-histories may open/escalate. Get-ParityDirectionVerdict is the pure decision core
# (no Azure, no git -- the merge-base test is injected), same pattern as the t/4932 scripts.

BeforeAll {
    . (Join-Path $PSScriptRoot '..' 'operations' 'devops' 'Test-ProdStagingDigestParity.ps1')
}

Describe 'Get-ParityDirectionVerdict (t/2958)' {
    It 'equal SHAs -> equal; merge-base is never consulted (short-circuit)' {
        $v = Get-ParityDirectionVerdict -ProdDeploySha 'abc123' -StagingDeploySha 'abc123' `
            -GitMergeBaseFn { throw 'must not be called when the SHAs are equal' }
        $v.Direction | Should -Be 'equal'
    }

    It 'merge-base exit 0 (prod SHA is an ancestor of staging SHA) -> staging AHEAD, silent' {
        $v = Get-ParityDirectionVerdict -ProdDeploySha 'aaa111' -StagingDeploySha 'bbb222' `
            -GitMergeBaseFn { param($Ancestor, $Descendant) if ($Ancestor -ne 'aaa111' -or $Descendant -ne 'bbb222') { throw "wrong arg order: $Ancestor|$Descendant" }; 0 }
        $v.Direction | Should -Be 'ahead'
    }

    It 'merge-base exit 1 (not an ancestor) -> behind-or-divergent (the alert arm)' {
        $v = Get-ParityDirectionVerdict -ProdDeploySha 'aaa111' -StagingDeploySha 'bbb222' `
            -GitMergeBaseFn { param($Ancestor, $Descendant) 1 }
        $v.Direction | Should -Be 'behind-or-divergent'
        $v.Message | Should -Match 'behind|diverged'
    }

    It 'merge-base exit 128 (a SHA does not resolve) -> undeterminable, fail closed' {
        $v = Get-ParityDirectionVerdict -ProdDeploySha 'aaa111' -StagingDeploySha 'not-a-sha' `
            -GitMergeBaseFn { param($Ancestor, $Descendant) 128 }
        $v.Direction | Should -Be 'undeterminable'
    }

    It 'missing prod SHA -> undeterminable (fail closed, never a silent pass)' {
        $v = Get-ParityDirectionVerdict -ProdDeploySha '' -StagingDeploySha 'bbb222' `
            -GitMergeBaseFn { throw 'must not be called when a SHA is missing' }
        $v.Direction | Should -Be 'undeterminable'
    }

    It 'missing staging SHA -> undeterminable' {
        $v = Get-ParityDirectionVerdict -ProdDeploySha 'aaa111' -StagingDeploySha '' `
            -GitMergeBaseFn { throw 'must not be called when a SHA is missing' }
        $v.Direction | Should -Be 'undeterminable'
    }

    It 'both SHAs missing -> undeterminable' {
        $v = Get-ParityDirectionVerdict -ProdDeploySha '' -StagingDeploySha '' `
            -GitMergeBaseFn { throw 'must not be called when both SHAs are missing' }
        $v.Direction | Should -Be 'undeterminable'
    }

    It 'SHAs present but no merge-base function supplied -> undeterminable, never a crash' {
        $v = Get-ParityDirectionVerdict -ProdDeploySha 'aaa111' -StagingDeploySha 'bbb222'
        $v.Direction | Should -Be 'undeterminable'
    }

    It 'carries the SHAs it decided on (evidence for the issue body)' {
        $v = Get-ParityDirectionVerdict -ProdDeploySha 'aaa111' -StagingDeploySha 'bbb222' `
            -GitMergeBaseFn { param($Ancestor, $Descendant) 1 }
        $v.ProdDeploySha | Should -Be 'aaa111'
        $v.StagingDeploySha | Should -Be 'bbb222'
    }

    It 'includes the live az read failure reason when DEPLOY_SHA is missing' {
        $v = Get-ParityDirectionVerdict -ProdDeploySha '' -StagingDeploySha 'bbb222' `
            -ProdReason 'az containerapp revision list failed for prod (exit 1): forbidden'
        $v.Message | Should -Match 'DEPLOY_SHA missing for prod.*az containerapp revision list failed.*forbidden'
    }
}

Describe 'Test-DeployShaFormat' {
    It 'accepts only 7-40 lowercase hexadecimal characters' {
        Test-DeployShaFormat -Sha 'abcdef0' | Should -BeTrue
        Test-DeployShaFormat -Sha 'ffffffffffffffffffffffffffffffffffffffff' | Should -BeTrue
        Test-DeployShaFormat -Sha 'abcdef' | Should -BeFalse
        Test-DeployShaFormat -Sha 'ABCDEF0' | Should -BeFalse
        Test-DeployShaFormat -Sha 'abcdefg' | Should -BeFalse
    }
}
