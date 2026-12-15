# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/2186 step 2: the prod app's ACCOUNT-scope Blob Data Contributor assignment is gone from main.bicep, and the four container-scoped
# ones it needs are still declared (a removal without them would give the prod app no blob access at all).
Describe 'main.bicep prod app storage roles (t/2186 step 2)' {
    BeforeAll {
        $root = Split-Path $PSScriptRoot -Parent
        $script:Bicep = Get-Content -LiteralPath (Join-Path $root 'deploy' 'azure' 'main.bicep') -Raw
    }

    It 'declares no roleAssignment whose scope is the storage account itself' {
        $script:Bicep | Should -Not -Match "(?s)roleAssignments@[0-9-]+'\s*=\s*(?:if \([^)]*\)\s*)?\{\s*scope:\s*storageAccount\s"
        $script:Bicep | Should -Not -Match 'resource blobRoleAssignment '
    }

    It 'still gives the prod app Contributor on each of its four containers' {
        foreach ($c in 'userContentContainer', 'communityContainer', 'analyticsContainer', 'briefExportsContainer') {
            $script:Bicep | Should -Match "scope: $c\s*name: guid\($c\.id, containerApp\.id, blobDataContributorRoleId\)"
        }
    }
}
