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
        # A vector is only searched when its id is a camp or situation idea in this data copy.
        Set-Nodes @(@{ id = 'saf-beliefs-001'; label = 'Unrelated'; description = 'zzz' })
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
        @($run.Results[0].Checks.Name) | Should -Be @('not_already_present', 'source_support', 'second_opinion', 'supported', 'addition_limit')
        $run.Results[0].Decision | Should -Be 'wait'
    }

    It 'passes the free checks for one idea in two documents by different authors' {
        Add-Doc 'doc-a' @('alpha one') @('Ann')
        Add-Doc 'doc-b' @('alpha two') @('Bob')
        $run = Invoke-UnmappedConceptCuration -DataRoot $script:Root
        @($run.Results.GroupId | Sort-Object -Unique).Count | Should -Be 1
        @($run.Results.ReasonCode | Sort-Object -Unique) | Should -Be @('person_review_required')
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

    It 'uses -CandidateLimit only to shorten the printed list, after checking every group, independent ones first' {
        Add-Doc 'doc-a' @('beta one') @('Zed') -Ingested '2025-01-01'
        Add-Doc 'doc-b' @('alpha one') @('Ann')
        Add-Doc 'doc-c' @('alpha two') @('Bob')
        $run = Invoke-UnmappedConceptCuration -DataRoot $script:Root -CandidateLimit 1
        $run.SelectedGroupCount | Should -Be 1
        $run.Results.Count | Should -Be 3
        @($run.Results | Where-Object InShortlist | ForEach-Object DocId | Sort-Object) | Should -Be @('doc-b', 'doc-c')
        ($run.Results | Where-Object DocId -EQ 'doc-a').ReasonCode | Should -Be 'insufficient_independent_documents'
        $run.PersonReviewList | Should -Not -Match 'doc-a#0'
    }

    It 'carries no run-history, cache or weekly-cost fields' {
        Add-Doc 'doc-a' @('alpha one') @('Ann')
        $run = Invoke-UnmappedConceptCuration -DataRoot $script:Root
        @($run.PSObject.Properties.Name | Where-Object { $_ -match 'Week|Cost|Cache|Paid|Remaining|NewGroup|AddedIds' }) | Should -BeNullOrEmpty
        @($run.Results[0].PSObject.Properties.Name | Where-Object { $_ -match 'Cost|Cache|Fingerprint|Revision|Models' }) | Should -BeNullOrEmpty
    }

    It 'leaves an idea with no claim sentence waiting instead of failing the run' {
        Add-Doc 'doc-a' @('', 'alpha one') @('Ann')
        $run = Invoke-UnmappedConceptCuration -DataRoot $script:Root
        ($run.Results | Where-Object Concept -EQ '').ReasonCode | Should -Be 'missing_claim'
        $run.DiscoveredCount | Should -Be 2
    }

    It 'joins the 20 nearest by meaning with the 20 nearest by shared words' {
        # 25 nodes near in meaning and unknown to the word search; 22 that share words and have no embedding, except 101, which both searches find.
        Mock -ModuleName AITriad Get-NodeEmbeddingsCache {
            $h = @{ 'saf-beliefs-101' = [double[]](1, 0, 0, 0) }
            foreach ($k in 1..25) { $h['saf-beliefs-{0:d3}' -f $k] = [double[]](1, ($k * 0.02), 0, 0) }
            $h
        }
        Set-Nodes @(
            foreach ($k in 1..25) { @{ id = 'saf-beliefs-{0:d3}' -f $k; label = "other $k"; description = 'zzz' } }
            foreach ($k in 1..22) {
                @{ id = 'saf-beliefs-{0}' -f (100 + $k); label = "shared $k"; description = 'alpha robots deserve welfare ' + ((1..$k | ForEach-Object { "filler$_" }) -join ' ') }
            })
        Add-Doc 'doc-a' @('alpha robots deserve welfare') @('Ann')
        $run = Invoke-UnmappedConceptCuration -DataRoot $script:Root
        $found = @($run.Results[0].Checks[0].Evidence)
        $expected = @('saf-beliefs-101') + @(1..19 | ForEach-Object { 'saf-beliefs-{0:d3}' -f $_ }) + @(102..120 | ForEach-Object { "saf-beliefs-$_" })
        @($found.NodeId | Sort-Object) | Should -Be @($expected | Sort-Object)
        ($found | Where-Object NodeId -EQ 'saf-beliefs-101').Search | Should -Be @('meaning', 'shared words')
        # How near each is in meaning, a shared-word match too, so the weekly report can put the nearest first (t/3905).
        ($found | Where-Object NodeId -EQ 'saf-beliefs-001').Similarity | Should -BeGreaterThan ($found | Where-Object NodeId -EQ 'saf-beliefs-010').Similarity
        @($found | Where-Object { $null -eq $_.Similarity } | ForEach-Object NodeId) | Should -Be @(102..120 | ForEach-Object { "saf-beliefs-$_" })
    }

    It 'names a match found by words alone as a possible duplicate, without camp, quote or score' {
        Mock -ModuleName AITriad Get-NodeEmbeddingsCache { @{ 'saf-beliefs-001' = [double[]](0, 1, 0, 0) } }
        Set-Nodes @(@{ id = 'saf-beliefs-900'; label = 'Welfare of machines'; description = 'alpha robots deserve welfare' })
        Add-Doc 'doc-a' @('alpha robots deserve welfare') @('Ann')
        $list = (Invoke-UnmappedConceptCuration -DataRoot $script:Root).PersonReviewList
        $list | Should -Match 'Possible duplicate of saf-beliefs-900 Welfare of machines \[shared words\]'
        $list | Should -Not -Match 'safetyist|accelerationist|skeptic|similarity|quote|\d\.\d|"'
    }

    It 'searches camp and situation ideas by meaning, not policy or conflict vectors' {
        Mock -ModuleName AITriad Get-NodeEmbeddingsCache {
            @{ 'pol-001' = [double[]](1, 0, 0, 0); 'conflict-001' = [double[]](1, 0, 0, 0); 'saf-beliefs-001' = [double[]](0, 1, 0, 0) }
        }
        Add-Doc 'doc-a' @('alpha one') @('Ann')
        $run = Invoke-UnmappedConceptCuration -DataRoot $script:Root
        @($run.Results[0].Checks[0].Evidence.NodeId) | Should -Be @('saf-beliefs-001')
        $run.PersonReviewList | Should -Not -Match 'pol-001|conflict-001'
    }

    It 'notes that some ideas may be statistics, and says when a duplicate already lists the document' {
        Set-Nodes @(@{ id = 'saf-beliefs-001'; label = 'Unrelated'; description = 'zzz'; source_refs = @('doc-a') })
        Add-Doc 'doc-a' @('alpha one') @('Ann')
        Add-Doc 'doc-b' @('alpha two') @('Bob')
        $list = (Invoke-UnmappedConceptCuration -DataRoot $script:Root).PersonReviewList
        $list | Should -Match 'statistics or definitions'
        @($list -split "`n" | Where-Object { $_ -match 'already lists that idea as a source' }).Count | Should -Be 1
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
        Set-Nodes @('001', '002' | ForEach-Object { @{ id = "saf-beliefs-$_"; label = 'Unrelated'; description = 'zzz' } })
        Add-Doc 'doc-a' @('alpha one', 'beta one') @('Ann')
        $run = Invoke-UnmappedConceptCuration -DataRoot $script:Root -WarningVariable warned -WarningAction SilentlyContinue
        @($warned | Where-Object { "$_" -match 'different dimension' }).Count | Should -Be 1
        @($run.Results[0].Checks[0].Evidence.NodeId) | Should -Be @('saf-beliefs-001')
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

    It 'does not count two documents from one web domain as independent when neither names an organisation' {
        Add-Doc 'doc-a' @('alpha one') @('Ann') -ExtraMeta @{ url = 'https://www.example.org/a' }
        Add-Doc 'doc-b' @('alpha two') @('Bob') -ExtraMeta @{ url = 'https://example.org/b' }
        $run = Invoke-UnmappedConceptCuration -DataRoot $script:Root
        @($run.Results.ReasonCode | Sort-Object -Unique) | Should -Be @('only_same_organisation_or_news')
    }

    It 'does not treat a shared publication or social host as an organisation: <_>' -ForEach @(
        'arxiv.org', 'www.arxiv.org', 'doi.org', 'linkedin.com', 'uk.linkedin.com', 'researchgate.net',
        'jdsupra.com', 'jstor.org', 'medium.com', 'en.wikipedia.org', 'ssrn.com', 'papers.ssrn.com',
        'substack.com', 'someone.substack.com', 'github.com', 'youtube.com', 'youtu.be', 'web.archive.org'
    ) {
        Add-Doc 'doc-a' @('alpha one') @('Ann') -ExtraMeta @{ url = "https://$_/a" }
        Add-Doc 'doc-b' @('alpha two') @('Bob') -ExtraMeta @{ url = "https://$_/b" }
        $run = Invoke-UnmappedConceptCuration -DataRoot $script:Root
        @($run.Results.ReasonCode | Sort-Object -Unique) | Should -Be @('person_review_required')
    }

    It 'still treats a look-alike domain as an organisation' {
        Add-Doc 'doc-a' @('alpha one') @('Ann') -ExtraMeta @{ url = 'https://notmedium.com/a' }
        Add-Doc 'doc-b' @('alpha two') @('Bob') -ExtraMeta @{ url = 'https://notmedium.com/b' }
        $run = Invoke-UnmappedConceptCuration -DataRoot $script:Root
        @($run.Results.ReasonCode | Sort-Object -Unique) | Should -Be @('only_same_organisation_or_news')
    }

    It 'says the organisation check does not run without a URL or an organisation' {
        Add-Doc 'doc-a' @('alpha one') @('Ann')
        $list = (Invoke-UnmappedConceptCuration -DataRoot $script:Root).PersonReviewList
        $list | Should -Match 'no URL and no organisation field, the organisation check does not run'
    }

    It 'counts an explicitly related pair as one source, with no news file type: <Field> on <Child>' -ForEach @(
        @{ Field = 'parent_doc_id'; Child = 'doc-a'; Parent = 'doc-b' }
        @{ Field = 'parent_doc_id'; Child = 'doc-b'; Parent = 'doc-a' }
        @{ Field = 'same_as'; Child = 'doc-b'; Parent = 'doc-a' }
    ) {
        Add-Doc $Parent @('alpha one') @('Ann')
        Add-Doc $Child @('alpha two') @('Bob') -ExtraMeta @{ $Field = $Parent }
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

    It 'removes the observed opening: <Opening>' -ForEach @(
        @{ Opening = 'A Belief within Skeptic discourse that ' }, @{ Opening = 'An Intention within Skeptic discourse that ' },
        @{ Opening = 'A situation concept that ' }, @{ Opening = 'A situation concept ' },
        @{ Opening = 'The document argues that ' }, @{ Opening = 'The document claims that ' }, @{ Opening = 'The document reports that ' },
        @{ Opening = 'The document states that ' }, @{ Opening = 'The document notes that ' }, @{ Opening = 'The document suggests that ' },
        @{ Opening = 'The document describes ' }
    ) {
        InModuleScope AITriad -Parameters @{ Text = "${Opening}robots count" } {
            Remove-CurationCampMarkers -Text $Text -CampNames @('Skeptic') | Should -BeExactly 'robots count'
        }
    }

    It 'puts matches found by both searches first, and cites no ticket in the note' {
        Set-Nodes @(
            @{ id = 'saf-beliefs-001'; label = 'Unrelated'; description = 'zzz' }
            @{ id = 'saf-beliefs-002'; label = 'Machines'; description = 'alpha robots deserve welfare' })
        Mock -ModuleName AITriad Get-NodeEmbeddingsCache { @{ 'saf-beliefs-001' = [double[]](1, 0, 0, 0); 'saf-beliefs-002' = [double[]](1, 1, 0, 0) } }
        Add-Doc 'doc-a' @('alpha robots deserve welfare') @('Ann')
        $run = Invoke-UnmappedConceptCuration -DataRoot $script:Root
        @($run.Results[0].Checks[0].Evidence.NodeId) | Should -Be @('saf-beliefs-002', 'saf-beliefs-001')
        $run.PersonReviewList | Should -Not -Match 't/\d'
    }

    It 'reports progress under id 3908, closes it, and records the elapsed seconds' {
        Mock -ModuleName AITriad Write-Progress { }
        Mock -ModuleName AITriad Find-NearestNodeForConcept { Start-Sleep -Milliseconds 60; [pscustomobject]@{ Nearest = @() } }
        Add-Doc 'doc-a' @('alpha one') @('Ann')
        $run = Invoke-UnmappedConceptCuration -DataRoot $script:Root
        Should -Invoke -ModuleName AITriad Write-Progress -ParameterFilter { $Id -eq 3908 -and $Status -eq 'Checking idea 1 of 1' }
        Should -Invoke -ModuleName AITriad Write-Progress -ParameterFilter { $Id -eq 3908 -and $Completed }
        $run.ElapsedSeconds | Should -BeGreaterThan 0
    }

    It 'asks for the local embeddings offline' {
        Add-Doc 'doc-a' @('alpha one') @('Ann')
        $null = Invoke-UnmappedConceptCuration -DataRoot $script:Root
        Should -Invoke -ModuleName AITriad Get-TextEmbedding -ParameterFilter { $Offline } -Times 1 -Exactly
    }

    It 'finishes with a warning and every idea waiting when there are no local embeddings' {
        Mock -ModuleName AITriad Get-TextEmbedding { $null }
        Add-Doc 'doc-a' @('alpha one') @('Ann')
        Add-Doc 'doc-b' @('alpha two') @('Bob')
        $run = Invoke-UnmappedConceptCuration -DataRoot $script:Root -WarningVariable warned -WarningAction SilentlyContinue
        $run.Results.Count | Should -Be 2
        @($run.Results.Decision | Sort-Object -Unique) | Should -Be @('wait')
        @($warned | Where-Object { "$_" -match 'local embeddings are unavailable' }).Count | Should -Be 1
    }

    It 'counts a marked duplicate with different authors as one source' {
        Add-Doc 'doc-a' @('alpha one') @('Ann')
        Add-Doc 'doc-b' @('alpha two') @('Bob') -DuplicateOf 'doc-a'
        $run = Invoke-UnmappedConceptCuration -DataRoot $script:Root
        @($run.Results.ReasonCode | Sort-Object -Unique) | Should -Be @('only_copies')
    }

    It 'says the copy''s original is already a source of the duplicate' {
        Set-Nodes @(@{ id = 'saf-beliefs-001'; label = 'Unrelated'; description = 'zzz'; source_refs = @('doc-a') })
        Add-Doc 'doc-a' @() @('Ann')
        Add-Doc 'doc-b' @('alpha two') @('Bob') -DuplicateOf 'doc-a'
        $list = (Invoke-UnmappedConceptCuration -DataRoot $script:Root).PersonReviewList
        $list | Should -Match 'already lists that idea as a source'
    }

    It 'keeps an idea waiting when its source metadata cannot be read' {
        Add-Doc 'doc-a' @('alpha one') @('Ann')
        [System.IO.File]::WriteAllText((Join-Path $script:Root 'sources' 'doc-a' 'metadata.json'), '{ not json')
        $run = Invoke-UnmappedConceptCuration -DataRoot $script:Root -WarningAction SilentlyContinue
        $run.Results[0].ReasonCode | Should -Be 'source_metadata_error'
    }

    It 'counts an unreadable summary and reads the rest' {
        Add-Doc 'doc-a' @('alpha one') @('Ann')
        [System.IO.File]::WriteAllText((Join-Path $script:Root 'summaries' 'doc-b.json'), '{ not json')
        $run = Invoke-UnmappedConceptCuration -DataRoot $script:Root -WarningAction SilentlyContinue
        $run.UnreadableFileCount | Should -Be 1
        $run.DiscoveredCount | Should -Be 1
    }

    It 'lists the oldest group first, then by document name when the dates tie' {
        Add-Doc 'doc-c' @('gamma one') @('Cid') -Ingested '2026-01-02'
        Add-Doc 'doc-b' @('beta one') @('Bob') -Ingested '2026-01-02'
        Add-Doc 'doc-d' @('alpha one') @('Dee') -Ingested '2026-01-01'
        $list = (Invoke-UnmappedConceptCuration -DataRoot $script:Root).PersonReviewList
        $list.IndexOf('doc-d#0') | Should -BeLessThan $list.IndexOf('doc-b#0')
        $list.IndexOf('doc-b#0') | Should -BeLessThan $list.IndexOf('doc-c#0')
    }

    It 'reads nothing for a document id that would leave the sources folder: <Id>' -ForEach @(
        @{ Id = '..' }, @{ Id = '..\outside' }, @{ Id = 'a/b' }
    ) {
        InModuleScope AITriad -Parameters @{ Id = $Id; Dir = (Join-Path $script:Root 'sources') } {
            $resolution = Get-SourceResolution -SourcesDir $Dir -IndexPath (Join-Path $Dir 'no-index.json')
            $fact = Get-CurationSourceFact -DocId $Id -SourcesDir $Dir -Resolution $resolution -PrimaryDomains @()
            $fact.Error | Should -Be 'invalid_doc_id'
            $fact.MetadataPresent | Should -BeFalse
            $fact.SourceTextPresent | Should -BeFalse
        }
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
        @($run.Results.ReasonCode | Sort-Object -Unique) | Should -Be @('person_review_required')
    }

    It 'stops with an actionable error when the sources folder is missing' {
        Add-Doc 'doc-a' @('alpha one') @('Ann')
        { Invoke-UnmappedConceptCuration -DataRoot $script:Root -SourcesRoot (Join-Path $script:Root 'no-sources') } |
            Should -Throw '*no-sources*does not exist*-SourcesRoot*'
    }

    It 'refuses a data root that does not exist' {
        { Invoke-UnmappedConceptCuration -DataRoot (Join-Path $script:Root 'nope') } | Should -Throw '*does not exist*'
    }
}

Describe 'Invoke-UnmappedConceptCuration on a second data copy (t/3908)' {
    BeforeAll {
        function New-Copy([string]$Name, [string]$Doc, [string]$NodeId) {
            $copy = Join-Path $script:Root $Name
            Set-Json (Join-Path $copy 'summaries' "$Doc.json") @{ doc_id = $Doc; unmapped_concepts = @(@{ concept = 'alpha one' }) }
            Set-Json (Join-Path $copy 'sources' $Doc 'metadata.json') @{ id = $Doc; authors = @('Ann') }
            Set-Json (Join-Path $copy 'taxonomy' 'Origin' 'safetyist.json') @{ nodes = @(@{ id = $NodeId; label = 'Unrelated'; description = 'zzz' }) }
            Set-Json (Join-Path $copy 'taxonomy' 'Origin' 'embeddings.json') @{ nodes = @{ $NodeId = @{ vector = @(1, 0) } } }
            $copy
        }
    }

    It 'reads that copy''s summaries, vectors and taxonomy' {
        Mock -ModuleName AITriad Get-TextEmbedding { $h = @{}; foreach ($i in $Ids) { $h[$i] = [double[]](1, 0) }; $h }
        $first = New-Copy 'copy-one' 'doc-one' 'saf-beliefs-111'
        $second = New-Copy 'copy-two' 'doc-two' 'saf-beliefs-222'
        foreach ($case in @(@($first, 'doc-one', 'saf-beliefs-111'), @($second, 'doc-two', 'saf-beliefs-222'))) {
            $run = Invoke-UnmappedConceptCuration -DataRoot $case[0] -WarningAction SilentlyContinue
            $run.Results.DocId | Should -Be $case[1]
            @($run.Results[0].Checks[0].Evidence.NodeId) | Should -Be @($case[2])
        }
    }
}

Describe 'Get-TextEmbedding -Offline (t/3908)' {
    It 'sets the offline variables while Python runs and restores them afterwards' {
        $names = 'HF_HUB_OFFLINE', 'TRANSFORMERS_OFFLINE', 'PYTHONDONTWRITEBYTECODE'
        $saved = @{}
        foreach ($n in $names) { $saved[$n] = [Environment]::GetEnvironmentVariable($n) }
        try {
            $env:HF_HUB_OFFLINE = '0'
            $env:TRANSFORMERS_OFFLINE = $null
            $env:PYTHONDONTWRITEBYTECODE = $null
            # A function wins over the python application, so no interpreter runs.
            function global:python {
                $global:t3908Seen = "$env:HF_HUB_OFFLINE,$env:TRANSFORMERS_OFFLINE,$env:PYTHONDONTWRITEBYTECODE"
                $global:LASTEXITCODE = 0
                '{"a::0":[1,0]}'
            }
            $out = InModuleScope AITriad { Get-TextEmbedding -Texts @('alpha') -Ids @('a') -Offline }
            $global:t3908Seen | Should -Be '1,1,1'
            @($out['a']) | Should -Be @(1, 0)
            $env:HF_HUB_OFFLINE | Should -Be '0'
            $env:TRANSFORMERS_OFFLINE | Should -BeNullOrEmpty
            $env:PYTHONDONTWRITEBYTECODE | Should -BeNullOrEmpty
        }
        finally {
            Remove-Item -Path Function:\python -ErrorAction SilentlyContinue
            @(Get-Command python -CommandType Function -ErrorAction SilentlyContinue).Count | Should -Be 0
            Remove-Variable t3908Seen -Scope Global -ErrorAction SilentlyContinue
            foreach ($n in $names) { [Environment]::SetEnvironmentVariable($n, $saved[$n]) }
        }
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
