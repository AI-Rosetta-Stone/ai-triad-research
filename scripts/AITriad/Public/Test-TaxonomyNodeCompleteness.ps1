# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Test-TaxonomyNodeCompleteness {
    <#
    .SYNOPSIS
        Lists POV nodes that lack a plain description, a synthetic phrase, or a phrase-index row (t/1418, guard for t/1415).
    .DESCRIPTION
        For 5 months new BDI nodes had no synthetic phrases and no plain description and nothing noticed: the generator
        had been failing since the 2026-07-02 archive sweep, and the app silently fell back to the formal text. This is the
        check that makes that loud. For every live POV node (accelerationist, safetyist, skeptic; superseded, deprecated
        and very short descriptions are skipped, as Invoke-VernacularBatch skips them) it reports three gaps:
          plain_description  the node has no non-blank plain_description
          phrases            no non-pruned entry for the node in synthetic/corpus_<pov>.json
          index_row          no row for the node in synthetic/index_<pov>.json
        It always warns with the count and ids per gap. It FAILS (Pass = $false, and -Strict throws) only for a gap that is
        not in the baseline file, so a known backlog does not block anyone but a new regression does. The baseline is
        synthetic/completeness_baseline.json, { "gaps": { "<gap>": ["<node id>", ...] } }; a missing file means an empty
        baseline, which is the state after the t/1415 backfill.
    .PARAMETER TaxonomyPath
        The taxonomy directory (default Get-TaxonomyDir).
    .PARAMETER BaselinePath
        The baseline file (default <TaxonomyPath>/synthetic/completeness_baseline.json).
    .PARAMETER Strict
        Throw an ActionableError when a new regression is found, for a CI step.
    .OUTPUTS
        [pscustomobject] { Pass; NodeCount; Gaps (gap -> ids); NewGaps (gap -> ids not in the baseline); Fixed (baseline ids no longer a gap) }
    .EXAMPLE
        Test-TaxonomyNodeCompleteness -Strict
    .LINK
        Invoke-VernacularBatch
    .LINK
        New-SyntheticCorpus
    #>
    [CmdletBinding()]
    [OutputType([pscustomobject])]
    param(
        [string]$TaxonomyPath,
        [string]$BaselinePath,
        [switch]$Strict
    )
    Set-StrictMode -Version Latest
    if (-not $TaxonomyPath) { $TaxonomyPath = Get-TaxonomyDir }
    $synth = Join-Path $TaxonomyPath 'synthetic'
    if (-not $BaselinePath) { $BaselinePath = Join-Path $synth 'completeness_baseline.json' }

    $gapNames = @('plain_description', 'phrases', 'index_row')
    $gaps = [ordered]@{}; foreach ($g in $gapNames) { $gaps[$g] = [System.Collections.Generic.List[string]]::new() }
    $nodeCount = 0
    $povs = [ordered]@{ accelerationist = 'acc'; safetyist = 'saf'; skeptic = 'skp' }
    foreach ($file in $povs.Keys) {
        $pfx = $povs[$file]
        $path = Join-Path $TaxonomyPath "$file.json"
        if (-not (Test-Path -LiteralPath $path -PathType Leaf)) {
            throw (New-ActionableError -AsErrorRecord -Goal 'Check taxonomy node completeness' -Problem "Taxonomy file not found: $path" `
                -Location 'Test-TaxonomyNodeCompleteness' -NextSteps @('Check -TaxonomyPath', 'Check that ai-triad-data is available'))
        }
        $nodes = @(([System.IO.File]::ReadAllText($path) | ConvertFrom-Json).nodes | Where-Object { $null -ne $_ })   # an empty nodes array unrolls to $null

        $withPhrase = [System.Collections.Generic.HashSet[string]]::new()
        $corpusPath = Join-Path $synth "corpus_$pfx.json"
        if (Test-Path -LiteralPath $corpusPath -PathType Leaf) {
            $corpus = [System.IO.File]::ReadAllText($corpusPath) | ConvertFrom-Json
            foreach ($e in @($corpus.entries)) { if (-not $e.pruned) { [void]$withPhrase.Add([string]$e.node_id) } }
        }
        else { Write-Warning "Test-TaxonomyNodeCompleteness: $corpusPath is missing; every $pfx node counts as having no phrases." }
        $inIndex = [System.Collections.Generic.HashSet[string]]::new()
        $indexPath = Join-Path $synth "index_$pfx.json"
        if (Test-Path -LiteralPath $indexPath -PathType Leaf) {
            # -AsHashtable: strict mode cannot read .PSObject.Properties of an empty custom object ('{}')
            $idx = [System.IO.File]::ReadAllText($indexPath) | ConvertFrom-Json -AsHashtable
            foreach ($k in $idx.Keys) { [void]$inIndex.Add([string]$k) }
        }
        else { Write-Warning "Test-TaxonomyNodeCompleteness: $indexPath is missing; every $pfx node counts as having no index row." }

        foreach ($n in $nodes) {
            if (Test-TaxonomyNodeSuperseded $n) { continue }
            $desc = if ($n.PSObject.Properties['description']) { [string]$n.description } else { '' }
            if ($desc.Length -lt 20 -or $desc.StartsWith('[DEPRECATED]')) { continue }
            $nodeCount++
            $plain = if ($n.PSObject.Properties['plain_description']) { [string]$n.plain_description } else { '' }
            if ([string]::IsNullOrWhiteSpace($plain)) { $gaps['plain_description'].Add([string]$n.id) }
            if (-not $withPhrase.Contains([string]$n.id)) { $gaps['phrases'].Add([string]$n.id) }
            if (-not $inIndex.Contains([string]$n.id)) { $gaps['index_row'].Add([string]$n.id) }
        }
    }

    $baseline = @{}
    if (Test-Path -LiteralPath $BaselinePath -PathType Leaf) {
        $b = [System.IO.File]::ReadAllText($BaselinePath) | ConvertFrom-Json -AsHashtable
        if ($b.ContainsKey('gaps')) { foreach ($k in $b['gaps'].Keys) { $baseline[[string]$k] = @($b['gaps'][$k]) } }
    }
    $newGaps = [ordered]@{}; $fixed = [ordered]@{}; $out = [ordered]@{}
    foreach ($g in $gapNames) {
        $ids = @($gaps[$g] | Sort-Object)
        $out[$g] = $ids
        $known = if ($baseline.ContainsKey($g)) { @($baseline[$g]) } else { @() }
        $newGaps[$g] = @($ids | Where-Object { $_ -notin $known })
        $fixed[$g] = @($known | Where-Object { $_ -notin $ids })
        if ($ids.Count -gt 0) {
            $head = ($ids | Select-Object -First 25) -join ', '
            Write-Warning "Test-TaxonomyNodeCompleteness: $($ids.Count) POV node(s) with gap '$g' ($(@($newGaps[$g]).Count) new vs the baseline): $head$(if ($ids.Count -gt 25) { ', ...' })"
        }
    }
    $newCount = ($newGaps.Values | ForEach-Object { @($_).Count } | Measure-Object -Sum).Sum
    $result = [pscustomobject]@{ Pass = ($newCount -eq 0); NodeCount = $nodeCount; Gaps = [pscustomobject]$out; NewGaps = [pscustomobject]$newGaps; Fixed = [pscustomobject]$fixed }
    if ($Strict -and -not $result.Pass) {
        $lines = foreach ($g in $gapNames) { if (@($newGaps[$g]).Count -gt 0) { "$g ($(@($newGaps[$g]).Count)): $((@($newGaps[$g]) | Select-Object -First 25) -join ', ')" } }
        throw (New-ActionableError -AsErrorRecord -Goal 'Check taxonomy node completeness' `
            -Problem "$newCount new gap(s) not in the baseline: $($lines -join ' | ')" -Location 'Test-TaxonomyNodeCompleteness' `
            -NextSteps @('New nodes: Invoke-VernacularBatch -Id <ids>, then New-SyntheticCorpus -PilotNodes <ids> and Export-SyntheticEmbeddings', 'A known backlog goes in synthetic/completeness_baseline.json'))
    }
    $result
}
