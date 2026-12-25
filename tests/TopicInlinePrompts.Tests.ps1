# Tag: template (t/3361)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    t/3361: the instructions three commands write in code name the open topic, not 'AI policy'; the AI topic's words are unchanged.
#>

BeforeAll {
    $script:Repo = Split-Path $PSScriptRoot -Parent
    $script:OldRoot = $env:AI_TRIAD_DATA_ROOT
    Import-Module (Join-Path $script:Repo 'scripts' 'AITriad' 'AITriad.psd1') -Force -WarningAction SilentlyContinue
    $script:Tidal = Join-Path $TestDrive 'pack-a'
    Copy-Item (Join-Path $script:Repo 'lib' 'topic' '__fixtures__' 'two-pack' 'pack-a') $script:Tidal -Recurse

    function script:Get-Instruction([string]$Which) {
        InModuleScope AITriad -Parameters @{ Which = $Which } {
            param($Which)
            $script:Sent = [System.Collections.Generic.List[string]]::new()
            Mock Get-AIModelKeyStatus { [pscustomobject]@{ HasKey = $true; Backend = 'gemini'; EnvHint = 'e' } }
            Mock Invoke-AIApi { $script:Sent.Add($Prompt); [pscustomobject]@{ Text = '{}' } }
            if ($Which -eq 'classification') { $null = Get-DocumentPovClassification -QueryText 'text' 3>$null 6>$null }
            else { $null = Invoke-LineageEnrichBatch -Batch 'Utilitarianism' -Model 'gemini-3.5-flash-lite' -ApiKey '' -Cache @{} -DedupMap @{} -SkipUrlValidation 3>$null 6>$null }
            $script:Sent -join "`n"
        }
    }
}

AfterAll { $env:AI_TRIAD_DATA_ROOT = $script:OldRoot }

Describe 'The instructions written in code name the open topic' {
    It 'keeps the AI topic''s words' {
        script:Get-Instruction classification | Should -Match 'Classify which AI policy perspectives this document excerpt'
        $Lineage = script:Get-Instruction lineage
        $Lineage | Should -Match 'why it matters for AI governance discourse\.'
        $Lineage | Should -Match 'connects to AI policy debates\.'
    }

    It 'names another topic''s domain' {
        try {
            $env:AI_TRIAD_DATA_ROOT = $script:Tidal
            $Classify = script:Get-Instruction classification
            $Lineage = script:Get-Instruction lineage
        }
        finally { $env:AI_TRIAD_DATA_ROOT = $script:OldRoot }
        $Classify | Should -Match 'Classify which tidal energy policy perspectives'
        $Lineage | Should -Match 'why it matters for tidal energy policy discourse\.'
        $Lineage | Should -Match 'connects to tidal energy policy debates\.'
        "$Classify`n$Lineage" | Should -Not -Match '\bAI\b'
    }

    It 'builds the conflict analysis instruction from the domain phrase' {
        # The command needs a whole conflict store to reach its instruction, so the source line is read instead.
        Get-Content -Raw (Join-Path $script:Repo 'scripts' 'AITriad' 'Public' 'Get-ConflictEvolution.ps1') |
            Should -Match ([regex]::Escape('of a factual conflict in the $(Get-TopicDomainPhrase) debate.'))
    }
}
