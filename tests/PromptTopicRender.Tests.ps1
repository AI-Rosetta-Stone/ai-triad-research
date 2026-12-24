# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

# t/2755: the converted prompt files render from the topic. That the AI topic's text is unchanged is PromptParity.Tests.ps1's job;
# this file checks the other side: rendered for a fixture topic, they name its camps and none of the AI camps.

BeforeAll {
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    $script:Pack = Join-Path $PSScriptRoot '..' 'lib' 'topic' '__fixtures__' 'two-pack' 'pack-a'
}

Describe 'Converted prompts render for a fixture topic (t/2755)' {
    It '<Name> names the fixture camps and no AI camp' -ForEach @(
        @{ Name = 'graph-query' }
        @{ Name = 'graph-query-schema' }
        @{ Name = 'ingestion-priority' }
        @{ Name = 'taxonomy-proposal' }
        @{ Name = 'triad-dialogue-synthesis' }
        @{ Name = 'hierarchy-proposal' }
        @{ Name = 'disagreement-type-classification' }
        @{ Name = 'topic-frequency-label' }
    ) {
        $Text = InModuleScope AITriad -Parameters @{ N = $Name; P = $script:Pack } {
            param($N, $P)
            $script:PromptCache = @{}; $script:PromptFragmentCache = @{}
            $Context = Get-AITriadTopicContext -DataRoot $P
            Get-Prompt -Name $N -TopicContext $Context -AllowUnresolved -WarningAction SilentlyContinue
        }
        $Text | Should -Match '(?i)builder|bld-'
        $Text | Should -Not -Match '\{\{(TOPIC_NAME|TOPIC_DOMAIN|CAMP_|SLOT:|EACH_CAMP)'
        # Lines still carrying AI example text (node ids, the claimant examples) are the next step of t/2755.
        $Rest = @($Text -split "`n" | Where-Object { $_ -notmatch '"claimant"|\b(acc|saf|skp)-(beliefs|desires|intentions)-\d|camp-specific standardized form' })
        ($Rest -join "`n") | Should -Not -Match '(?i)accelerationist|safetyist|skeptic|\bacc-|\bsaf-|\bskp-'
    }
}

Describe 'A CRLF working copy of a token prompt renders with one line ending (t/2755, t/2752#16)' {
    It 'has no carriage return left' {
        Set-Content -LiteralPath (Join-Path $TestDrive 'crlf.prompt') -Value "A`r`n{{SLOT:campBlock:graph-query}}`r`nB" -NoNewline
        $Text = InModuleScope AITriad -Parameters @{ D = "$TestDrive" } {
            param($D)
            $script:PromptCache = @{}
            Get-Prompt -Name 'crlf' -PromptsDir $D
        }
        $Text | Should -Not -Match "`r"
        $Text | Should -Match '\*\*Accelerationist\*\*'
    }
}
Describe 'Number words and domain phrases follow the topic (t/2755, t/3105)' {
    It '<Name> holds no AI wording for a fixture topic where its tokens were added' -ForEach @(
        'attribute-extraction', 'attribute-extraction-single', 'disagreement-type-classification', 'edge-discovery', 'edge-discovery-batch', 'edge-discovery-single',
        'edge-rationale-backfill', 'edge-weight-evaluation', 'entity-link-judge', 'fallacy-analysis', 'graph-query', 'ingestion-priority', 'pov-aphorism',
        'situation-candidates', 'taxonomy-proposal', 'topic-frequency-label', 'triad-dialogue-synthesis', 'triad-dialogue-system' | ForEach-Object { @{ Name = $_ } }
    ) {
        $Text = InModuleScope AITriad -Parameters @{ N = $Name; P = $script:Pack } {
            param($N, $P)
            $script:PromptCache = @{}; $script:PromptFragmentCache = @{}
            Get-Prompt -Name $N -TopicContext (Get-AITriadTopicContext -DataRoot $P) -AllowUnresolved -WarningAction SilentlyContinue
        }
        $Text | Should -Not -Match '(?i)\bAI[- ](policy|debate|discourse|Triad)\b'
        $Text | Should -Not -Match '\{\{(TOPIC_|CAMP_|SLOT:|EACH_CAMP)'
    }
}