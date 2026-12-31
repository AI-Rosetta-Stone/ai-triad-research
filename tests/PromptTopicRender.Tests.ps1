# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

# t/2755: the converted prompt files render from the topic. That the AI topic's text is unchanged is PromptParity.Tests.ps1's job;
# this file checks the other side: rendered for a fixture topic, they name its camps and none of the AI camps.

BeforeAll {
    # t/3840: the tests that expect the AI names must not take the topic of whatever data root the job sets.
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $script:IsoRootDir = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    Assert-DataRootIsolated -Root $script:IsoRootDir
    $script:Pack = Join-Path $PSScriptRoot '..' 'lib' 'topic' '__fixtures__' 'two-pack' 'pack-a'
}

AfterAll {
    Exit-IsolatedDataRoot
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
        'attribute-extraction', 'disagreement-type-classification', 'edge-discovery', 'edge-discovery-batch', 'edge-rationale-backfill', 'edge-weight-evaluation', 'entity-link-judge', 'fallacy-analysis', 'graph-query', 'ingestion-priority', 'pov-aphorism',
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

Describe 'Worked examples and camp schemas follow the topic (t/2755)' {
    It '<Name> holds no AI camp, node id or worked example for a fixture topic' -ForEach @(
        @{ Name = 'attribute-extraction' }
        @{ Name = 'edge-discovery' }
        @{ Name = 'policy-actions' }
        @{ Name = 'situation-candidates-schema' }
    ) {
        $Text = InModuleScope AITriad -Parameters @{ N = $Name; P = $script:Pack } {
            param($N, $P)
            $script:PromptCache = @{}; $script:PromptFragmentCache = @{}
            Get-Prompt -Name $N -TopicContext (Get-AITriadTopicContext -DataRoot $P) -AllowUnresolved -WarningAction SilentlyContinue
        }
        $Text | Should -Not -Match '(?i)accelerationist|safetyist|skeptic|\b(acc|saf|skp)-|WORKED EXAMPLE|AI is complex'
    }
    It 'the situation schema asks a fixture topic for each of its camps' {
        $Camps = InModuleScope AITriad -Parameters @{ P = $script:Pack } {
            param($P)
            $script:PromptCache = @{}
            $Context = Get-AITriadTopicContext -DataRoot $P
            $Text = Get-Prompt -Name 'situation-candidates-schema' -TopicContext $Context
            $Json = [regex]::Match($Text, '(?s)```json\s*(.*?)```').Groups[1].Value | ConvertFrom-Json
            @{ Asked = @($Json.candidates[0].interpretations.PSObject.Properties.Name); Want = @($Context.Manifest['camps'] | ForEach-Object { $_['key'] }) }
        }
        $Camps.Asked | Should -Be $Camps.Want
    }
}

Describe 'Camp descriptions, JSON shapes and "and safety" follow the topic (t/2755, t/3142)' {
    BeforeAll {
        function script:Get-PackPrompt {
            param([string]$Name)
            InModuleScope AITriad -Parameters @{ N = $Name; P = $script:Pack } {
                param($N, $P)
                $script:PromptCache = @{}; $script:PromptFragmentCache = @{}
                Get-Prompt -Name $N -TopicContext (Get-AITriadTopicContext -DataRoot $P) -AllowUnresolved -WarningAction SilentlyContinue
            }
        }
        function script:Get-KeyPath {
            # The distinct property paths of a parsed JSON value; a leading camp key in a name counts as the same name.
            param($Value, [string]$At = '')
            if ($Value -is [array]) { return @($Value | ForEach-Object { Get-KeyPath $_ "$At[]" }) }
            if ($Value -isnot [pscustomobject]) { return @($At) }
            @($Value.PSObject.Properties | ForEach-Object { Get-KeyPath $_.Value "$At/$($_.Name -replace '^[a-z]+_(?=\d+$)', 'camp_')" })
        }
    }
    It '<Name> names no AI camp for a fixture topic' -ForEach @(
        'metadata-extraction', 'pov-aphorism', 'situation-candidates', 'policy-actions', 'fol-clause-classify', 'hierarchy-proposal-schema', 'topic-frequency-label-schema',
        'triad-dialogue-synthesis', 'triad-dialogue-schema', 'edge-discovery-schema', 'edge-discovery-batch-schema', 'edge-rationale-backfill' | ForEach-Object { @{ Name = $_ } }
    ) {
        $Text = Get-PackPrompt $Name
        $Text | Should -Not -Match '(?i)accelerationist|safetyist|skeptic\b(?!")|\b(acc|saf|skp)-|and safety|/safety|AI Triad|SLOT_ELSE|\{\{CAMP'
    }
    It '<Name> carries the authored camp wording of a fixture topic' -ForEach @(
        @{ Name = 'pov-aphorism'; From = 'voice' }
        @{ Name = 'situation-candidates'; From = 'voice' }
        @{ Name = 'metadata-extraction'; From = 'description' }
    ) {
        # pack-a authors campVoice and no campClassificationGuidance, so classification falls back to the manifest description.
        $Values = if ($From -eq 'voice') { @((Get-Content -Raw (Join-Path $script:Pack 'wording' 'wording.json') | ConvertFrom-Json).slots.campVoice.PSObject.Properties.Value) }
        else { @((Get-Content -Raw (Join-Path $script:Pack 'topic.json') | ConvertFrom-Json).camps.description) }
        $Text = Get-PackPrompt $Name
        $Values.Count | Should -Be 3
        foreach ($V in $Values) { $Text | Should -Match ([regex]::Escape($V.TrimEnd('.'))) }
    }
    It '<Name> has the same JSON structure for the AI topic and a fixture topic' -ForEach @(
        @{ Name = 'hierarchy-proposal-schema' }
        @{ Name = 'topic-frequency-label-schema' }
    ) {
        $Ai = InModuleScope AITriad -Parameters @{ N = $Name } {
            param($N)
            $script:PromptCache = @{}
            Get-Prompt -Name $N -WarningAction SilentlyContinue
        }
        $Parsed = @($Ai, (Get-PackPrompt $Name) | ForEach-Object { [regex]::Match($_, '(?sm)^\{.*^\}').Value | ConvertFrom-Json })
        $Want = @(Get-KeyPath $Parsed[0] | ForEach-Object { $_ } | Sort-Object -Unique)
        $Got = @(Get-KeyPath $Parsed[1] | ForEach-Object { $_ } | Sort-Object -Unique)
        $Got | Should -Be $Want
    }
    It 'no prompt names a camp position other than 1 or 2, which every topic has' {
        $Files = Get-ChildItem (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'Prompts') -Filter '*.prompt'
        $Positions = @($Files | ForEach-Object { [regex]::Matches((Get-Content -Raw $_), '\{\{CAMP_AT:(\d+):') } | ForEach-Object { $_.Groups[1].Value })
        $Positions.Count | Should -BeGreaterThan 0
        @($Positions | Where-Object { $_ -notin '1', '2' }) | Should -BeNullOrEmpty
    }
}

Describe 'The FOL eval renders its tokenised prompt the way the script does (t/2755)' {
    It 'renders fol-clause-classify through the script''s own Get-Prompt, with no token left' {
        $Ast = [System.Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot '..' 'scripts' 'run-fol-debate-eval.ps1'), [ref]$null, [ref]$null)
        $Wrapper = $Ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Get-Prompt' }, $true)
        $Wrapper | Should -Not -BeNullOrEmpty
        $Text = & {
            $Mod = Get-Module AITriad
            . ([scriptblock]::Create($Wrapper.Extent.Text))
            Get-Prompt -Name 'fol-clause-classify' -Replacements @{ clauses_block = 'CLAUSES-HERE' }
        }
        $Text | Should -Match 'CLAUSES-HERE'
        $Text | Should -Match 'Accelerationist proposes that P'
        $Text | Should -Not -Match '\{\{'
    }
}
