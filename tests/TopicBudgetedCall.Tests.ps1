# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

Describe 'Invoke-TopicBudgetedCall (t/3175)' -Tag 'topic','cost' {
    BeforeAll {
        Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
        $script:Part = @{ Part = 'taxonomy-proposal'; Model = 'gemini-3.6-flash'; InputTokens = 1000; ExpectedOutputTokens = 100; MaxOutputTokens = 400 }
    }

    BeforeEach {
        $script:Root = Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $null = New-TopicPack -Path $script:Root -Name 'Budget test' 6>$null
        $script:CallCount = 0
        $script:Caller = {
            $script:CallCount++
            [pscustomobject]@{
                Text = 'ok'
                Usage = [pscustomobject]@{ InputTokens = 1000; OutputTokens = 100; CachedTokens = 0; ThoughtsTokens = 0 }
            }
        }
    }

    It 'records actual usage and releases the stage lock' {
        $r = & (Get-Module AITriad) { param($P, $Root, $Call)
            Invoke-TopicBudgetedCall -Part $P -Command 'Invoke-TaxonomyProposal' -DataRoot $Root -Caller $Call
        } $script:Part $script:Root $script:Caller
        $r.Text | Should -Be 'ok'
        $script:CallCount | Should -Be 1
        $stage = (Get-RSTopicFlow -Path $script:Root)['stages']['6']
        $stage['calls'] | Should -Be 1
        [double]$stage['costUsd'] | Should -BeGreaterThan 0
        & (Get-Module RosettaStone) { param($P) Test-RSStageRunning -Path $P -Stage 6 } $script:Root | Should -BeFalse
    }

    It 'stops before the call when the high estimate crosses the budget' {
        & (Get-Module RosettaStone) { param($P)
            Update-RSSetupFlow -Path $P -Change { param($f) $f['budgetUsd'] = 0.0000001 }
        } $script:Root
        { & (Get-Module AITriad) { param($P, $Root, $Call)
            Invoke-TopicBudgetedCall -Part $P -Command 'Invoke-TaxonomyProposal' -DataRoot $Root -Caller $Call
        } $script:Part $script:Root $script:Caller } | Should -Throw '*above the*budget*'
        $script:CallCount | Should -Be 0
        $stage = (Get-RSTopicFlow -Path $script:Root)['stages']['6']
        $stageCalls = if ($stage) { $stage['calls'] } else { 0 }
        $stageCalls | Should -Be 0
        & (Get-Module RosettaStone) { param($P) Test-RSStageRunning -Path $P -Stage 6 } $script:Root | Should -BeFalse
    }

    It 'records a failed call and still releases the lock' {
        $failure = { $script:CallCount++; throw 'provider failed' }
        { & (Get-Module AITriad) { param($P, $Root, $Call)
            Invoke-TopicBudgetedCall -Part $P -Command 'Invoke-TaxonomyProposal' -DataRoot $Root -Caller $Call
        } $script:Part $script:Root $failure } | Should -Throw 'provider failed'
        $script:CallCount | Should -Be 1
        $stage = (Get-RSTopicFlow -Path $script:Root)['stages']['6']
        $stage['calls'] | Should -Be 1
        [double]$stage['costUsd'] | Should -BeGreaterThan 0.001
        & (Get-Module RosettaStone) { param($P) Test-RSStageRunning -Path $P -Stage 6 } $script:Root | Should -BeFalse
    }

    It 'cancels before the call with no spend recorded' {
        $cancel = Join-Path $script:Root 'cancel.flag'
        New-Item -ItemType File -Path $cancel | Out-Null
        $e = try {
            & (Get-Module AITriad) { param($P, $Root, $Call, $Cancel)
                Invoke-TopicBudgetedCall -Part $P -Command 'Invoke-TaxonomyProposal' -DataRoot $Root -Caller $Call -CancelFile $Cancel
            } $script:Part $script:Root $script:Caller $cancel
        } catch { $_ }
        $e.Exception.Data['TopicStatus'] | Should -Be 'Cancelled'
        $script:CallCount | Should -Be 0
        $stage = (Get-RSTopicFlow -Path $script:Root)['stages']['6']
        $stageCalls = if ($stage) { $stage['calls'] } else { 0 }
        $stageCalls | Should -Be 0
        & (Get-Module RosettaStone) { param($P) Test-RSStageRunning -Path $P -Stage 6 } $script:Root | Should -BeFalse
    }

    It 'continues after the budget is raised, with no stale stage lock' {
        & (Get-Module RosettaStone) { param($P)
            Update-RSSetupFlow -Path $P -Change { param($f) $f['budgetUsd'] = 0.0000001 }
        } $script:Root
        { & (Get-Module AITriad) { param($P, $Root, $Call)
            Invoke-TopicBudgetedCall -Part $P -Command 'Invoke-TaxonomyProposal' -DataRoot $Root -Caller $Call
        } $script:Part $script:Root $script:Caller } | Should -Throw '*above the*budget*'
        $script:CallCount | Should -Be 0
        & (Get-Module RosettaStone) { param($P)
            Update-RSSetupFlow -Path $P -Change { param($f) $f['budgetUsd'] = 1.0 }
        } $script:Root
        $r = & (Get-Module AITriad) { param($P, $Root, $Call)
            Invoke-TopicBudgetedCall -Part $P -Command 'Invoke-TaxonomyProposal' -DataRoot $Root -Caller $Call
        } $script:Part $script:Root $script:Caller
        $r.Text | Should -Be 'ok'
        $script:CallCount | Should -Be 1
        $stage = (Get-RSTopicFlow -Path $script:Root)['stages']['6']
        $stage['calls'] | Should -Be 1
        & (Get-Module RosettaStone) { param($P) Test-RSStageRunning -Path $P -Stage 6 } $script:Root | Should -BeFalse
    }

    It 'runs unchanged when the pack has no flow file' {
        $empty = Join-Path $TestDrive 'no-flow'
        $r = & (Get-Module AITriad) { param($P, $Root, $Call)
            Invoke-TopicBudgetedCall -Part $P -Command 'Invoke-TaxonomyProposal' -DataRoot $Root -Caller $Call
        } $script:Part $empty $script:Caller
        $r.Text | Should -Be 'ok'
        $script:CallCount | Should -Be 1
        Test-Path (Join-Path $empty 'setup' 'flow.json') | Should -BeFalse
    }
}
