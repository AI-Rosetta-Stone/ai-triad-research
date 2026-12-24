# Tag: ingestion (t/2755)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

# t/2755 (TL t/2755#25): the two claim prompts render from the topic. The AI topic keeps the hashes and schema it had, so nothing is paid for again.

BeforeAll {
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    $script:Prompts = Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'Prompts'
    $script:Pack = Join-Path $PSScriptRoot '..' 'lib' 'topic' '__fixtures__' 'two-pack' 'pack-a'
    $script:NoPack = (New-Item -ItemType Directory (Join-Path $TestDrive 'nopack')).FullName
    # sha256 of each file as it was before it took tokens (TL t/2755#25).
    $script:Pins = @{
        'claim-doc-analysis-v2a' = '4d188501e890148d32f2aafd3604ed5526b5128b6f515961b62ca878e2cfd8af'
        'claim-stance-v2a'       = 'bc2501b4ed2e1d7d40e91dd25bb3e49e6b7f185019392c12b9aaa8514e1e7283'
    }
    function script:Load([string]$Name, [string]$Root, [string]$File) {
        InModuleScope AITriad -Parameters @{ N = $Name; R = $Root; F = $File } {
            param($N, $R, $F)
            Get-ClaimEnrichPrompt -Name $N -PromptFile $F -TopicContext (Get-AITriadTopicContext -DataRoot $R) -WarningAction SilentlyContinue
        }
    }
}

Describe 'the claim prompts render from the topic (t/2755)' {
    It 'gives the AI topic the hash the file had, and no token: <_>' -ForEach 'claim-doc-analysis-v2a', 'claim-stance-v2a' {
        $Pr = script:Load $_ $script:NoPack ''
        $Pr.Sha256 | Should -Be $script:Pins[$_]
        $Pr.Text | Should -Not -Match '\{\{'
    }

    It 'gives the same hash and text from a CRLF working copy: <_>' -ForEach 'claim-doc-analysis-v2a', 'claim-stance-v2a' {
        $Crlf = Join-Path $TestDrive "$_.prompt"
        [IO.File]::WriteAllText($Crlf, [IO.File]::ReadAllText((Join-Path $script:Prompts "$_.prompt")).Replace("`r`n", "`n").Replace("`n", "`r`n"))
        $Pr = script:Load $_ $script:NoPack $Crlf
        $Pr.Sha256 | Should -Be $script:Pins[$_]
        $Pr.Text | Should -Not -Match "`r"
    }

    It 'gives another topic its own text and hash: <_>' -ForEach 'claim-doc-analysis-v2a', 'claim-stance-v2a' {
        $Pr = script:Load $_ $script:Pack ''
        $Pr.Sha256 | Should -Not -Be $script:Pins[$_]
        $Pr.Text | Should -Not -Match 'accelerationist|safetyist|skeptic|AI-policy|\{\{'
    }

    It 'asks another topic for its own camps in the text' {
        $Text = (script:Load 'claim-doc-analysis-v2a' $script:Pack '').Text
        $Text | Should -Match 'for each of "builder", "steward", "witness":'
        $Text | Should -Match ([regex]::Escape('"perspective_stance": {"builder": {...}, "steward": {...}, "witness": {...}}, "schools_of_thought"'))
    }

    It 'keeps the AI topic''s reply schema byte-identical, and builds another topic''s from its camps' {
        $Ai, $Other = InModuleScope AITriad {
            Get-ClaimSha256Hex -Text (Get-ClaimDocAnalysisSchema -CampKey 'accelerationist', 'safetyist', 'skeptic')
            (Get-ClaimDocAnalysisSchema -CampKey 'builder', 'steward' | ConvertFrom-Json -AsHashtable).properties.perspective_stance
        }
        $Ai | Should -Be 'adc055c73ad5be28c69090cf95ec8407a7eb9abfc00724c97748797c05ce9c9e'
        @($Other.required) | Should -Be @('builder', 'steward')
        @($Other.properties.Keys | Sort-Object) | Should -Be @('builder', 'steward')
    }
}
