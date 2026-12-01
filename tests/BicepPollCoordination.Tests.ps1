# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/860, t/510: POLL_COORDINATION_CONTAINER. Prod keeps the server's own default literal ('poll-coordination'), so prod is unchanged;
# staging gets its own staging- container (the container-var isolation gate requires the prefix), a container-scoped Blob Data
# Contributor grant for the staging app only, and NOTHING is created for prod. Static parse of the real main.bicep.

BeforeAll {
    $script:Bicep = Get-Content (Join-Path $PSScriptRoot '..' 'deploy' 'azure' 'main.bicep') -Raw
    function Get-Block([string]$VarName) {
        if ($script:Bicep -notmatch "(?s)var $VarName\s*=\s*\[(.*?)\n\]") { throw "var $VarName block not found in main.bicep" }
        $Matches[1]
    }
}

Describe 'poll-lease coordination container (t/860, t/510)' {
    It 'prod (baseEnv) names the literal poll-coordination, the server default' {
        (Get-Block 'baseEnv') | Should -Match "\{ name: 'POLL_COORDINATION_CONTAINER', value: 'poll-coordination' \}"
    }

    It 'staging overrides it with the param, whose default starts with staging-' {
        (Get-Block 'stagingEnvOverrides') | Should -Match "\{ name: 'POLL_COORDINATION_CONTAINER', value: pollCoordinationContainerStaging \}"
        $script:Bicep | Should -Match "(?m)^param pollCoordinationContainerStaging string = 'staging-poll-coordination'\s*$"
    }

    It 'the staging container resource carries exactly the param default as its name' {
        $script:Bicep | Should -Match "(?s)resource stagingPollCoordinationContainer 'Microsoft\.Storage/storageAccounts/blobServices/containers@[^']+' = \{\s*parent: blobService\s*name: 'staging-poll-coordination'\s*properties: \{\s*publicAccess: 'None'"
    }

    It 'the grant is Blob Data Contributor, scoped to that container, for the staging app only' {
        $m = [regex]::Match($script:Bicep, "(?s)resource blobRoleAssignmentStagingPollCoordination '[^']+' = \{(.*?)\n\}")
        $m.Success | Should -BeTrue
        $m.Groups[1].Value | Should -Match 'scope: stagingPollCoordinationContainer'
        $m.Groups[1].Value | Should -Match 'principalId: containerAppStaging\.identity\.principalId'
        $m.Groups[1].Value | Should -Match 'blobDataContributorRoleId'
        $m.Groups[1].Value | Should -Not -Match 'containerApp\.identity'
    }

    It 'prod gets no poll-coordination container and no grant' {
        ([regex]::Matches($script:Bicep, "(?m)^resource \w*[Pp]ollCoordination\w* ")).Count | Should -Be 2 -Because 'only the staging container and its staging grant'
        $script:Bicep | Should -Not -Match "name: 'poll-coordination'\s*\r?\n\s*properties"
    }
}

Describe 'the staging poll-coordination parameter is pinned (t/860, Security on #5702)' {
    It 'allows only staging-poll-coordination, the one container the staging app holds a grant on' {
        $bicep = Get-Content (Join-Path $PSScriptRoot '..' 'deploy' 'azure' 'main.bicep') -Raw
        $bicep | Should -Match "(?s)@allowed\(\[\s*'staging-poll-coordination'\s*\]\)\s*\r?\nparam pollCoordinationContainerStaging string = 'staging-poll-coordination'"
    }
}
