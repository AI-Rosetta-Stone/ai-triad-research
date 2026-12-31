# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Invoke-UnmappedConceptCuration {
    <#
    .SYNOPSIS
        Previews ideas waiting in document summaries and gives a person a grouped review list.
    .DESCRIPTION
        Discovers unmapped_concepts without resolved_node_id and groups similar claims with
        local embeddings. Duplicate search takes 20 nearest taxonomy ideas by meaning plus
        20 by shared words, after fixed openings and camp names are removed. Only camp and
        situation ideas are searched; policy and conflict vectors are excluded. The results
        are possible duplicates for a person, never a novelty verdict. Free source, copy,
        author, organisation-domain and explicit-document-relation prechecks run offline.

        This Preview never calls an AI API and never writes the data copy or corpus. Local
        embeddings use the offline model cache; an uncached model makes the meaning search
        unavailable with a WARN rather than downloading it. All groups are checked and
        independent groups are sorted first before -CandidateLimit limits the printed list.

        The list does not show a suggested camp, quote or similarity score. It warns that
        some listed ideas may be statistics or definitions, not real ideas.
        'No duplicate found by the search' never means 'new'. Organisation comparison
        uses source URL domains when no organisation field exists. Explicit related-document
        links count as one source; news is not inferred from a file's storage type. Known
        publication and social hosts are excluded from organisation inference. Without a
        URL or organisation field, the organisation check does not run. The primary-source
        domain list is empty in this slice, so no primary-source path fires.
    .PARAMETER DataRoot
        Optional data copy to read. Defaults to Get-DataRoot. An explicit copy reads sources
        from its own sources_dir, not ambient source-root overrides; use -SourcesRoot when
        the source copy is separate. Preview never writes the data copy or corpus.
    .PARAMETER SourcesRoot
        Optional explicit source copy. Used only for source metadata and snapshot reads.
    .PARAMETER DocId
        Wildcard pattern for summary file names. Default '*'.
    .PARAMETER CandidateLimit
        Maximum groups printed in the person list after independent-first sorting. Default
        75. This is a display limit, not a weekly budget; every group is checked.
    .OUTPUTS
        UnmappedConceptCurationRun, whose Results contain one row per unresolved concept.
    .EXAMPLE
        Invoke-UnmappedConceptCuration -CandidateLimit 75
        # Read-only preview; no paid calls and no corpus writes.
    .LINK
        Repair-UnmappedConcepts
    .LINK
        Show-AITriadHelp
    #>
    [CmdletBinding()]
    [OutputType('UnmappedConceptCurationRun')]
    param(
        [string]$DataRoot,
        [string]$SourcesRoot,
        [string]$DocId = '*',
        [ValidateRange(1, 1000)][int]$CandidateLimit = 75
    )

    Set-StrictMode -Version Latest
    $ErrorActionPreference = 'Stop'
    $Stopwatch = [System.Diagnostics.Stopwatch]::StartNew()
    $ExplicitDataRoot = $PSBoundParameters.ContainsKey('DataRoot')
    if (-not $DataRoot) { $DataRoot = Get-DataRoot }
    if ([string]::IsNullOrWhiteSpace($DataRoot)) {
        throw (New-ActionableError -AsErrorRecord -Goal 'Preview unmapped-concept curation' `
            -Problem 'No data root could be resolved.' -Location 'Invoke-UnmappedConceptCuration' `
            -NextSteps @('Set AI_TRIAD_DATA_ROOT, check .aitriad.json, or pass -DataRoot.'))
    }
    $DataRoot = [System.IO.Path]::GetFullPath($DataRoot)
    if (-not (Test-Path -LiteralPath $DataRoot -PathType Container)) {
        throw (New-ActionableError -AsErrorRecord -Goal 'Preview unmapped-concept curation' `
            -Problem "Data root '$DataRoot' does not exist." -Location 'Invoke-UnmappedConceptCuration' `
            -NextSteps @('Pass an existing data copy to -DataRoot.'))
    }

    $RuleSet = Get-CurationSettings
    $Settings = $RuleSet.Values
    $NowUtc = [datetimeoffset]::UtcNow
    $RunId = 'ucr-{0}-{1}' -f $NowUtc.ToString('yyyyMMddTHHmmssZ'), ([guid]::NewGuid().ToString('N').Substring(0, 8))
    $Run = [UnmappedConceptCurationRun]::new()
    $Run.RunId = $RunId
    $Run.Mode = 'Preview'
    $Run.DataRoot = $DataRoot
    $Run.SettingsHash = $RuleSet.Hash
    $Run.PersonReviewList = ''

    $SummariesDir = Get-SummariesDir -DataRoot $DataRoot
    if (-not (Test-Path -LiteralPath $SummariesDir -PathType Container)) {
        throw (New-ActionableError -AsErrorRecord -Goal 'Preview unmapped-concept curation' `
            -Problem "Summaries directory '$SummariesDir' does not exist." -Location 'Invoke-UnmappedConceptCuration' `
            -NextSteps @('Check the data copy and its configured summaries_dir.'))
    }

    $Candidates = [System.Collections.Generic.List[object]]::new()
    $ResolvedSkipped = 0
    $NullSkipped = 0
    $Unreadable = 0
    $SummaryFiles = @(Get-ChildItem -LiteralPath $SummariesDir -Filter '*.json' -File | Where-Object { $_.BaseName -like $DocId } | Sort-Object Name)
    foreach ($File in $SummaryFiles) {
        try { $Summary = ConvertFrom-JsonPreserveShape -Json ([System.IO.File]::ReadAllText($File.FullName)) }
        catch { $Unreadable++; Write-Warning "Invoke-UnmappedConceptCuration: could not parse $($File.Name): $($_.Exception.Message)"; continue }
        $Concepts = @(Get-CurationValue -InputObject $Summary -Name 'unmapped_concepts' -Default @())
        $NullInFile = 0
        for ($Index = 0; $Index -lt $Concepts.Count; $Index++) {
            $Concept = $Concepts[$Index]
            if ($null -eq $Concept) { $NullInFile++; continue }
            $Resolved = [string](Get-CurationValue -InputObject $Concept -Name 'resolved_node_id' -Default '')
            if (-not [string]::IsNullOrWhiteSpace($Resolved)) { $ResolvedSkipped++; continue }
            $Candidates.Add([pscustomobject]@{
                DocId = $File.BaseName
                InputIndex = $Candidates.Count
                ConceptIndex = $Index
                Concept = [string](Get-CurationValue -InputObject $Concept -Name 'concept' -Default '')
                Label = [string](Get-CurationValue -InputObject $Concept -Name 'suggested_label' -Default '')
                Description = [string](Get-CurationValue -InputObject $Concept -Name 'suggested_description' -Default '')
                SuggestedPov = [string](Get-CurationValue -InputObject $Concept -Name 'suggested_pov' -Default '')
                SuggestedCategory = [string](Get-CurationValue -InputObject $Concept -Name 'suggested_category' -Default '')
                Source = $null
                MaskedNodeText = ''
                Nearest = @()
                PossibleDuplicates = @()
                MeaningSearchAvailable = $false
                WordSearchAvailable = $false
                GroupId = ''
            })
        }
        if ($NullInFile -gt 0) { $NullSkipped += $NullInFile; Write-Warning "Invoke-UnmappedConceptCuration: skipped $NullInFile null unmapped_concepts entr$(if ($NullInFile -eq 1) { 'y' } else { 'ies' }) in $($File.Name)." }
    }
    $Run.DiscoveredCount = $Candidates.Count
    $Run.ResolvedSkippedCount = $ResolvedSkipped
    $Run.NullSkippedCount = $NullSkipped
    $Run.UnreadableFileCount = $Unreadable
    if ($Candidates.Count -eq 0) { $Run.ElapsedSeconds = [Math]::Round($Stopwatch.Elapsed.TotalSeconds, 2); return $Run }

    if ($SourcesRoot) { $SourcesDir = [System.IO.Path]::GetFullPath($SourcesRoot) }
    elseif ($ExplicitDataRoot) { $SourcesDir = Get-SourcesDir -DataRoot $DataRoot }
    else { $SourcesDir = Get-SourcesDir }
    if (-not (Test-Path -LiteralPath $SourcesDir -PathType Container)) {
        throw (New-ActionableError -AsErrorRecord -Goal 'Read the waiting ideas source documents' `
            -Problem "Sources directory '$SourcesDir' does not exist. A data copy without its own sources folder needs the separate source copy." `
            -Location 'Invoke-UnmappedConceptCuration' `
            -NextSteps @('Pass -SourcesRoot with the matching source copy.', 'Or restore the sources_dir inside the explicit -DataRoot.'))
    }
    $TaxonomyDir = Get-TaxonomyDir -DataRoot $DataRoot
    $Resolution = Get-SourceResolution -SourcesDir $SourcesDir -IndexPath (Join-Path $TaxonomyDir 'sources-index.json')
    $PrimaryDomains = @((Get-CurationValue -InputObject $Settings -Name 'primary_source_domains' -Default @()) | ForEach-Object { [string]$_ })
    $SourceFacts = @{}
    foreach ($Id in @($Candidates.DocId | Sort-Object -Unique)) {
        $SourceFacts[$Id] = Get-CurationSourceFact -DocId $Id -SourcesDir $SourcesDir -Resolution $Resolution -PrimaryDomains $PrimaryDomains
    }
    foreach ($Candidate in $Candidates) { $Candidate.Source = $SourceFacts[$Candidate.DocId] }

    $TopicMaps = Get-TopicNodePrefixMap -DataRoot $DataRoot
    $CampNames = [System.Collections.Generic.List[string]]::new()
    foreach ($Camp in @($TopicMaps.Camps)) {
        foreach ($Value in @($Camp.Key, $Camp.Label, $Camp.ShortLabel)) { if ($Value) { $CampNames.Add([string]$Value) } }
    }
    $Texts = [System.Collections.Generic.List[string]]::new()
    $TextIds = [System.Collections.Generic.List[string]]::new()
    for ($I = 0; $I -lt $Candidates.Count; $I++) {
        $C = $Candidates[$I]
        $NodeText = "$($C.Label). $($C.Description)"
        if ([string]::IsNullOrWhiteSpace(($C.Label + $C.Description))) { $NodeText = $C.Concept }
        $MaskedGroup = Remove-CurationCampMarkers -Text $C.Concept -CampNames $CampNames
        $MaskedNode = Remove-CurationCampMarkers -Text $NodeText -CampNames $CampNames
        if ([string]::IsNullOrWhiteSpace($MaskedNode)) { $MaskedNode = $MaskedGroup }
        $C.MaskedNodeText = $MaskedNode
        if (-not [string]::IsNullOrWhiteSpace($MaskedNode)) { $Texts.Add($MaskedNode); $TextIds.Add("node-$I") }
        if (-not [string]::IsNullOrWhiteSpace($MaskedGroup)) { $Texts.Add($MaskedGroup); $TextIds.Add("group-$I") }
    }
    $Embeddings = Get-TextEmbedding -Texts $Texts.ToArray() -Ids $TextIds.ToArray() -Offline -WarnOnFailure
    if ($null -eq $Embeddings) {
        $Embeddings = @{}
        Write-Warning 'Invoke-UnmappedConceptCuration: local embeddings are unavailable; no idea can pass the semantic prechecks in this run.'
    }
    $TaxonomyFingerprints = Get-CurationTaxonomyFingerprints -DataRoot $DataRoot -CampNames $CampNames
    $RawNodeEmbeddings = Get-NodeEmbeddingsCache -DataRoot $DataRoot
    $NodeEmbeddings = @{}
    if ($null -eq $RawNodeEmbeddings) {
        Write-Warning 'Invoke-UnmappedConceptCuration: taxonomy embeddings are unavailable; nearest-idea results are incomplete.'
    }
    else {
        foreach ($NodeId in $RawNodeEmbeddings.Keys) {
            if ($TaxonomyFingerprints.ContainsKey($NodeId)) { $NodeEmbeddings[$NodeId] = $RawNodeEmbeddings[$NodeId] }
        }
        if ($NodeEmbeddings.Count -eq 0) { Write-Warning 'Invoke-UnmappedConceptCuration: no cached vector belongs to a camp or situation idea; the meaning search is unavailable.' }
    }
    $NodeEmbeddingsByDimension = @{}
    foreach ($NodeId in $NodeEmbeddings.Keys) {
        $Dimension = @($NodeEmbeddings[$NodeId]).Count
        if (-not $NodeEmbeddingsByDimension.ContainsKey($Dimension)) { $NodeEmbeddingsByDimension[$Dimension] = @{} }
        $NodeEmbeddingsByDimension[$Dimension][$NodeId] = $NodeEmbeddings[$NodeId]
    }
    $DimensionWarningSent = $false
    $GroupVectors = @{}
    try {
    for ($I = 0; $I -lt $Candidates.Count; $I++) {
        Write-Progress -Id 3908 -Activity 'Preview waiting ideas' -Status "Checking idea $($I + 1) of $($Candidates.Count)" -PercentComplete (($I / $Candidates.Count) * 100)
        $C = $Candidates[$I]
        $NodeVector = $Embeddings["node-$I"]
        $C.MeaningSearchAvailable = $false
        if ($NodeVector -and $NodeEmbeddings.Count -gt 0) {
            $ComparableNodes = if ($NodeEmbeddingsByDimension.ContainsKey($NodeVector.Count)) { $NodeEmbeddingsByDimension[$NodeVector.Count] } else { @{} }
            $MismatchCount = $NodeEmbeddings.Count - $ComparableNodes.Count
            if ($MismatchCount -gt 0 -and -not $DimensionWarningSent) {
                Write-Warning "Invoke-UnmappedConceptCuration: $MismatchCount cached taxonomy vector(s) have a different dimension from the claim embedding and are not compared."
                $DimensionWarningSent = $true
            }
            $C.MeaningSearchAvailable = $ComparableNodes.Count -gt 0
        }
        $C.WordSearchAvailable = @(Get-WordTokens -Text $C.MaskedNodeText).Count -gt 0
        if ($C.MeaningSearchAvailable) {
            $Match = Find-NearestNodeForConcept -ConceptVector ([double[]]$NodeVector) -NodeEmbeddings $ComparableNodes -Count ([int]$Settings.duplicate_search_count)
            $C.Nearest = @($Match.Nearest)
        }
        $WordMatches = @(Find-CurationWordMatches -Text $C.MaskedNodeText -Taxonomy $TaxonomyFingerprints -Count ([int]$Settings.duplicate_search_count))
        $SearchById = [ordered]@{}
        foreach ($Item in @($C.Nearest)) { $SearchById[$Item.NodeId] = [System.Collections.Generic.List[string]]::new(); $SearchById[$Item.NodeId].Add('meaning') }
        foreach ($Item in $WordMatches) {
            if (-not $SearchById.Contains($Item.NodeId)) { $SearchById[$Item.NodeId] = [System.Collections.Generic.List[string]]::new() }
            $SearchById[$Item.NodeId].Add('shared words')
        }
        $PossibleDuplicates = @($SearchById.Keys | ForEach-Object {
            $Info = if ($TaxonomyFingerprints.ContainsKey($_)) { $TaxonomyFingerprints[$_] } else { $null }
            $AlreadySource = $null -ne $Info -and (@($Info.SourceRefs) -contains $C.DocId -or @($Info.SourceRefs) -contains $C.Source.CanonicalId)
            # How near in meaning, for a shared-word match too; $null when there is no vector to compare.
            $Similarity = if ($C.MeaningSearchAvailable -and $ComparableNodes.ContainsKey($_)) { Get-CosineSimilarity -A ([double[]]$NodeVector) -B $ComparableNodes[$_] } else { $null }
            [pscustomobject]@{ NodeId = [string]$_; Label = if ($Info) { $Info.Label } else { '' }; Search = @($SearchById[$_]); DocumentAlreadySource = $AlreadySource; Similarity = $Similarity }
        })
        $C.PossibleDuplicates = @($PossibleDuplicates | Sort-Object @{ Expression = { -not (@($_.Search).Count -gt 1) } }, NodeId)
        $GroupVector = $Embeddings["group-$I"]
        if ($GroupVector) { $GroupVectors["$I"] = [double[]]$GroupVector }
    }
    }
    finally { Write-Progress -Id 3908 -Completed }
    $Clusters = Group-UnmappedConceptsByCluster -Embeddings $GroupVectors -Count $Candidates.Count
    $GroupLists = [ordered]@{}
    for ($I = 0; $I -lt $Candidates.Count; $I++) {
        $Key = [string]$Clusters[$I]
        if (-not $GroupLists.Contains($Key)) { $GroupLists[$Key] = [System.Collections.Generic.List[object]]::new() }
        $GroupLists[$Key].Add($Candidates[$I])
    }
    $Groups = @($GroupLists.Values | ForEach-Object {
        $Members = @($_ | Sort-Object DocId, ConceptIndex)
        $GroupKey = @($Members | ForEach-Object { '{0}#{1}:{2}' -f $_.DocId, $_.ConceptIndex, $_.Concept }) -join '|'
        $GroupId = 'ucg-' + (Get-CurationHash -Text $GroupKey).Substring(0, 16)
        foreach ($Member in $Members) { $Member.GroupId = $GroupId }
        $Dates = @($Members | ForEach-Object { $_.Source.IngestedAt } | Where-Object { $_ } | Sort-Object)
        [pscustomobject]@{ Members = $Members; GroupId = $GroupId; Oldest = if ($Dates.Count) { $Dates[0] } else { '9999-12-31' } }
    })

    $Rows = [System.Collections.Generic.List[UnmappedConceptCurationResult]]::new()
    $ReviewEntries = [System.Collections.Generic.List[object]]::new()
    foreach ($Group in $Groups) {
        $Support = Test-CurationFreeSupport -Members $Group.Members
        foreach ($Member in $Group.Members) {
            $Row = [UnmappedConceptCurationResult]::new()
            $Row.RunId = $RunId
            $Row.DocId = $Member.DocId
            $Row.ConceptIndex = $Member.ConceptIndex
            $Row.GroupId = $Member.GroupId
            $Row.Concept = $Member.Concept
            $Row.Decision = 'wait'
            $Checks = [System.Collections.Generic.List[PSObject]]::new()
            $Checks.Add((New-CurationCheck -Number 1 -Name 'not_already_present' -Status 'pending' -Reason 'These are possible duplicates from the free meaning and shared-word searches, not a novelty verdict.' -Evidence @($Member.PossibleDuplicates)))
            $Checks.Add((New-CurationCheck -Number 2 -Name 'source_support' -Status 'not_run' -Reason 'Not evaluated by this free Preview.'))
            $Checks.Add((New-CurationCheck -Number 3 -Name 'second_opinion' -Status 'not_run' -Reason 'No paid judgment is made in Preview.'))
            $Checks.Add((New-CurationCheck -Number 4 -Name 'supported' -Status $(if ($Support.Eligible) { 'pending' } else { 'fail' }) -Reason $Support.Reason -Evidence $Support))
            $Checks.Add((New-CurationCheck -Number 5 -Name 'addition_limit' -Status 'not_run' -Reason 'Automatic addition is off; a person decides every listed idea.'))
            if ([string]::IsNullOrWhiteSpace($Member.Concept)) { $Row.ReasonCode = 'missing_claim'; $Row.Reason = 'The waiting idea has no claim sentence.' }
            elseif ($Member.Source.Error) { $Row.ReasonCode = 'source_metadata_error'; $Row.Reason = $Member.Source.Error }
            elseif (-not $Member.Source.SourceTextPresent) { $Row.ReasonCode = 'source_text_missing'; $Row.Reason = 'The source snapshot.md is missing.' }
            elseif (-not $Support.Eligible) { $Row.ReasonCode = $Support.ReasonCode; $Row.Reason = $Support.Reason }
            elseif ($NodeEmbeddings.Count -eq 0) { $Row.ReasonCode = 'node_embeddings_unavailable'; $Row.Reason = 'Taxonomy embeddings are unavailable, so novelty cannot be evaluated safely.' }
            elseif (-not $Embeddings["node-$($Member.InputIndex)"]) { $Row.ReasonCode = 'embeddings_unavailable'; $Row.Reason = 'The local claim embedding is unavailable.' }
            elseif (-not $Member.MeaningSearchAvailable) { $Row.ReasonCode = 'meaning_search_unavailable'; $Row.Reason = 'No cached taxonomy vector has the claim embedding dimension, so no semantic comparison ran.' }
            else { $Row.ReasonCode = 'person_review_required'; $Row.Reason = 'The free checks passed; a person must decide this idea.' }
            $Row.Checks = $Checks.ToArray()
            $Rows.Add($Row)
        }
        $ReviewEntries.Add([pscustomobject]@{ Group = $Group; Support = $Support; IndependentFirst = @($Support.IndependentDocIds).Count -ge 2 })
    }

    $SelectedEntries = @($ReviewEntries | Sort-Object @{ Expression = { -not $_.IndependentFirst } }, @{ Expression = { $_.Group.Oldest } }, @{ Expression = { $_.Group.Members[0].DocId } }, @{ Expression = { $_.Group.Members[0].ConceptIndex } } | Select-Object -First $CandidateLimit)
    $SelectedIds = [System.Collections.Generic.HashSet[string]]::new([string[]]@($SelectedEntries.Group.GroupId), [System.StringComparer]::Ordinal)
    foreach ($Row in $Rows) { $Row.InShortlist = $SelectedIds.Contains($Row.GroupId) }
    $ReviewLines = [System.Collections.Generic.List[string]]::new()
    $ReviewLines.Add('Note: some listed ideas may be statistics or definitions, not real ideas.')
    $ReviewLines.Add('Organisation comparison uses source URL domains, excluding known publication and social hosts. When a document has no URL and no organisation field, the organisation check does not run. Explicit related documents count as one source; news is not inferred from a file storage type. The primary-source domain list is empty in this slice.')
    $ReviewLines.Add('')
    foreach ($Entry in $SelectedEntries) {
        $FirstClaim = [string]$Entry.Group.Members[0].Concept
        if ($FirstClaim.Length -gt 180) { $FirstClaim = $FirstClaim.Substring(0, 177) + '...' }
        $ReviewLines.Add("## $($Entry.Group.GroupId) — $FirstClaim")
        $ReviewLines.Add("Free support: $($Entry.Support.ReasonCode) — $($Entry.Support.Reason)")
        foreach ($Member in $Entry.Group.Members) {
            $Marks = [System.Collections.Generic.List[string]]::new()
            if ($Member.Source.IsCopy) { $Marks.Add("copy of $($Member.Source.CanonicalId)") }
            $SameAuthors = @($Entry.Group.Members | Where-Object {
                $Other = $_
                $Other.DocId -ne $Member.DocId -and @($Other.Source.Authors).Count -gt 0 -and
                @($Member.Source.Authors | Where-Object { $Author = $_; $Author -in $Other.Source.Authors }).Count -gt 0
            })
            if ($SameAuthors.Count -gt 0) { $Marks.Add("same authors as $(@($SameAuthors.DocId) -join ', ')") }
            if (-not $Member.Source.SourceTextPresent) { $Marks.Add('source text missing') }
            $Suffix = if ($Marks.Count -gt 0) { ' [' + ($Marks -join '; ') + ']' } else { '' }
            $ReviewLines.Add("- $($Member.DocId)#$($Member.ConceptIndex)$Suffix")
            if (@($Member.PossibleDuplicates).Count -gt 0) {
                foreach ($Duplicate in $Member.PossibleDuplicates) {
                    $SourceNote = if ($Duplicate.DocumentAlreadySource) { '; this document already lists that idea as a source' } else { '' }
                    $ReviewLines.Add("  Possible duplicate of $($Duplicate.NodeId) $($Duplicate.Label) [$($Duplicate.Search -join ' + ')$SourceNote]")
                }
            }
            elseif (-not $Member.MeaningSearchAvailable -and -not $Member.WordSearchAvailable) { $ReviewLines.Add('  duplicate search unavailable for this idea') }
            elseif (-not $Member.MeaningSearchAvailable) { $ReviewLines.Add('  no duplicate found by the shared-word search; meaning search unavailable') }
            elseif (-not $Member.WordSearchAvailable) { $ReviewLines.Add('  no duplicate found by the meaning search; shared-word search unavailable') }
            else { $ReviewLines.Add('  no duplicate found by the search') }
        }
        $ReviewLines.Add('')
    }
    $Run.PersonReviewList = $ReviewLines -join "`n"
    $Run.SelectedGroupCount = $SelectedEntries.Count
    $Run.Results = $Rows.ToArray()
    $Run.ElapsedSeconds = [Math]::Round($Stopwatch.Elapsed.TotalSeconds, 2)
    return $Run
}
