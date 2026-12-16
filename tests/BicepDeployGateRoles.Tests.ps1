# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/2209 (release AK): #7190 declared the deploy identity's Blob Data Reader assignments over an `existing` loop of the gate
# containers. what-if and `az bicep build` accepted it; the deploy rejected the template ('containers/analytics is
# defined multiple times'), because the loop re-declared containers main.bicep already declares. These tests pin the shape that
# cannot do that, and keep the bicep's list in step with the gate script's list.
Describe 'main.bicep deploy-identity gate roles (t/2209)' {
    BeforeAll {
        $root = Split-Path $PSScriptRoot -Parent
        $script:Bicep = Get-Content -LiteralPath (Join-Path $root 'deploy' 'azure' 'main.bicep') -Raw
        $script:Gate = Get-Content -LiteralPath (Join-Path $root 'operations' 'devops' 'Invoke-BlobContainerGateCheck.ps1') -Raw
        $script:Pairs = @(
            @{ Name = 'analytics'; Symbol = 'analyticsContainer' }, @{ Name = 'staging-analytics'; Symbol = 'stagingAnalyticsContainer' },
            @{ Name = 'user-content'; Symbol = 'userContentContainer' }, @{ Name = 'staging-user-content'; Symbol = 'stagingUserContentContainer' },
            @{ Name = 'community'; Symbol = 'communityContainer' }, @{ Name = 'staging-community'; Symbol = 'stagingCommunityContainer' },
            @{ Name = 'brief-exports'; Symbol = 'briefExportsContainer' }, @{ Name = 'staging-brief-exports'; Symbol = 'stagingBriefExportsContainer' },
            # t/2178 criterion 7: the four topic containers join the gate.
            @{ Name = 'topics'; Symbol = 'topicsContainer' }, @{ Name = 'topics-published'; Symbol = 'topicsPublishedContainer' },
            @{ Name = 'staging-topics'; Symbol = 'stagingTopicsContainer' }, @{ Name = 'staging-topics-published'; Symbol = 'stagingTopicsPublishedContainer' }
        )
    }

    It 'never declares a container as `existing` (it would collide with the declared one at deploy time)' {
        $script:Bicep | Should -Not -Match "blobServices/containers@[0-9-]+'\s+existing"
    }

    It 'has one Reader assignment per gate container, scoped to the DECLARED container symbol' {
        foreach ($p in $script:Pairs) {
            $script:Bicep | Should -Match "resource\s+\w+\s+'Microsoft\.Authorization/roleAssignments@[0-9-]+'\s*=\s*if \(!empty\(deployIdentityObjectId\)\) \{\s*scope: $($p.Symbol)\s*name: guid\($($p.Symbol)\.id, deployIdentityObjectId, blobDataReaderRoleId\)"
            $script:Bicep | Should -Match "resource $($p.Symbol) 'Microsoft\.Storage/storageAccounts/blobServices/containers@[0-9-]+' = \{\s*parent: blobService\s*name: '$([regex]::Escape($p.Name))'"
        }
    }

    It "the gate script checks exactly these twelve containers" {
        $script:Pairs.Count | Should -Be 12
        foreach ($p in $script:Pairs) { $script:Gate | Should -Match "'$([regex]::Escape($p.Name))'" }
    }
}
