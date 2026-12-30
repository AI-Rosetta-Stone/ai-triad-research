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

Describe 'the registry clean-up keeps merged policies (t/3289)' {
    It 'leaves a merged entry unchanged after -Fix over the whole corpus, and reports a node that still points at it' {
        InModuleScope AITriad -Parameters @{ Fillers = (Join-Path $PSScriptRoot 'PolicyPovFixture.ps1') } {
            $Dir = Join-Path $TestDrive 'merged-fix'
            $null = New-Item -ItemType Directory -Path $Dir
            # pol-002 and pol-004 were merged into pol-001. sit-a's link moved; sit-b still points at pol-004.
            @{ _schema_version = '1.0.0'; last_modified = '2026-12-24'; nodes = @(
                    @{ id = 'sit-a'; graph_attributes = @{ policy_actions = @(@{ action = 'p1'; framing = 'f'; policy_id = 'pol-001' }) } }
                    @{ id = 'sit-b'; graph_attributes = @{ policy_actions = @(@{ action = 'p4'; framing = 'f'; policy_id = 'pol-004' }) } }
                ) } | ConvertTo-Json -Depth 20 | Set-Content (Join-Path $Dir 'situations.json')
            @{ policies = @(
                    @{ id = 'pol-001'; action = 'p1'; source_povs = @(); member_count = 0; status = 'active' }
                    @{ id = 'pol-002'; action = 'p2'; source_povs = @('safetyist'); member_count = 3; status = 'merged'; merged_into = 'pol-001' }
                    @{ id = 'pol-003'; action = 'unused'; source_povs = @(); member_count = 0; status = 'active' }
                    @{ id = 'pol-004'; action = 'p4'; source_povs = @('skeptic'); member_count = 2; status = 'merged'; merged_into = 'pol-001' }
                ) } | ConvertTo-Json -Depth 20 | Set-Content (Join-Path $Dir 'policy_actions.json')
            . $Fillers; Add-PolicyPovFillers -Dir $Dir
            Mock Get-TaxonomyDir { $Dir }
            Mock Write-Utf8NoBom { Set-Content -Path $Path -Value $Value -Encoding utf8 }

            $Out = Update-PolicyRegistry -Fix -PassThru 3>&1 6>$null
            @($Out | Where-Object { $_ -is [System.Management.Automation.WarningRecord] }) -join "`n" | Should -Match 'pol-004 was merged into pol-001.*sit-b'

            $After = @((Get-Content -Raw (Join-Path $Dir 'policy_actions.json') | ConvertFrom-Json).policies)
            $After.id | Should -Be @('pol-001', 'pol-002', 'pol-004')
            $Merged = $After | Where-Object id -EQ 'pol-002'
            $Merged.status, $Merged.merged_into, $Merged.member_count | Should -Be @('merged', 'pol-001', 3)
            ($After | Where-Object id -EQ 'pol-004').member_count | Should -Be 2

            $Check = Get-PolicyRegistryIssues -RegistryPath (Join-Path $Dir 'policy_actions.json') `
                -PolicyRefs @{ 'pol-001' = @('sit-a'); 'pol-004' = @('sit-b') } -ActualCounts @{ 'pol-001' = 1; 'pol-004' = 1 }
            @($Check.Issues.Check) | Should -Be @('MergedRef')
        }
    }
}

Describe 'no policy file (t/3837)' {
    It 'is no error when no node names a policy' {
        InModuleScope AITriad -Parameters @{ Path = (Join-Path $TestDrive 'absent.json') } {
            $Check = Get-PolicyRegistryIssues -RegistryPath $Path -PolicyRefs @{} -ActualCounts @{}
            @($Check.Issues).Count | Should -Be 0
            $Check.ChecksRun, $Check.Passed | Should -Be @(1, 1)
            $Check.Registry | Should -BeNullOrEmpty
        }
    }

    It 'is an error when a node names a policy' {
        InModuleScope AITriad -Parameters @{ Path = (Join-Path $TestDrive 'absent.json') } {
            $Check = Get-PolicyRegistryIssues -RegistryPath $Path -PolicyRefs @{ 'pol-001' = @('sit-a') } -ActualCounts @{ 'pol-001' = 1 }
            @($Check.Issues.Check) | Should -Be @('Registry')
            $Check.Issues[0].Severity | Should -Be 'Error'
            $Check.Passed | Should -Be 0
        }
    }
}
