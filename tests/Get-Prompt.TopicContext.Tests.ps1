# Tag: template (t/2744)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    t/2744 step (b): Get-Prompt renders platform tokens for a topic context, and a fixture topic cannot leave a placeholder unfilled.
#>

BeforeAll {
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    $script:Prompts = Join-Path $TestDrive 'Prompts'
    New-Item -ItemType Directory -Path $script:Prompts -Force | Out-Null
    Set-Content (Join-Path $script:Prompts 'tokens.prompt') -Value "Topic: {{TOPIC_NAME}}. Camps: {{CAMP_KEYS:or}}. Ask: {{QUESTION}}`n{{SLOT:campVoice:builder}}"
    Set-Content (Join-Path $script:Prompts 'plain.prompt') -Value 'Ask: {{QUESTION}}'
    Set-Content (Join-Path $script:Prompts 'gap.prompt') -Value 'Ask: {{QUESTION}} about {{NOBODY_FILLS_THIS}}'

    $script:PackRoot = (Resolve-Path (Join-Path $PSScriptRoot '..' 'lib' 'topic' '__fixtures__' 'two-pack' 'pack-a')).Path
    $Manifest = Get-Content (Join-Path $script:PackRoot 'topic.json') -Raw | ConvertFrom-Json -AsHashtable
    $script:Fixture = & (Get-Module AITriad) { param($M, $Root) RosettaStone\New-RSTopicContext -Manifest $M -DataRoot $Root -PackRoot $Root } $Manifest $script:PackRoot
    $script:CampKeys = @($Manifest.camps | ForEach-Object { $_.key })
    function script:Invoke-Prompt {
        param([hashtable]$Splat)
        & (Get-Module AITriad) { param($S) Get-Prompt @S } $Splat
    }
}

Describe 'Get-Prompt with a topic context (t/2744)' {
    It 'renders the platform tokens and the pack wording for the topic, and inserts caller values literally' {
        $Text = Invoke-Prompt @{ Name = 'tokens'; PromptsDir = $Prompts; TopicContext = $Fixture; Replacements = @{ QUESTION = 'cost $& and $$?' } }
        $Text | Should -Match ([regex]::Escape(($CampKeys -join ' or ')))
        $Text | Should -Match ([regex]::Escape('Ask: cost $& and $$?'))
        $Text | Should -Match 'Builders favour rapid build-out'
        $Text | Should -Not -Match '\{\{|accelerationist|safetyist|skeptic|AI Triad'
    }
    It 'refuses a placeholder nothing fills, for a topic that is not the AI one' {
        { Invoke-Prompt @{ Name = 'gap'; PromptsDir = $Prompts; TopicContext = $Fixture; Replacements = @{ QUESTION = 'q' } } } |
            Should -Throw -ExpectedMessage '*NOBODY_FILLS_THIS*'
    }
    It 'leaves it to the caller with -AllowUnresolved' {
        Invoke-Prompt @{ Name = 'gap'; PromptsDir = $Prompts; TopicContext = $Fixture; Replacements = @{ QUESTION = 'q' }; AllowUnresolved = $true } |
            Should -Be 'Ask: q about {{NOBODY_FILLS_THIS}}'
    }
    It 'does not blame the template for braces that arrived in a caller value' {
        $Out = Invoke-Prompt @{ Name = 'plain'; PromptsDir = $Prompts; TopicContext = $Fixture; Replacements = @{ QUESTION = 'what is {{this}}' }; WarningAction = 'SilentlyContinue' }
        $Out | Should -Be 'Ask: what is {{this}}'
    }
}

Describe 'a pack without its wording file (t/2744)' {
    It 'renders with every slot absent and warns once' {
        $Manifest = Get-Content (Join-Path $PackRoot 'topic.json') -Raw | ConvertFrom-Json -AsHashtable
        $Empty = Join-Path $TestDrive 'no-wording'
        New-Item -ItemType Directory -Path $Empty -Force | Out-Null
        $Ctx = & (Get-Module AITriad) { param($M, $Root) RosettaStone\New-RSTopicContext -Manifest $M -DataRoot $Root -PackRoot $Root } $Manifest $Empty
        $Splat = @{ Name = 'tokens'; PromptsDir = $Prompts; TopicContext = $Ctx; Replacements = @{ QUESTION = 'q' }; WarningVariable = 'w'; WarningAction = 'SilentlyContinue' }
        $Out = & (Get-Module AITriad) { param($S) $Text = Get-Prompt @S; @{ Text = $Text; Warnings = @($w) } } $Splat
        $Out.Text | Should -Not -Match 'Builders favour|\{\{'
        ($Out.Warnings -join "`n") | Should -Match 'every slot is absent'
    }
}

Describe 'the enrichment prompt loader (t/2744)' {
    It 'hashes the file when there is no token, and the rendered text when there is' {
        $Plain = Join-Path $Prompts 'plain.prompt'
        $Token = Join-Path $Prompts 'tokens.prompt'
        $A = & (Get-Module AITriad) { param($P) Get-ClaimEnrichPrompt -Name 'x' -PromptFile $P } $Plain
        $B = & (Get-Module AITriad) { param($P, $C) Get-ClaimEnrichPrompt -Name 'x' -PromptFile $P -TopicContext $C } $Token $Fixture
        $A.Sha256 | Should -Be (Get-FileHash $Plain -Algorithm SHA256).Hash.ToLowerInvariant()
        $B.Sha256 | Should -Not -Be (Get-FileHash $Token -Algorithm SHA256).Hash.ToLowerInvariant()
        $B.Text | Should -Match ([regex]::Escape(($CampKeys -join ' or ')))
    }
}
