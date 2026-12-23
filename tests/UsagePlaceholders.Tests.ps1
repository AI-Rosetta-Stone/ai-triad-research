# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/2768: the PowerShell reader of the ai-usages.json placeholders (contract t/2756#4/#9; reference tests/fixtures/ai-usages/resolve-reference.mjs).

BeforeAll {
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psd1') -Force
    $script:Root = Join-Path $PSScriptRoot '..'
    $script:Golden = Get-Content -Raw (Join-Path $script:Root 'tests/fixtures/ai-usages/ai-topic-golden.json') | ConvertFrom-Json
    $script:Ids = @($script:Golden.PSObject.Properties.Name)
    $script:Ai = Get-Content -Raw (Join-Path $script:Root 'lib/topic/builtin-ai-manifest.json') | ConvertFrom-Json -AsHashtable -NoEnumerate -Depth 50
    $script:Energy = { $m = Get-Content -Raw (Join-Path $script:Root 'lib/topic/builtin-ai-manifest.json') | ConvertFrom-Json -AsHashtable -NoEnumerate -Depth 50
        $m['topic']['id'] = 'energy-policy'; $m['topic']['framing']['domainPhrase'] = 'energy policy'
        $k = 'markets', 'planners', 'degrowth'; $d = 'prices and competition decide', 'state planning decides', 'less demand is the answer'
        for ($i = 0; $i -lt 3; $i++) { $m['camps'][$i]['key'] = $k[$i]; $m['camps'][$i]['description'] = $d[$i] }; $m }
}

Describe 'ai-usages placeholders (t/2768)' -Tag 'unit' {
    It 'the AI topic resolves to today''s entry byte for byte (<Id>)' -ForEach @(@{ Id = 'enrichment.situation-pov-statements' }, @{ Id = 'enrichment.situation-bdi-decomposition' }, @{ Id = 'enrichment.entity-extraction' }) {
        $Got = InModuleScope AITriad -Parameters @{ Id = $Id; M = $script:Ai } { param($Id, $M) Get-UsageConfig -UsageId $Id -Manifest $M -WarningVariable W -WarningAction SilentlyContinue }
        foreach ($F in 'systemMessage', 'responseSchema') {
            $Want = $script:Golden.$Id.PSObject.Properties[$F]
            if ($Want) { (ConvertTo-Json $Got[$F] -Depth 30) | Should -Be (ConvertTo-Json $Want.Value -Depth 30) }
        }
    }
    It 'a pack with the campWorldview slot resolves the AI topic the same way, with no WARN' {
        $Slot = [ordered]@{ accelerationist = 'capability growth, scaling, transformative upside'; safetyist = 'alignment, catastrophic/existential risk, deployment caution'; skeptic = 'immediate harms, institutional capture, labor/bias, accountability' }
        $W = $null
        $Got = InModuleScope AITriad -Parameters @{ M = $script:Ai; S = $Slot } { param($M, $S) Get-UsageConfig -UsageId 'enrichment.situation-bdi-decomposition' -Manifest $M -CampWorldview $S -WarningVariable W; $W } 3>&1
        $Got | Where-Object { $_ -is [System.Management.Automation.WarningRecord] } | Should -BeNullOrEmpty
    }
    It 'a fixture topic without the slot renders its descriptions with one WARN and names no AI camp' {
        $Cfg = InModuleScope AITriad -Parameters @{ M = (& $script:Energy) } { param($M) $script:Warn = @(); Get-UsageConfig -UsageId 'enrichment.situation-bdi-decomposition' -Manifest $M -WarningVariable +script:Warn -WarningAction SilentlyContinue; }
        $Cfg['systemMessage'] | Should -BeLike '*worldview (markets: prices and competition decide; planners: state planning decides; degrowth: less demand is the answer).*'
        $Cfg['systemMessage'] | Should -BeLike '*that three perspectives -- markets, planners, degrowth -- each interpret*'
        (ConvertTo-Json $Cfg -Depth 30) | Should -Not -Match 'accelerationist|safetyist|skeptic|AI-policy'
        @($Cfg['responseSchema'].properties.PSObject.Properties.Name) | Should -Be @('markets', 'planners', 'degrowth')
    }
    It 'the filters, the counts as words and a runtime variable' {
        $R = InModuleScope AITriad -Parameters @{ M = (& $script:Energy) } { param($M) Resolve-UsageText -Text '{{domainPhrase|hyphen|indef}} {{camps.count}} {{camps.count*3}} {{runtimeVar}}' -Manifest $M }
        $R | Should -Be 'an energy-policy three nine {{runtimeVar}}'
    }
    It 'an unknown camps token is an error' {
        { InModuleScope AITriad -Parameters @{ M = $script:Ai } { param($M) Resolve-UsageText -Text '{{camps.nope}}' -Manifest $M } } | Should -Throw '*Unknown token*'
    }
}

Describe 'ai-usages placeholders from the active topic (t/2768, #8339 audit)' -Tag 'unit' {
    BeforeAll {
        $script:Pack = Join-Path $TestDrive 'pack'
        $null = New-Item -ItemType Directory -Force -Path (Join-Path $script:Pack 'wording')
        $script:WithSlot = & $script:Energy
        $script:WithSlot['topic']['framing']['examples'] = 'wording/wording.json'
        @{ wordingFormat = 1; slots = @{ campWorldview = @{ markets = 'price signals'; planners = 'public plans'; degrowth = 'less demand' } } } |
            ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $script:Pack 'wording/wording.json') -Encoding utf8NoBOM
    }
    It 'reads the pack''s authored campWorldview slot, not the camp descriptions' {
        $Got = InModuleScope AITriad -Parameters @{ M = $script:WithSlot; R = $script:Pack } {
            param($M, $R)
            Mock Get-AITriadTopicContext { [pscustomobject]@{ Manifest = $M; PackRoot = $R; IsValid = $true; ValidityProblem = $null } }
            Get-UsageConfig -UsageId 'enrichment.situation-bdi-decomposition' -WarningVariable W -WarningAction SilentlyContinue
            $W
        }
        @($Got)[0]['systemMessage'] | Should -BeLike '*(markets: price signals; planners: public plans; degrowth: less demand)*'
        @($Got | Select-Object -Skip 1) | Should -BeNullOrEmpty
    }
    It 'refuses a camp usage when the topic pack is not valid, rather than filling in the AI camps' {
        InModuleScope AITriad -Parameters @{ M = $script:Ai; R = $script:Pack } {
            param($M, $R)
            Mock Get-AITriadTopicContext { [pscustomobject]@{ Manifest = $M; PackRoot = $R; IsValid = $false; ValidityProblem = 'camps is missing' } }
            { Get-UsageConfig -UsageId 'enrichment.situation-bdi-decomposition' } | Should -Throw -ExpectedMessage '*camps is missing*'
        }
    }
}
