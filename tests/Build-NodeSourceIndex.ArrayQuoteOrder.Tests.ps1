# Tag: config (t/1112)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    t/1112 follow-ups (Quality, CL): the ordinal sort order of array quotes is pinned (EntrySortKey), ['a b'] and ['a','b'] never collide,
    and a blank span is dropped from the payload (['x',''] is the string 'x'; ['x','','y'] is the two spans).
#>

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')  # t/2805: no AI data; the built-in AI topic on an empty root
    $null = Enter-IsolatedDataRoot
    Import-Module "$PSScriptRoot/../scripts/AITriad/AITriad.psm1" -Force
    $script:Fx = Join-Path ([System.IO.Path]::GetTempPath()) ("bnsi-ord-" + [guid]::NewGuid().ToString('N'))
    $tax = Join-Path $script:Fx 'taxonomy'; $sum = Join-Path $script:Fx 'summaries'
    New-Item -ItemType Directory -Force -Path $tax, $sum | Out-Null
    function script:WriteJson($path, $obj) { Set-Content -LiteralPath $path -Value ($obj | ConvertTo-Json -Depth 12) -Encoding utf8NoBOM }
    script:WriteJson (Join-Path $tax 'safetyist.json') @{ pov = 'saf'; nodes = @(@{ id = 'saf-beliefs-201' }) }
    script:WriteJson (Join-Path $tax 'accelerationist.json') @{ pov = 'acc'; nodes = @() }
    script:WriteJson (Join-Path $tax 'skeptic.json') @{ pov = 'skp'; nodes = @() }
    script:WriteJson (Join-Path $sum 'doc.json') ([ordered]@{
        doc_id = 'src-ord'
        pov_summaries = @{ saf = @{ key_points = @(
            @{ taxonomy_node_id = 'saf-beliefs-201'; verbatim = @('b', 'c'); extraction_confidence = 0.1 }
            @{ taxonomy_node_id = 'saf-beliefs-201'; verbatim = @('a', 'z'); extraction_confidence = 0.2 }
            @{ taxonomy_node_id = 'saf-beliefs-201'; verbatim = @('a', 'b'); extraction_confidence = 0.3 }
            @{ taxonomy_node_id = 'saf-beliefs-201'; verbatim = 'a b'; extraction_confidence = 0.4 }           # the words joined: a different entry from ['a','b']
            @{ taxonomy_node_id = 'saf-beliefs-201'; verbatim = 'x'; extraction_confidence = 0.5 }
        ) } }
        factual_claims = @()
    })
    $script:Out = Join-Path $script:Fx 'source_index.json'
    Build-NodeSourceIndex -SummariesDir $sum -TaxonomyDir $tax -OutputPath $script:Out | Out-Null
    $script:Entries = @((Get-Content -Raw -LiteralPath $script:Out | ConvertFrom-Json).index.'saf-beliefs-201')
    $script:Desc = { param($e) if ($e.quote -is [string]) { $e.quote } else { '[' + (@($e.quote) -join '|') + ']' } }
}
AfterAll { Remove-Item -Recurse -Force $script:Fx -ErrorAction SilentlyContinue; Exit-IsolatedDataRoot }

Describe 'Build-NodeSourceIndex array quote order (t/1112)' -Tag 'config' {
    It 'keeps ["a","b"] and the string "a b" as two entries' {
        $q = @($script:Entries | ForEach-Object { & $script:Desc $_ })
        $q | Should -Contain '[a|b]'
        $q | Should -Contain 'a b'
    }
    It 'orders the entries by the ordinal key (source, doc_position, quote with spans joined by U+0002, link_source), the string "x" and the span lists included' {
        $q = @($script:Entries | ForEach-Object { & $script:Desc $_ })
        # a span list's key starts with U+0002, which sorts before every letter, so the lists come first (a|b < a|z < b|c), then the strings 'a b' < 'x'
        $q | Should -Be @('[a|b]', '[a|z]', '[b|c]', 'a b', 'x')
    }
}

Describe 'Build-NodeSourceIndex blank spans (CL p/70#379)' -Tag 'config' {
    It 'keeps a blank span as stored and warns once with the count' {
        $fx = Join-Path ([System.IO.Path]::GetTempPath()) ("bnsi-blank-" + [guid]::NewGuid().ToString('N'))
        try {
            $tax = Join-Path $fx 'taxonomy'; $sum = Join-Path $fx 'summaries'
            New-Item -ItemType Directory -Force -Path $tax, $sum | Out-Null
            function script:W($path, $obj) { Set-Content -LiteralPath $path -Value ($obj | ConvertTo-Json -Depth 12) -Encoding utf8NoBOM }
            script:W (Join-Path $tax 'safetyist.json') @{ pov = 'saf'; nodes = @(@{ id = 'saf-beliefs-201' }) }
            script:W (Join-Path $tax 'accelerationist.json') @{ pov = 'acc'; nodes = @() }
            script:W (Join-Path $tax 'skeptic.json') @{ pov = 'skp'; nodes = @() }
            script:W (Join-Path $sum 'doc.json') ([ordered]@{ doc_id = 'src-b'; pov_summaries = @{ saf = @{ key_points = @(
                @{ taxonomy_node_id = 'saf-beliefs-201'; verbatim = @('x', ''); extraction_confidence = 0.5 }
                @{ taxonomy_node_id = 'saf-beliefs-201'; verbatim = @('p', '', 'q'); extraction_confidence = 0.6 }) } }; factual_claims = @() })
            $out = Join-Path $fx 'source_index.json'
            $w = @(Build-NodeSourceIndex -SummariesDir $sum -TaxonomyDir $tax -OutputPath $out 3>&1 | Where-Object { $_ -is [System.Management.Automation.WarningRecord] })
            $all = ($w | ForEach-Object { $_.Message }) -join ' || '
            $bw = @($w | Where-Object { $_.Message -match 'blank span' })
            $bw.Count | Should -Be 1 -Because "all warnings: $all"
            $bw[0].Message | Should -Match '2 blank span'
            $e = @((Get-Content -Raw -LiteralPath $out | ConvertFrom-Json).index.'saf-beliefs-201')
            (@($e | Where-Object { $_.extraction_confidence -eq 0.5 })[0].quote).Count | Should -Be 2   # stored as written
        } finally { Remove-Item -Recurse -Force $fx -ErrorAction SilentlyContinue }
    }
    It 'counts every blank span (two in one entry, and a whitespace-only span) in the one warning' {
        $fx = Join-Path ([System.IO.Path]::GetTempPath()) ("bnsi-blank2-" + [guid]::NewGuid().ToString('N'))
        try {
            $tax = Join-Path $fx 'taxonomy'; $sum = Join-Path $fx 'summaries'
            New-Item -ItemType Directory -Force -Path $tax, $sum | Out-Null
            function script:W2($path, $obj) { Set-Content -LiteralPath $path -Value ($obj | ConvertTo-Json -Depth 12) -Encoding utf8NoBOM }
            script:W2 (Join-Path $tax 'safetyist.json') @{ pov = 'saf'; nodes = @(@{ id = 'saf-beliefs-201' }) }
            script:W2 (Join-Path $tax 'accelerationist.json') @{ pov = 'acc'; nodes = @() }
            script:W2 (Join-Path $tax 'skeptic.json') @{ pov = 'skp'; nodes = @() }
            script:W2 (Join-Path $sum 'doc.json') ([ordered]@{ doc_id = 'src-b'; pov_summaries = @{ saf = @{ key_points = @(
                @{ taxonomy_node_id = 'saf-beliefs-201'; verbatim = @('x', '', '', 'y'); extraction_confidence = 0.5 }
                @{ taxonomy_node_id = 'saf-beliefs-201'; verbatim = @('p', ' ', 'q'); extraction_confidence = 0.6 }) } }; factual_claims = @() })
            $out = Join-Path $fx 'source_index.json'
            $w = @(Build-NodeSourceIndex -SummariesDir $sum -TaxonomyDir $tax -OutputPath $out 3>&1 | Where-Object { $_ -is [System.Management.Automation.WarningRecord] })
            $bw = @($w | Where-Object { $_.Message -match 'blank span' })
            $bw.Count | Should -Be 1 -Because ("all warnings: " + (($w | ForEach-Object { $_.Message }) -join ' || '))
            $bw[0].Message | Should -Match '3 blank span'               # 2 empty in one entry + 1 whitespace-only in the other
        } finally { Remove-Item -Recurse -Force $fx -ErrorAction SilentlyContinue }
    }
}
