# Tag: template (t/2744)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    t/2744 step (c): the AI topic's fallback wording, and Get-Prompt's handling of fragment tokens and escaped braces (Tech Lead, t/2755#9).
#>

BeforeAll {
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    $script:PromptFiles = Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'Prompts'
    $script:Prompts = Join-Path $TestDrive 'Prompts'
    New-Item -ItemType Directory -Path $script:Prompts -Force | Out-Null
    Set-Content (Join-Path $script:Prompts 'block.prompt') -Value "{{SLOT:campBlock:graph-query}}"
    Set-Content (Join-Path $script:Prompts 'frag-arg.prompt') -Value 'Plain. {{camps-piece}}'
    Set-Content (Join-Path $script:Prompts 'camps-piece.fragment.prompt') -Value 'Camps: {{CAMP_KEYS:or}}'
    Set-Content (Join-Path $script:Prompts 'escaped.prompt') -Value 'Reply with \{{ANSWER}} and {{QUESTION}}'
    Set-Content (Join-Path $script:Prompts 'ANSWER.fragment.prompt') -Value 'FRAGMENT TEXT'

    function script:New-Context([string]$Pack) {
        $Root = (Resolve-Path (Join-Path $PSScriptRoot '..' 'lib' 'topic' '__fixtures__' $Pack)).Path
        $File = if (Test-Path (Join-Path $Root 'topic.json')) { Join-Path $Root 'topic.json' } else { $Root }
        $Manifest = Get-Content $File -Raw | ConvertFrom-Json -AsHashtable
        $Dir = if (Test-Path $Root -PathType Leaf) { Split-Path $Root } else { $Root }
        & (Get-Module AITriad) { param($M, $D) RosettaStone\New-RSTopicContext -Manifest $M -DataRoot $D -PackRoot $D } $Manifest $Dir
    }
    $script:Ai = New-Context 'ai-pack-topic.json'
    $script:Fixture = New-Context 'two-pack/pack-a'
    function script:Invoke-Prompt([hashtable]$Splat) { & (Get-Module AITriad) { param($S) Get-Prompt @S } $Splat }
}

Describe 'AI fallback wording (t/2744 step c)' {
    # The prompt files read the slot since t/2755, so the words they held are in the committed AI snapshots.
    It 'is the text the AI prompt has always carried: <_>' -ForEach 'graph-query', 'ingestion-priority', 'taxonomy-proposal', 'triad-dialogue-synthesis' {
        $Block = (& (Get-Module AITriad) { Get-AIWordingFallback }).campBlock[$_]
        $Snapshot = (Get-Content (Join-Path $PSScriptRoot 'snapshots' 'prompts' "$_.prompt.txt") -Raw -Encoding UTF8) -replace "`r`n", "`n"
        $Snapshot.Contains($Block) | Should -BeTrue
    }
    It 'every slot an AITriad prompt file reads has AI text' {
        $Table = & (Get-Module AITriad) { Get-AIWordingFallback }
        $Missing = foreach ($F in Get-ChildItem $PromptFiles -Filter *.prompt) {
            foreach ($M in [regex]::Matches((Get-Content $F.FullName -Raw), '\{\{(?:SLOT|CAMP:slot|SLOT_ELSE:begin):([A-Za-z0-9_.-]+)(?::([A-Za-z0-9_.-]+))?\}\}')) {
                $Id = $M.Groups[1].Value; $Key = $M.Groups[2].Value
                if (-not $Table.ContainsKey($Id) -or ($Key -and -not $Table[$Id].ContainsKey($Key))) { "$($F.Name): $($M.Value)" }
            }
        }
        $Missing | Should -BeNullOrEmpty
    }
    It 'the AI topic without a wording file gets the built-in text, and warns once per run' {
        & (Get-Module RosettaStone) { $script:RSFallbackWarned = $false }   # once per process: an earlier file may have used it
        $Splat = @{ Name = 'block'; PromptsDir = $Prompts; TopicContext = $Ai }
        $Out = & (Get-Module AITriad) { param($S) $A = Get-Prompt @S -WarningVariable w1 -WarningAction SilentlyContinue; $B = Get-Prompt @S -WarningVariable w2 -WarningAction SilentlyContinue
            @{ Text = $A; Again = $B; First = @($w1 | Where-Object { "$_" -match 'built-in text' }).Count; Second = @($w2 | Where-Object { "$_" -match 'built-in text' }).Count } } $Splat
        $Out.Text | Should -Match 'Favors rapid AI development and deployment'
        $Out.Again | Should -Be $Out.Text
        $Out.First | Should -Be 1
        $Out.Second | Should -Be 0
    }
    It 'renders the two op-ed wording entries character for character' {
        $Table = & (Get-Module AITriad) { Get-AIWordingFallback }
        $Table.domainScope['op-ed-generation-system'] | Should -Be 'the trajectory of artificial intelligence'
        $Table.workedExamples['op-ed-source-brief-actor-type'] | Should -Be '- "actor_type": what KIND of actor that author is — one of "industry AI lab", "trade association", "public-interest advocacy group", "government agency", "academic researcher", "think tank", "individual commentator", or "other/unclear". Judge only from the text.'
        $oped = Join-Path $PSScriptRoot '..' 'lib' 'oped' 'prompts'
        $Generation = Invoke-Prompt @{ Name = 'op-ed-generation-system'; PromptsDir = $oped; TopicContext = $Ai }
        $Generation.Contains('over the trajectory of artificial intelligence') | Should -BeTrue
        $Brief = Invoke-Prompt @{ Name = 'op-ed-source-brief'; PromptsDir = $oped; TopicContext = $Ai }
        $Brief.Contains('one of "industry AI lab"') | Should -BeTrue
        $Brief.Contains('industry company') | Should -BeFalse
    }

    It 'another topic never gets the AI text' {
        $Out = Invoke-Prompt @{ Name = 'block'; PromptsDir = $Prompts; TopicContext = $Fixture; WarningAction = 'SilentlyContinue' }
        $Out | Should -Not -Match 'AI development|Accelerationist'
        $Out | Should -Not -BeNullOrEmpty
    }
}

Describe 'Get-Prompt: fragments and escaped braces (t/2755#9)' {
    It 'refuses a fragment that holds a platform token, on the <_> topic' -ForEach 'fixture', 'AI' {
        $Ctx = if ($_ -eq 'AI') { $Ai } else { $Fixture }
        { Invoke-Prompt @{ Name = 'frag-arg'; PromptsDir = $Prompts; TopicContext = $Ctx } } | Should -Throw -ExpectedMessage '*camps-piece.fragment.prompt*'
    }
    It 'sees <_> as a platform token, so a fragment holding one is refused and a template with only that token is rendered (t/3142)' -ForEach '{{CAMP_AT:1:label}}', '{{SLOT_ELSE:begin:workedExamples:policy-actions}}' {
        & (Get-Module AITriad) { param($T) Test-PromptPlatformToken -Text $T } $_ | Should -BeTrue
    }
    It 'leaves an escaped brace as literal text: not a placeholder, not a fragment' {
        Invoke-Prompt @{ Name = 'escaped'; PromptsDir = $Prompts; TopicContext = $Fixture; Replacements = @{ QUESTION = 'why' } } |
            Should -Be 'Reply with {{ANSWER}} and why'
    }
}
