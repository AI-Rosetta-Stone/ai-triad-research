# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Invoke-UnmappedConceptCuration (t/3908): the free Preview reads a data copy, makes no AI call, writes nothing, and says why each waiting idea waits.
#>

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $script:Root = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psd1') -Force
    Assert-DataRootIsolated -Root $script:Root

    function Set-Json([string]$Path, $Value) {
        Assert-PathUnderRoot -Path $Path -Root $script:Root
        [void][System.IO.Directory]::CreateDirectory((Split-Path -Parent $Path))
        [System.IO.File]::WriteAllText($Path, (ConvertTo-Json -InputObject $Value -Depth 10))
    }
    function Add-Doc([string]$Id, [string[]]$Claims, [string[]]$Authors, [string]$Ingested = '2026-01-01', [switch]$NoSnapshot, $Extra = @(), [string]$Publisher, [string]$DuplicateOf, [hashtable]$ExtraMeta = @{}) {
        $concepts = @(foreach ($c in $Claims) { @{ concept = $c; suggested_pov = 'safetyist'; suggested_category = 'Beliefs' } }) + @($Extra)
        Set-Json (Join-Path $script:Root 'summaries' "$Id.json") @{ doc_id = $Id; unmapped_concepts = $concepts }
        $meta = @{ id = $Id; authors = @($Authors); date_ingested = $Ingested }
        if ($Publisher) { $meta.publisher = $Publisher }
        if ($DuplicateOf) { $meta.duplicate_of = $DuplicateOf }
        foreach ($k in $ExtraMeta.Keys) { $meta[$k] = $ExtraMeta[$k] }
        Set-Json (Join-Path $script:Root 'sources' $Id 'metadata.json') $meta
        if (-not $NoSnapshot) { [System.IO.File]::WriteAllText((Join-Path $script:Root 'sources' $Id 'snapshot.md'), "text of $Id") }
    }
    function Set-Nodes($Nodes) {
        Set-Json (Join-Path $script:Root 'taxonomy' 'Origin' 'safetyist.json') @{ nodes = @($Nodes) }
    }
    function Get-Snapshot {
        @(Get-ChildItem -LiteralPath $script:Root -Recurse -File | Sort-Object FullName |
            ForEach-Object { '{0}|{1}' -f $_.FullName, (Get-FileHash -LiteralPath $_.FullName).Hash })
    }
}

AfterAll {
    Remove-Module AITriad -Force -ErrorAction SilentlyContinue
    Exit-IsolatedDataRoot
}

Describe 'Invoke-UnmappedConceptCuration Preview (t/3908)' {
    BeforeEach {
        foreach ($d in 'summaries', 'sources', 'curation', 'taxonomy/Origin') {
            $p = Join-Path $script:Root $d
            if (Test-Path -LiteralPath $p) { Remove-Item -LiteralPath $p -Recurse -Force }
        }
        foreach ($d in 'summaries', 'sources', 'taxonomy/Origin') { [void][System.IO.Directory]::CreateDirectory((Join-Path $script:Root $d)) }

        # One direction per topic word: claims sharing a word group together, the others do not.
        Mock -ModuleName AITriad Get-TextEmbedding {
            $h = @{}
            for ($i = 0; $i -lt $Texts.Count; $i++) {
                $h[$Ids[$i]] = [double[]]$(
                    if ($Texts[$i] -match 'alpha') { 1, 0, 0, 0 }
                    elseif ($Texts[$i] -match 'beta') { 0, 1, 0, 0 }
                    elseif ($Texts[$i] -match 'gamma') { 0, 0, 1, 0 }
                    else { 0, 0, 0, 1 })
            }
            $h
        }
        Mock -ModuleName AITriad Get-NodeEmbeddingsCache { @{ 'saf-beliefs-001' = [double[]](0.5, 0.5, 0.5, 0.5) } }
        Mock -ModuleName AITriad Invoke-AIApi { throw 'Preview must not call an AI API' }
    }

    It 'gives each unresolved idea its own row and skips resolved and null entries' {
        Add-Doc 'doc-a' @('alpha one', 'beta one') @('Ann') -Extra @($null, @{ concept = 'gamma done'; resolved_node_id = 'saf-beliefs-001' })
        $run = Invoke-UnmappedConceptCuration -DataRoot $script:Root -WarningAction SilentlyContinue
        $run.DiscoveredCount | Should -Be 2
        $run.ResolvedSkippedCount | Should -Be 1
        $run.NullSkippedCount | Should -Be 1
        @($run.Results.Concept | Sort-Object) | Should -Be @('alpha one', 'beta one')
    }

    It 'makes no paid call, writes nothing, and reports the five checks' {
        Add-Doc 'doc-a' @('alpha one') @('Ann')
        $before = Get-Snapshot
        $run = Invoke-UnmappedConceptCuration -DataRoot $script:Root
        Get-Snapshot | Should -Be $before
        Should -Invoke -ModuleName AITriad Invoke-AIApi -Times 0 -Exactly
        $run.Mode | Should -Be 'Preview'
        $run.PaidCallCount | Should -Be 0
        $run.MeasuredCostUsd | Should -Be 0
        @($run.Results[0].Checks.Name) | Should -Be @('not_already_present', 'source_support', 'second_opinion', 'supported', 'weekly_limit')
        $run.Results[0].Decision | Should -Be 'wait'
    }

    It 'passes the free checks for one idea in two documents by different authors' {
        Add-Doc 'doc-a' @('alpha one') @('Ann')
        Add-Doc 'doc-b' @('alpha two') @('Bob')
        $run = Invoke-UnmappedConceptCuration -DataRoot $script:Root
        @($run.Results.GroupId | Sort-Object -Unique).Count | Should -Be 1
        @($run.Results.ReasonCode | Sort-Object -Unique) | Should -Be @('evaluation_required')
    }

    It 'says why an idea waits: <Code>' -ForEach @(
        @{ Code = 'only_same_authors'; Second = @('Ann'); NoSnapshot = $false }
        @{ Code = 'unknown_authors'; Second = @(); NoSnapshot = $false }
        @{ Code = 'source_text_missing'; Second = @('Bob'); NoSnapshot = $true }
    ) {
        Add-Doc 'doc-a' @('alpha one') @('Ann') -NoSnapshot:$NoSnapshot
        Add-Doc 'doc-b' @('alpha two') $Second -NoSnapshot:$NoSnapshot
        $run = Invoke-UnmappedConceptCuration -DataRoot $script:Root
        @($run.Results.ReasonCode | Sort-Object -Unique) | Should -Be @($Code)
    }

    It 'stops at -CandidateLimit, oldest document first, and refuses more than the weekly limit' {
        Add-Doc 'doc-a' @('alpha one') @('Ann') -Ingested '2026-02-01'
        Add-Doc 'doc-b' @('beta one') @('Bob') -Ingested '2026-01-01'
        $run = Invoke-UnmappedConceptCuration -DataRoot $script:Root -CandidateLimit 1
        $run.NewGroupCount | Should -Be 1
        ($run.Results | Where-Object DocId -EQ 'doc-b').ReasonCode | Should -Be 'insufficient_independent_documents'
        ($run.Results | Where-Object DocId -EQ 'doc-a').ReasonCode | Should -Be 'weekly_candidate_limit'
        { Invoke-UnmappedConceptCuration -DataRoot $script:Root -CandidateLimit 76 } | Should -Throw
    }

    It 'counts this week''s earlier run records against both weekly limits' {
        Add-Doc 'doc-a' @('alpha one') @('Ann')
        $week = InModuleScope AITriad { (Get-CurationWeekWindow).WeekId }
        Set-Json (Join-Path $script:Root 'curation' 'unmapped-concepts' 'runs' 'earlier.json') @{
            week_id = $week; mode = 'Apply'
            new_group_ids = @(1..75 | ForEach-Object { "ucg-$_" }); added_ids = @('x-1', 'x-2', 'x-3')
        }
        $run = Invoke-UnmappedConceptCuration -DataRoot $script:Root
        $run.CandidateRemaining | Should -Be 0
        $run.AdditionRemaining | Should -Be 7
        $run.Results[0].ReasonCode | Should -Be 'weekly_candidate_limit'
    }

    It 'leaves an idea with no claim sentence waiting instead of failing the run' {
        Add-Doc 'doc-a' @('', 'alpha one') @('Ann')
        $run = Invoke-UnmappedConceptCuration -DataRoot $script:Root
        ($run.Results | Where-Object Concept -EQ '').ReasonCode | Should -Be 'missing_claim'
        $run.DiscoveredCount | Should -Be 2
    }

    It 'reuses a matching final result from an earlier run' {
        Add-Doc 'doc-a' @('alpha one') @('Ann')
        Add-Doc 'doc-b' @('alpha two') @('Bob')
        $first = Invoke-UnmappedConceptCuration -DataRoot $script:Root
        Set-Json (Join-Path $script:Root 'curation' 'unmapped-concepts' 'runs' 'earlier.json') @{
            week_id = '2000-01-03'; mode = 'Evaluate'; settings_sha256 = $first.SettingsHash
            results = @($first.Results | ForEach-Object {
                @{ is_final = $true; decision = 'attach'; reason_code = 'same_idea'; node_id = 'saf-beliefs-001'
                    concept_fingerprint = $_.ConceptFingerprint; group_fingerprint = $_.GroupFingerprint; nearest_fingerprint = $_.NearestFingerprint }
            })
        }
        $run = Invoke-UnmappedConceptCuration -DataRoot $script:Root
        $run.CacheHitCount | Should -Be 2
        @($run.Results.Decision | Sort-Object -Unique) | Should -Be @('attach')
        $run.NewGroupCount | Should -Be 0
    }

    It 'joins the 20 nearest by meaning with the 20 nearest by shared words' {
        # 25 nodes near in meaning and unknown to the word search; 22 that share words and have no embedding, except 101, which both searches find.
        Mock -ModuleName AITriad Get-NodeEmbeddingsCache {
            $h = @{ 'saf-beliefs-101' = [double[]](1, 0, 0, 0) }
            foreach ($k in 1..25) { $h['saf-beliefs-{0:d3}' -f $k] = [double[]](1, ($k * 0.02), 0, 0) }
            $h
        }
        Set-Nodes @(foreach ($k in 1..22) {
                @{ id = 'saf-beliefs-{0}' -f (100 + $k); label = "shared $k"; description = 'alpha robots deserve welfare ' + ((1..$k | ForEach-Object { "filler$_" }) -join ' ') }
            })
        Add-Doc 'doc-a' @('alpha robots deserve welfare') @('Ann')
        $run = Invoke-UnmappedConceptCuration -DataRoot $script:Root
        $found = @($run.Results[0].Checks[0].Evidence)
        $expected = @('saf-beliefs-101') + @(1..19 | ForEach-Object { 'saf-beliefs-{0:d3}' -f $_ }) + @(102..120 | ForEach-Object { "saf-beliefs-$_" })
        @($found.NodeId | Sort-Object) | Should -Be @($expected | Sort-Object)
        ($found | Where-Object NodeId -EQ 'saf-beliefs-101').Search | Should -Be @('meaning', 'shared words')
    }

    It 'names a match found by words alone as a possible duplicate, without camp, quote or score' {
        Mock -ModuleName AITriad Get-NodeEmbeddingsCache { @{ 'saf-beliefs-001' = [double[]](0, 1, 0, 0) } }
        Set-Nodes @(@{ id = 'saf-beliefs-900'; label = 'Welfare of machines'; description = 'alpha robots deserve welfare' })
        Add-Doc 'doc-a' @('alpha robots deserve welfare') @('Ann')
        $list = (Invoke-UnmappedConceptCuration -DataRoot $script:Root).PersonReviewList
        $list | Should -Match 'Possible duplicate of saf-beliefs-900 Welfare of machines \[shared words\]'
        $list | Should -Not -Match 'safetyist|accelerationist|skeptic|similarity|quote|\d\.\d|"'
    }

    It 'says exactly that the search found no duplicate' {
        # The meaning search runs on a comparable vector and returns nothing; the taxonomy is empty.
        Mock -ModuleName AITriad Find-NearestNodeForConcept { [pscustomobject]@{ BestSimilarity = -1.0; BestNodeId = $null; Top3 = @(); Nearest = @() } }
        Add-Doc 'doc-a' @('alpha one') @('Ann')
        $list = (Invoke-UnmappedConceptCuration -DataRoot $script:Root).PersonReviewList
        ($list -split "`n") | Should -Contain '  no duplicate found by the search'
        $list | Should -Not -Match '\bnew\b'
    }

    It 'says that only the word search ran when there are no taxonomy embeddings' {
        Mock -ModuleName AITriad Get-NodeEmbeddingsCache { @{} }
        Add-Doc 'doc-a' @('alpha one') @('Ann')
        $list = (Invoke-UnmappedConceptCuration -DataRoot $script:Root -WarningAction SilentlyContinue).PersonReviewList
        ($list -split "`n") | Should -Contain '  no duplicate found by the shared-word search; meaning search unavailable'
        $list | Should -Not -Match 'no duplicate found by the search'
    }

    It 'reports the meaning search as unavailable when no cached vector has the claim dimension' {
        Mock -ModuleName AITriad Get-NodeEmbeddingsCache { @{ 'saf-beliefs-001' = [double[]](1, 0) } }
        Add-Doc 'doc-a' @('alpha one') @('Ann')
        Add-Doc 'doc-b' @('alpha two') @('Bob')
        $run = Invoke-UnmappedConceptCuration -DataRoot $script:Root -WarningAction SilentlyContinue
        @($run.Results.ReasonCode | Sort-Object -Unique) | Should -Be @('meaning_search_unavailable')
        ($run.PersonReviewList -split "`n") | Should -Contain '  no duplicate found by the shared-word search; meaning search unavailable'
        $run.PersonReviewList | Should -Not -Match 'no duplicate found by the search'
    }

    It 'warns once when some cached vectors have another dimension, and compares the rest' {
        Mock -ModuleName AITriad Get-NodeEmbeddingsCache { @{ 'saf-beliefs-001' = [double[]](1, 0, 0, 0); 'saf-beliefs-002' = [double[]](1, 0) } }
        Add-Doc 'doc-a' @('alpha one', 'beta one') @('Ann')
        $run = Invoke-UnmappedConceptCuration -DataRoot $script:Root -WarningVariable warned -WarningAction SilentlyContinue
        @($warned | Where-Object { "$_" -match 'different dimension' }).Count | Should -Be 1
        @($run.Results[0].Checks[0].Evidence.NodeId) | Should -Be @('saf-beliefs-001')
    }

    It 'stops, naming the run, when a run record''s measured cost is not a number' {
        Add-Doc 'doc-a' @('alpha one') @('Ann')
        $week = InModuleScope AITriad { (Get-CurationWeekWindow).WeekId }
        Set-Json (Join-Path $script:Root 'curation' 'unmapped-concepts' 'runs' 'earlier.json') @{
            run_id = 'ucr-bad-total'; week_id = $week; mode = 'Evaluate'; measured_cost_usd = 'lots'
        }
        { Invoke-UnmappedConceptCuration -DataRoot $script:Root } | Should -Throw '*ucr-bad-total*measured_cost_usd*'
    }

    It 'stops, naming the run, when a cached result''s cost is not a number' {
        Add-Doc 'doc-a' @('alpha one') @('Ann')
        Add-Doc 'doc-b' @('alpha two') @('Bob')
        $first = Invoke-UnmappedConceptCuration -DataRoot $script:Root
        Set-Json (Join-Path $script:Root 'curation' 'unmapped-concepts' 'runs' 'earlier.json') @{
            run_id = 'ucr-bad-result'; week_id = '2000-01-03'; mode = 'Evaluate'; settings_sha256 = $first.SettingsHash
            results = @($first.Results | ForEach-Object {
                @{ is_final = $true; decision = 'attach'; cost_usd = 'free'
                    concept_fingerprint = $_.ConceptFingerprint; group_fingerprint = $_.GroupFingerprint; nearest_fingerprint = $_.NearestFingerprint }
            })
        }
        { Invoke-UnmappedConceptCuration -DataRoot $script:Root } | Should -Throw '*ucr-bad-result*cost_usd*'
    }

    It 'lists an independently supported group first and marks copies and shared authors' {
        Add-Doc 'doc-a' @('beta one') @('Zed') -Ingested '2025-01-01'
        Add-Doc 'doc-b' @('alpha one') @('Ann')
        Add-Doc 'doc-c' @('alpha two') @('Bob')
        Add-Doc 'doc-d' @('alpha three') @('Ann') -DuplicateOf 'doc-b'
        $list = (Invoke-UnmappedConceptCuration -DataRoot $script:Root).PersonReviewList
        $list.IndexOf('doc-b#0') | Should -BeLessThan $list.IndexOf('doc-a#0')
        $list | Should -Match 'doc-d#0 \[copy of doc-b; same authors as doc-b\]'
    }

    It 'does not count two documents from one organisation as independent' {
        Add-Doc 'doc-a' @('alpha one') @('Ann') -Publisher 'Acme'
        Add-Doc 'doc-b' @('alpha two') @('Bob') -Publisher 'Acme'
        $run = Invoke-UnmappedConceptCuration -DataRoot $script:Root
        @($run.Results.ReasonCode | Sort-Object -Unique) | Should -Be @('only_same_organisation_or_news')
    }

    It 'does not count a news story and the paper it reports as independent: <News> first' -ForEach @(
        @{ News = 'doc-a'; Paper = 'doc-b' }
        @{ News = 'doc-b'; Paper = 'doc-a' }
    ) {
        Add-Doc $Paper @('alpha one') @('Ann')
        Add-Doc $News @('alpha two') @('Bob') -ExtraMeta @{ source_type = 'news'; parent_doc_id = $Paper }
        $run = Invoke-UnmappedConceptCuration -DataRoot $script:Root
        @($run.Results.ReasonCode | Sort-Object -Unique) | Should -Be @('only_same_organisation_or_news')
    }

    It 'removes camp names and fixed openings, also after a label, from idea and taxonomy text' {
        $script:Seen = [System.Collections.Generic.List[string]]::new()
        Mock -ModuleName AITriad Get-TextEmbedding { foreach ($t in $Texts) { $script:Seen.Add($t) }; @{} }
        Add-Doc 'doc-a' @() @('Ann') -Extra @(@{ concept = 'The document argues that alpha one'; suggested_label = 'Welfare'; suggested_description = 'A Belief within Safetyist discourse that alpha matters' })
        $null = Invoke-UnmappedConceptCuration -DataRoot $script:Root -WarningAction SilentlyContinue
        @($script:Seen | Sort-Object) | Should -Be @('alpha one', 'Welfare. alpha matters')

        Set-Nodes @(@{ id = 'saf-beliefs-900'; label = 'Machines'; description = 'A Desire within Accelerationist discourse that The document argues that robots count' })
        $masked = InModuleScope AITriad -Parameters @{ Root = $script:Root } {
            (Get-CurationTaxonomyFingerprints -DataRoot $Root -CampNames @('Accelerationist'))['saf-beliefs-900'].MaskedText
        }
        $masked | Should -BeExactly 'Machines. robots count'
    }

    It 'starts the week on Monday, US Eastern: <Now> is in week <Week>' -ForEach @(
        @{ Now = '2026-12-31T15:00:00Z'; Week = '2026-12-28'; Start = '2026-12-28T05:00:00Z' }
        @{ Now = '2026-12-28T04:59:00Z'; Week = '2026-12-21'; Start = '2026-12-21T05:00:00Z' }
        @{ Now = '2026-07-15T12:00:00Z'; Week = '2026-07-13'; Start = '2026-07-13T04:00:00Z' }
    ) {
        $window = InModuleScope AITriad -Parameters @{ Now = $Now } { Get-CurationWeekWindow -Now ([datetimeoffset]$Now) }
        $window.WeekId | Should -Be $Week
        $window.StartUtc.UtcDateTime | Should -Be ([datetimeoffset]$Start).UtcDateTime
    }

    It 'reads sources from an explicit -DataRoot, not from a different AI_TRIAD_SOURCES_ROOT' {
        Add-Doc 'doc-a' @('alpha one') @('Ann')
        Add-Doc 'doc-b' @('alpha two') @('Bob')
        $saved = $env:AI_TRIAD_SOURCES_ROOT
        try {
            $env:AI_TRIAD_SOURCES_ROOT = Join-Path $script:Root 'other-sources'
            [void][System.IO.Directory]::CreateDirectory($env:AI_TRIAD_SOURCES_ROOT)
            $run = Invoke-UnmappedConceptCuration -DataRoot $script:Root
        }
        finally { $env:AI_TRIAD_SOURCES_ROOT = $saved }
        @($run.Results.ReasonCode | Sort-Object -Unique) | Should -Be @('evaluation_required')
    }

    It 'refuses a data root that does not exist' {
        { Invoke-UnmappedConceptCuration -DataRoot (Join-Path $script:Root 'nope') } | Should -Throw '*does not exist*'
    }
}

Describe 'Get-NodeEmbeddingsCache with a malformed entry (t/3908)' {
    It 'warns about the bad node, skips it and keeps the valid ones' {
        Set-Json (Join-Path $script:Root 'taxonomy' 'Origin' 'embeddings.json') @{
            nodes = @{ 'saf-beliefs-001' = @{ vector = @(1, 0) }; 'saf-beliefs-002' = @{ vector = @('not a number') } }
        }
        $result = InModuleScope AITriad -Parameters @{ Root = $script:Root } {
            $cache = Get-NodeEmbeddingsCache -DataRoot $Root -WarningVariable warned -WarningAction SilentlyContinue
            @{ Ids = @($cache.Keys); Warnings = @($warned | ForEach-Object { "$_" }) }
        }
        $result.Ids | Should -Be @('saf-beliefs-001')
        $result.Warnings.Count | Should -Be 1
        $result.Warnings[0] | Should -Match 'saf-beliefs-002.*skipped'
    }
}

Describe 'Get-NodeEmbeddingsCache with a JSON null file (t/3908)' {
    It 'warns and reports the embeddings as unavailable' {
        $path = Join-Path $script:Root 'taxonomy' 'Origin' 'embeddings.json'
        [void][System.IO.Directory]::CreateDirectory((Split-Path -Parent $path))
        Assert-PathUnderRoot -Path $path -Root $script:Root
        [System.IO.File]::WriteAllText($path, 'null')
        $result = InModuleScope AITriad -Parameters @{ Root = $script:Root } {
            $cache = Get-NodeEmbeddingsCache -DataRoot $Root -WarningVariable warned -WarningAction SilentlyContinue
            @{ Unavailable = $null -eq $cache; Warnings = @($warned | ForEach-Object { "$_" }) }
        }
        $result.Unavailable | Should -BeTrue
        $result.Warnings[0] | Should -Match 'JSON null'
    }
}
