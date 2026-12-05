# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Tests for the one PowerShell copy of the trusted-CI rule (t/1049, Private/TrustedCiRule.ps1).
.DESCRIPTION
    The rule table is pinned on the shared function, and both callers (Test-ReleaseTrustedEvent in the release module and
    Test-TrustedEvent in deploy/azure/Test-DeployRoute.ps1) are shown to give the same answer for every case, so the two
    can no longer drift.
#>

$script:Cases = @(
    @{ E = 'push'; B = 'main'; T = $true }, @{ E = 'push'; B = 'epic/t1-hotfix'; T = $true }, @{ E = 'push'; B = 'epic/'; T = $true },
    @{ E = 'merge_group'; B = 'gh-readonly-queue/main/pr-1'; T = $true }, @{ E = 'merge_group'; B = ''; T = $true },
    @{ E = 'workflow_dispatch'; B = 'feature'; T = $true }, @{ E = 'workflow_dispatch'; B = ''; T = $true },
    @{ E = 'pull_request'; B = 'main'; T = $false }, @{ E = 'pull_request_target'; B = 'main'; T = $false },
    @{ E = 'push'; B = 'feature/x'; T = $false }, @{ E = 'push'; B = 'mainline'; T = $false }, @{ E = 'push'; B = 'Main'; T = $true },
    @{ E = ''; B = 'main'; T = $false }, @{ E = 'schedule'; B = 'main'; T = $false },
    @{ E = 'push'; B = 'epicfoo'; T = $false }, @{ E = 'push'; B = 'epic'; T = $false }, @{ E = 'push'; B = 'feature/epic/x'; T = $false }
)

BeforeAll {
    . "$PSScriptRoot/../scripts/AITriad/Private/TrustedCiRule.ps1"
    . "$PSScriptRoot/../deploy/azure/Test-DeployRoute.ps1"
    . "$PSScriptRoot/../scripts/AITriad/Private/TaxEditorRelease/Release.Classify.ps1"
}

Describe 'Test-TrustedCiEvent' -Tag 'unit' {
    It 'event <E> on <B> is trusted: <T>' -ForEach $script:Cases {
        Test-TrustedCiEvent -EventName $E -HeadBranch $B | Should -Be $T
    }
}

Describe 'both callers use the shared rule' -Tag 'unit' {
    It 'Test-TrustedEvent (deploy route) answers like the rule for <E> on <B>' -ForEach $script:Cases {
        Test-TrustedEvent -Event $E -Branch $B | Should -Be $T
    }
    It 'Test-ReleaseTrustedEvent (release module) answers like the rule for <E> on <B>' -ForEach $script:Cases {
        Test-ReleaseTrustedEvent -Event $E -HeadBranch $B | Should -Be $T
    }
}
