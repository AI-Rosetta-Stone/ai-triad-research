# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/3947: a waiting idea with no camp is not a camp that needs widening.
# Dot-sources only the Private file, never the module.

BeforeAll {
    . "$PSScriptRoot/../scripts/AITriad/Private/Get-TaxonomyWidthExpandSignals.ps1"
    function New-Idea([string]$Pov) {
        [pscustomobject]@{ SuggestedPov = $Pov; SuggestedCategory = 'Beliefs'; Frequency = 9 }
    }
}

Describe 'Get-TaxonomyWidthExpandSignals' {
    It 'raises no signal for ideas with no camp (<pov>)' -ForEach @(@{ pov = 'none' }, @{ pov = '' }) {
        @(Get-TaxonomyWidthExpandSignals -UnmappedConcepts @(New-Idea $pov)).Count | Should -Be 0
    }

    It 'still raises the signal for a real camp beside them' {
        $signals = @(Get-TaxonomyWidthExpandSignals -UnmappedConcepts @((New-Idea 'none'), (New-Idea 'skeptic')))
        $signals.Count | Should -Be 1
        $signals[0].label | Should -Be 'skeptic/Beliefs'
    }
}
