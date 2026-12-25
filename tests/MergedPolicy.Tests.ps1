# t/3246: a merged policy stays in the registry but is never offered or listed again.

BeforeAll {
    . "$PSScriptRoot/DataRootIsolation.Helpers.ps1"
    $script:IsoRootDir = Enter-IsolatedDataRoot
    Import-Module "$PSScriptRoot/../scripts/AITriad/AITriad.psm1" -Force
    Assert-DataRootIsolated -Root $script:IsoRootDir
}

AfterAll {
    Exit-IsolatedDataRoot
}

Describe 'merged policies (t/3246)' {
    BeforeAll {
        $script:Dir = Join-Path $TestDrive 'Origin'
        New-Item -ItemType Directory -Path $script:Dir | Out-Null
        @{ policies = @(
                @{ id = 'pol-1'; action = 'Kept action'; source_povs = @('safetyist'); member_count = 1; status = 'active' }
                @{ id = 'pol-2'; action = 'Retired action'; source_povs = @('safetyist'); member_count = 0; status = 'merged'; merged_into = 'pol-1' }
                @{ id = 'pol-3'; action = 'Retired twice'; source_povs = @('safetyist'); member_count = 0; status = 'merged'; merged_into = 'pol-2' }
                @{ id = 'pol-4'; action = 'Loop a'; source_povs = @(); member_count = 0; status = 'merged'; merged_into = 'pol-5' }
                @{ id = 'pol-5'; action = 'Loop b'; source_povs = @(); member_count = 0; status = 'merged'; merged_into = 'pol-4' }
            )
        } | ConvertTo-Json -Depth 5 | Set-Content (Join-Path $script:Dir 'policy_actions.json')
    }

    It 'leaves merged policies out of a listing' {
        InModuleScope AITriad -Parameters @{ Dir = $script:Dir } {
            Mock Get-TaxonomyDir { $Dir }
            @(Get-Policy).Id | Should -Be @('pol-1')
            @(Get-Policy -Keyword 'Retired').Count | Should -Be 0
        }
    }

    It 'still returns a merged policy asked for by ID' {
        InModuleScope AITriad -Parameters @{ Dir = $script:Dir } {
            Mock Get-TaxonomyDir { $Dir }
            (Get-Policy -Id 'pol-2').Status | Should -Be 'merged'
        }
    }

    It 'leaves merged policies out of the summary prompt block' {
        InModuleScope AITriad -Parameters @{ Dir = $script:Dir } {
            Mock Get-TaxonomyDir { $Dir }
            $Block = Get-PipelinePolicyBlock
            $Block | Should -Match 'pol-1: Kept action'
            $Block | Should -Not -Match 'pol-2'
        }
    }

    It 'follows merged_into through a chain and stops on a loop' {
        InModuleScope AITriad -Parameters @{ Dir = $script:Dir } {
            $Policies = (Get-Content -Raw (Join-Path $Dir 'policy_actions.json') | ConvertFrom-Json).policies
            Resolve-MergedPolicyId -Policies $Policies -Id 'pol-3' | Should -Be 'pol-1'
            Resolve-MergedPolicyId -Policies $Policies -Id 'pol-1' | Should -Be 'pol-1'
            Resolve-MergedPolicyId -Policies $Policies -Id 'pol-4' | Should -BeIn @('pol-4', 'pol-5')
        }
    }
}
