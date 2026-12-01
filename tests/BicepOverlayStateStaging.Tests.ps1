# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/554, t/503: staging's overlay-state container and a Blob Data Contributor grant scoped to it for the staging app only
# (PI-approved staging grant, t/554#18). Prod's 'overlay-state' container and grant are NOT approved, so none may be declared,
# and OVERLAY_SHARED_STATE_ENABLED stays unset in both environments until the TL's staging go. Static parse of the real main.bicep.

BeforeAll {
    $script:Bicep = Get-Content (Join-Path $PSScriptRoot '..' 'deploy' 'azure' 'main.bicep') -Raw
    function Get-Block([string]$VarName) {
        if ($script:Bicep -notmatch "(?s)var $VarName\s*=\s*\[(.*?)\n\]") { throw "var $VarName block not found in main.bicep" }
        $Matches[1]
    }
}

Describe 'staging overlay-state container (t/554)' {
    It 'staging names staging-overlay-state and prod keeps the literal overlay-state' {
        (Get-Block 'stagingEnvOverrides') | Should -Match "\{ name: 'AZURE_OVERLAY_STATE_CONTAINER', value: 'staging-overlay-state' \}"
        (Get-Block 'baseEnv') | Should -Match "\{ name: 'AZURE_OVERLAY_STATE_CONTAINER', value: 'overlay-state' \}"
    }

    It 'the staging container resource carries exactly that name, private' {
        $script:Bicep | Should -Match "(?s)resource stagingOverlayStateContainer 'Microsoft\.Storage/storageAccounts/blobServices/containers@[^']+' = \{\s*parent: blobService\s*name: 'staging-overlay-state'\s*properties: \{\s*publicAccess: 'None'"
    }

    It 'the grant is Blob Data Contributor, scoped to that container, for the staging app only' {
        $m = [regex]::Match($script:Bicep, "(?s)resource blobRoleAssignmentStagingOverlayState '[^']+' = \{(.*?)\n\}")
        $m.Success | Should -BeTrue
        $m.Groups[1].Value | Should -Match '(?m)^\s*scope: stagingOverlayStateContainer\s*$'
        $m.Groups[1].Value | Should -Match 'principalId: containerAppStaging\.identity\.principalId'
        $m.Groups[1].Value | Should -Match 'blobDataContributorRoleId'
        $m.Groups[1].Value | Should -Not -Match 'containerApp\.identity'
    }

    It 'prod gets no overlay-state container and no grant (not approved)' {
        ([regex]::Matches($script:Bicep, "(?m)^resource \w*[Oo]verlayState\w* ")).Count | Should -Be 2 -Because 'only the staging container and its staging grant'
        $script:Bicep | Should -Not -Match "name: 'overlay-state'\s*\r?\n\s*properties"
    }

    It 'OVERLAY_SHARED_STATE_ENABLED is set in neither environment' {
        $script:Bicep | Should -Not -Match "name: 'OVERLAY_SHARED_STATE_ENABLED'"
    }
}
