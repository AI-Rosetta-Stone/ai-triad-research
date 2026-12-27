# Tag: config (t/1112)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    t/1112 step c: Build-NodeSourceIndex carries an array verbatim as an array in the index entry (never joined),
    keys and sorts it unambiguously, and a plain string quote is unchanged.
#>

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')  # t/2805: no AI data; the built-in AI topic on an empty root
    $null = Enter-IsolatedDataRoot
    Import-Module "$PSScriptRoot/../scripts/AITriad/AITriad.psm1" -Force
    $script:Fx = Join-Path ([System.IO.Path]::GetTempPath()) ("bnsi-arr-" + [guid]::NewGuid().ToString('N'))
    $tax = Join-Path $script:Fx 'taxonomy'; $sum = Join-Path $script:Fx 'summaries'
    New-Item -ItemType Directory -Force -Path $tax, $sum | Out-Null
    function script:WriteJson($path, $obj) { Set-Content -LiteralPath $path -Value ($obj | ConvertTo-Json -Depth 12) -Encoding utf8NoBOM }
    script:WriteJson (Join-Path $tax 'safetyist.json') @{ pov = 'saf'; nodes = @(@{ id = 'saf-beliefs-201' }) }
    script:WriteJson (Join-Path $tax 'accelerationist.json') @{ pov = 'acc'; nodes = @() }
    script:WriteJson (Join-Path $tax 'skeptic.json') @{ pov = 'skp'; nodes = @() }
    script:WriteJson (Join-Path $sum 'doc.json') ([ordered]@{
        doc_id = 'src-arr'
        pov_summaries = @{ saf = @{ key_points = @(
            @{ taxonomy_node_id = 'saf-beliefs-201'; verbatim = @('span one', 'span two'); extraction_confidence = 0.5 }
            @{ taxonomy_node_id = 'saf-beliefs-201'; verbatim = @('span one', 'span two'); extraction_confidence = 0.9 }   # same spans: dedups, keeps 0.9
            @{ taxonomy_node_id = 'saf-beliefs-201'; verbatim = @('span one span two'); extraction_confidence = 0.6 }      # a 1-span array is that string
            @{ taxonomy_node_id = 'saf-beliefs-201'; verbatim = 'span one span two'; extraction_confidence = 0.7 }         # plain string with the same words: dedups with the 1-span array, keeps 0.7
        ) } }
        factual_claims = @()
    })
    $script:Out = Join-Path $script:Fx 'source_index.json'
    Build-NodeSourceIndex -SummariesDir $sum -TaxonomyDir $tax -OutputPath $script:Out | Out-Null
    $script:Entries = @((Get-Content -Raw -LiteralPath $script:Out | ConvertFrom-Json).index.'saf-beliefs-201')
}
AfterAll { Remove-Item -Recurse -Force $script:Fx -ErrorAction SilentlyContinue; Exit-IsolatedDataRoot }

Describe 'Build-NodeSourceIndex array quotes (t/1112 step c)' -Tag 'config' {
    It 'the two identical span lists dedup to one entry (max confidence); the 1-span array is the plain string (they dedup, max confidence) and stays apart from the 2-span array' {
        $script:Entries.Count | Should -Be 2
        @($script:Entries | Where-Object { $_.extraction_confidence -eq 0.9 }).Count | Should -Be 1
    }
    It 'a multi-span quote is written as a JSON array of its spans, never joined' {
        $raw = Get-Content -Raw -LiteralPath $script:Out
        $raw | Should -Match '"span one",\s*"span two"'
        $multi = @($script:Entries | Where-Object { $_.extraction_confidence -eq 0.9 })[0]
        @($multi.quote).Count | Should -Be 2
        $multi.quote[0] | Should -BeExactly 'span one'
    }
    It 'a plain string quote is still a string' {
        $plain = @($script:Entries | Where-Object { $_.extraction_confidence -eq 0.7 })[0]
        $plain.quote | Should -BeOfType [string]
    }
    It 'is deterministic: a second build is byte-identical' {
        $first = Get-Content -Raw -LiteralPath $script:Out
        $o2 = Join-Path $script:Fx 'again.json'
        Build-NodeSourceIndex -SummariesDir (Join-Path $script:Fx 'summaries') -TaxonomyDir (Join-Path $script:Fx 'taxonomy') -OutputPath $o2 | Out-Null
        (Get-Content -Raw -LiteralPath $o2) | Should -BeExactly $first
    }
}
