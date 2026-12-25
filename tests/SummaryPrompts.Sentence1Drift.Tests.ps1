# Tag: template (t/1147)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Drift test (t/1147): the SENTENCE 1 FIDELITY rules must read the same in the
    whole-document prompt (pov-summary-system) and the chunk prompt
    (pov-summary-chunk-system). Chunked summaries (about 31% of stored) never had
    these rules before t/1147; edit one prompt and this test fails until the other
    matches.
#>

BeforeAll {
    $script:PromptDir = Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'Prompts'

    # The two prompts name their own topic slots (t/2755), so the text compared is what the AI topic renders.
    . (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'Private' 'AIWordingFallback.ps1')
    $script:AIExample = Get-AIWorkedExample

    # The section runs from its heading to the next blank line followed by a line that
    # starts in column 0 or by the next top-level heading. Whitespace is collapsed so
    # indentation (the whole-document copy is nested, the chunk copy is not) is ignored.
    function script:Get-FidelitySection([string]$Name) {
        $text = (Get-Content (Join-Path $script:PromptDir $Name) -Raw) -replace "`r`n", "`n"
        # The SLOT_ELSE text is for other topics only; it goes first, because it holds headings of its own (t/3395).
        $text = [regex]::Replace($text, '(?s)\{\{SLOT_ELSE:begin:[^}]*\}\}.*?\{\{SLOT_ELSE:end(:[^}]*)?\}\}\n?', '')
        $m = [regex]::Match($text, '(?m)^[ ]*SENTENCE 1 FIDELITY \(mandatory.*?(?=\n\n[A-Z])', 'Singleline')
        if (-not $m.Success) { return $null }
        $value = [regex]::Replace($m.Value, '\{\{SLOT:workedExamples:([a-z0-9-]+)\}\}', {
                param($slot)
                if (-not $script:AIExample.ContainsKey($slot.Groups[1].Value)) { return $slot.Value }
                $script:AIExample[$slot.Groups[1].Value] -replace "`r`n", "`n"
            })
        ($value -replace '\s+', ' ').Trim()
    }
}

Describe 'SENTENCE 1 FIDELITY section' {
    It 'exists in both summary prompts' {
        Get-FidelitySection 'pov-summary-system.prompt' | Should -Not -BeNullOrEmpty
        Get-FidelitySection 'pov-summary-chunk-system.prompt' | Should -Not -BeNullOrEmpty
    }

    It 'carries the four preserved-element rules in both' {
        foreach ($f in 'pov-summary-system.prompt', 'pov-summary-chunk-system.prompt') {
            $s = Get-FidelitySection $f
            foreach ($k in 'Qualifying conditions', 'Enumerated items', 'Hedging language', 'Scope boundaries') {
                $s | Should -Match $k -Because "$f must keep the '$k' rule"
            }
        }
    }

    It 'has the same rule text in both (the chunk copy may add only the array-verbatim clause)' {
        $sys = Get-FidelitySection 'pov-summary-system.prompt'
        $chunk = Get-FidelitySection 'pov-summary-chunk-system.prompt'
        $arrayClause = ' When verbatim is an array, sentence 1 must faithfully paraphrase all of its spans together; every claim in sentence 1 must be stated by at least one span.'
        $chunk.Replace($arrayClause, '') | Should -BeExactly $sys
    }

    It 'states the array-verbatim rule in both prompts' {
        $sysText = (Get-Content (Join-Path $script:PromptDir 'pov-summary-system.prompt') -Raw) -replace '\s+', ' '
        $chunk = Get-FidelitySection 'pov-summary-chunk-system.prompt'
        $sysText | Should -Match 'all of its spans together, when verbatim is an array\); every claim in sentence 1 must be stated by at least one span'
        $chunk | Should -Match 'all of its spans together; every claim in sentence 1 must be stated by at least one span'
    }
}
