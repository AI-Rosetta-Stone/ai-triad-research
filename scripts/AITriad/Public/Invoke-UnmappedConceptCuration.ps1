# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Invoke-UnmappedConceptCuration {
    <#
    .SYNOPSIS
        Previews the five acceptance checks for ideas waiting in document summaries.
    .DESCRIPTION
        Discovers unmapped_concepts without resolved_node_id and groups similar claims with
        local embeddings. Duplicate search takes 20 nearest taxonomy ideas by meaning plus
        20 by shared words, after fixed openings and camp names are removed. The results are
        possible duplicates for a person, never a novelty verdict. Free source, copy, author
        and organisation prechecks run without paid work.

        This slice is Preview-only. It never calls an AI API and never writes the data copy
        or corpus. Local embeddings run offline; an uncached model makes the meaning search
        unavailable with a WARN rather than downloading it.
        Its person-facing shortlist puts possible two-document groups first and marks copies,
        shared authors and which search found each possible duplicate. It shows no suggested
        camp, quote or similarity score. When a search has no result it says 'no duplicate
        found by the search', never 'new'. An add or attach decision appears only when a
        complete, matching result already exists in run history. Everything else waits with
        a stable reason. Weekly windows are Monday through Sunday in US Eastern.
    .PARAMETER DataRoot
        Optional data copy to read. Defaults to Get-DataRoot. An explicit copy reads sources
        from its own sources_dir, not ambient source-root overrides; use -SourcesRoot when
        the source copy is separate. Preview never writes the data copy or corpus.
    .PARAMETER SourcesRoot
        Optional explicit source copy. Used only for source metadata and snapshot reads.
    .PARAMETER DocId
        Wildcard pattern for summary file names. Default '*'.
    .PARAMETER CandidateLimit
        Maximum number of previously unevaluated groups to consider. The approved weekly
        allowance is 75, shared with earlier runs. Cached groups do not consume it.
    .OUTPUTS
        UnmappedConceptCurationRun, whose Results contain one row per unresolved concept.
    .EXAMPLE
        Invoke-UnmappedConceptCuration -CandidateLimit 75
        # Read-only preview; no paid calls and no writes.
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
        [ValidateRange(1, 75)][int]$CandidateLimit = 75
    )

    Set-StrictMode -Version Latest
    $ErrorActionPreference = 'Stop'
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
    if ($CandidateLimit -gt [int]$Settings.candidate_weekly_limit) {
        throw (New-ActionableError -AsErrorRecord -Goal 'Preview unmapped-concept curation' `
            -Problem "CandidateLimit $CandidateLimit exceeds the approved weekly limit of $($Settings.candidate_weekly_limit)." `
            -Location 'Invoke-UnmappedConceptCuration' -NextSteps @('Lower -CandidateLimit or ask the rule owner to change the approved setting.'))
    }
    $Window = Get-CurationWeekWindow
    $History = @(Read-CurationRunHistory -DataRoot $DataRoot)
    $Usage = Get-CurationWeeklyUsage -History $History -Window $Window -Settings $Settings
    $NowUtc = [datetimeoffset]::UtcNow
    $RunId = 'ucr-{0}-{1}' -f $NowUtc.ToString('yyyyMMddTHHmmssZ'), ([guid]::NewGuid().ToString('N').Substring(0, 8))
    $Run = [UnmappedConceptCurationRun]::new()
    $Run.RunId = $RunId
    $Run.Mode = 'Preview'
    $Run.DataRoot = $DataRoot
    $Run.WeekId = $Window.WeekId
    $Run.WeekStartUtc = $Window.StartUtc
    $Run.WeekEndUtc = $Window.EndUtc
    $Run.SettingsHash = $RuleSet.Hash
    $Run.CandidateRemaining = $Usage.CandidateRemaining
    $Run.AdditionRemaining = $Usage.AdditionRemaining
    $Run.WeeklyCostUsd = $Usage.CostUsd
    $Run.WeeklyCostRemainingUsd = $Usage.CostRemainingUsd
    $Run.MeasuredCostUsd = 0.0
    $Run.PaidCallCount = 0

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
                NearestFingerprint = ''
                ConceptFingerprint = ''
                GroupFingerprint = ''
                GroupId = ''
                Cached = $null
            })
        }
        if ($NullInFile -gt 0) { $NullSkipped += $NullInFile; Write-Warning "Invoke-UnmappedConceptCuration: skipped $NullInFile null unmapped_concepts entr$(if ($NullInFile -eq 1) { 'y' } else { 'ies' }) in $($File.Name)." }
    }
    $Run.DiscoveredCount = $Candidates.Count
    $Run.ResolvedSkippedCount = $ResolvedSkipped
    $Run.NullSkippedCount = $NullSkipped
    $Run.UnreadableFileCount = $Unreadable
    if ($Candidates.Count -eq 0) { return $Run }

    if ($SourcesRoot) { $SourcesDir = [System.IO.Path]::GetFullPath($SourcesRoot) }
    elseif ($ExplicitDataRoot) { $SourcesDir = Get-SourcesDir -DataRoot $DataRoot }
    else { $SourcesDir = Get-SourcesDir }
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
    $NodeEmbeddings = Get-NodeEmbeddingsCache -DataRoot $DataRoot
    if ($null -eq $NodeEmbeddings) {
        $NodeEmbeddings = @{}
        Write-Warning 'Invoke-UnmappedConceptCuration: taxonomy embeddings are unavailable; nearest-idea results are incomplete.'
    }
    $TaxonomyFingerprints = Get-CurationTaxonomyFingerprints -DataRoot $DataRoot -CampNames $CampNames
    $DimensionWarningSent = $false
    $GroupVectors = @{}
    for ($I = 0; $I -lt $Candidates.Count; $I++) {
        $C = $Candidates[$I]
        $ConceptKey = '{0}|{1}|{2}|{3}|{4}|{5}' -f $C.Concept, $C.Label, $C.Description, $C.SuggestedPov, $C.SuggestedCategory, $C.Source.ContentHash
        $C.ConceptFingerprint = Get-CurationHash -Text $ConceptKey
        $NodeVector = $Embeddings["node-$I"]
        $C.MeaningSearchAvailable = $false
        if ($NodeVector -and $NodeEmbeddings.Count -gt 0) {
            $Comparable = @($NodeEmbeddings.GetEnumerator() | Where-Object { $_.Value.Count -eq $NodeVector.Count })
            $MismatchCount = $NodeEmbeddings.Count - $Comparable.Count
            if ($MismatchCount -gt 0 -and -not $DimensionWarningSent) {
                Write-Warning "Invoke-UnmappedConceptCuration: $MismatchCount cached taxonomy vector(s) have a different dimension from the claim embedding and are not compared."
                $DimensionWarningSent = $true
            }
            $C.MeaningSearchAvailable = $Comparable.Count -gt 0
        }
        $C.WordSearchAvailable = @(Get-WordTokens -Text $C.MaskedNodeText).Count -gt 0
        if ($C.MeaningSearchAvailable) {
            $Match = Find-NearestNodeForConcept -ConceptVector ([double[]]$NodeVector) -NodeEmbeddings $NodeEmbeddings -Count ([int]$Settings.duplicate_search_count)
            $C.Nearest = @($Match.Nearest)
        }
        $WordMatches = @(Find-CurationWordMatches -Text $C.MaskedNodeText -Taxonomy $TaxonomyFingerprints -Count ([int]$Settings.duplicate_search_count))
        $SearchById = [ordered]@{}
        foreach ($Item in @($C.Nearest)) { $SearchById[$Item.NodeId] = [System.Collections.Generic.List[string]]::new(); $SearchById[$Item.NodeId].Add('meaning') }
        foreach ($Item in $WordMatches) {
            if (-not $SearchById.Contains($Item.NodeId)) { $SearchById[$Item.NodeId] = [System.Collections.Generic.List[string]]::new() }
            $SearchById[$Item.NodeId].Add('shared words')
        }
        $C.PossibleDuplicates = @($SearchById.Keys | ForEach-Object {
            $Label = if ($TaxonomyFingerprints.ContainsKey($_)) { $TaxonomyFingerprints[$_].Label } else { '' }
            [pscustomobject]@{ NodeId = [string]$_; Label = $Label; Search = @($SearchById[$_]) }
        })
        $NearestKey = @($C.PossibleDuplicates | Sort-Object NodeId | ForEach-Object {
            $NodeHash = if ($TaxonomyFingerprints.ContainsKey($_.NodeId)) { $TaxonomyFingerprints[$_.NodeId].Hash } else { 'missing' }
            '{0}:{1}' -f $_.NodeId, $NodeHash
        }) -join '|'
        $C.NearestFingerprint = Get-CurationHash -Text $NearestKey
        $GroupVector = $Embeddings["group-$I"]
        if ($GroupVector) { $GroupVectors["$I"] = [double[]]$GroupVector }
    }
    $Clusters = Group-UnmappedConceptsByCluster -Embeddings $GroupVectors -Count $Candidates.Count
    $GroupLists = [ordered]@{}
    for ($I = 0; $I -lt $Candidates.Count; $I++) {
        $Key = [string]$Clusters[$I]
        if (-not $GroupLists.Contains($Key)) { $GroupLists[$Key] = [System.Collections.Generic.List[object]]::new() }
        $GroupLists[$Key].Add($Candidates[$I])
    }
    $Groups = @($GroupLists.Values | ForEach-Object {
        $Members = @($_ | Sort-Object DocId, ConceptIndex)
        $GroupKey = @($Members | ForEach-Object { '{0}#{1}:{2}' -f $_.DocId, $_.ConceptIndex, $_.ConceptFingerprint }) -join '|'
        $Fingerprint = Get-CurationHash -Text $GroupKey
        foreach ($Member in $Members) { $Member.GroupFingerprint = $Fingerprint; $Member.GroupId = 'ucg-' + $Fingerprint.Substring(0, 16) }
        [pscustomobject]@{ Members = $Members; Fingerprint = $Fingerprint; GroupId = $Members[0].GroupId }
    })
    $Groups = @($Groups | Sort-Object @{ Expression = {
        $Dates = @($_.Members | ForEach-Object { $_.Source.IngestedAt } | Where-Object { $_ } | Sort-Object)
        if ($Dates.Count -gt 0) { $Dates[0] } else { '9999-12-31' }
    } }, @{ Expression = { $_.Members[0].DocId } }, @{ Expression = { $_.Members[0].ConceptIndex } })

    $EffectiveLimit = [Math]::Min($CandidateLimit, $Usage.CandidateRemaining)
    $NewGroups = [System.Collections.Generic.List[string]]::new()
    $Rows = [System.Collections.Generic.List[UnmappedConceptCurationResult]]::new()
    $CacheHits = 0
    $PreviewAdds = 0
    $CountedAddGroups = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::Ordinal)
    $SelectedGroups = 0
    $ReviewEntries = [System.Collections.Generic.List[object]]::new()
    foreach ($Group in $Groups) {
        foreach ($Member in $Group.Members) {
            $Member.Cached = Find-CurationCachedResult -History $History -ConceptFingerprint $Member.ConceptFingerprint -GroupFingerprint $Member.GroupFingerprint -NearestFingerprint $Member.NearestFingerprint -SettingsHash $RuleSet.Hash
        }
        $AllCached = @($Group.Members | Where-Object { $null -eq $_.Cached }).Count -eq 0
        $Selected = $AllCached -or $NewGroups.Count -lt $EffectiveLimit
        if ($Selected) {
            $SelectedGroups++
            if (-not $AllCached) { $NewGroups.Add($Group.GroupId) }
        }
        $Support = if ($Selected) { Test-CurationFreeSupport -Members $Group.Members } else { $null }
        foreach ($Member in $Group.Members) {
            $Row = [UnmappedConceptCurationResult]::new()
            $Row.RunId = $RunId
            $Row.DocId = $Member.DocId
            $Row.ConceptIndex = $Member.ConceptIndex
            $Row.GroupId = $Member.GroupId
            $Row.Concept = $Member.Concept
            $Row.Decision = 'wait'
            $Row.ConceptFingerprint = $Member.ConceptFingerprint
            $Row.GroupFingerprint = $Member.GroupFingerprint
            $Row.NearestFingerprint = $Member.NearestFingerprint
            $Row.NodeId = ''
            $Row.Revision = ''
            $Checks = [System.Collections.Generic.List[PSObject]]::new()
            $Checks.Add((New-CurationCheck -Number 1 -Name 'not_already_present' -Status 'pending' -Reason 'These are possible duplicates from the free meaning and shared-word searches, not a novelty verdict.' -Evidence @($Member.PossibleDuplicates)))
            $Checks.Add((New-CurationCheck -Number 2 -Name 'source_support' -Status 'not_run' -Reason 'Not evaluated by this free Preview.'))
            $Checks.Add((New-CurationCheck -Number 3 -Name 'second_opinion' -Status 'not_run' -Reason 'No paid judgment is made in Preview.'))
            $Check4Status = if ($Selected -and $Support.Eligible) { 'pending' } elseif ($Selected) { 'fail' } else { 'not_run' }
            $Check4Reason = if ($Selected) { $Support.Reason } else { 'The weekly candidate allowance excluded this group.' }
            $Checks.Add((New-CurationCheck -Number 4 -Name 'supported' -Status $Check4Status -Reason $Check4Reason -Evidence $Support))
            $AdditionAllowed = ($Usage.AdditionRemaining - $PreviewAdds) -gt 0
            $Checks.Add((New-CurationCheck -Number 5 -Name 'weekly_limit' -Status $(if ($AdditionAllowed) { 'pass' } else { 'fail' }) -Reason $(if ($AdditionAllowed) { "$($Usage.AdditionRemaining - $PreviewAdds) addition slots remain." } else { 'The weekly addition allowance is exhausted.' })))

            if (-not $Selected) { $Row.ReasonCode = 'weekly_candidate_limit'; $Row.Reason = 'The group is outside the remaining weekly candidate allowance.' }
            elseif ([string]::IsNullOrWhiteSpace($Member.Concept)) { $Row.ReasonCode = 'missing_claim'; $Row.Reason = 'The waiting idea has no claim sentence.' }
            elseif ($Member.Source.Error) { $Row.ReasonCode = 'source_metadata_error'; $Row.Reason = $Member.Source.Error }
            elseif (-not $Member.Source.SourceTextPresent) { $Row.ReasonCode = 'source_text_missing'; $Row.Reason = 'The source snapshot.md is missing.' }
            elseif (-not $Support.Eligible) { $Row.ReasonCode = $Support.ReasonCode; $Row.Reason = $Support.Reason }
            elseif ($NodeEmbeddings.Count -eq 0) { $Row.ReasonCode = 'node_embeddings_unavailable'; $Row.Reason = 'Taxonomy embeddings are unavailable, so novelty cannot be evaluated safely.' }
            elseif (-not $Embeddings["node-$($Member.InputIndex)"]) {
                $Row.ReasonCode = 'embeddings_unavailable'; $Row.Reason = 'The local claim embedding is unavailable.'
            }
            elseif (-not $Member.MeaningSearchAvailable) {
                $Row.ReasonCode = 'meaning_search_unavailable'; $Row.Reason = 'No cached taxonomy vector has the claim embedding dimension, so no semantic comparison ran.'
            }
            elseif ($null -ne $Member.Cached) {
                $Cached = $Member.Cached
                $Row.CacheHit = $true
                $CacheHits++
                $Row.Decision = [string](Get-CurationValue -InputObject $Cached -Name 'decision' -Default 'wait')
                $Row.ReasonCode = [string](Get-CurationValue -InputObject $Cached -Name 'reason_code' -Default 'cached_result')
                $Row.Reason = [string](Get-CurationValue -InputObject $Cached -Name 'reason' -Default 'A matching final result was reused.')
                $Row.NodeId = [string](Get-CurationValue -InputObject $Cached -Name 'node_id' -Default '')
                $Row.Models = @((Get-CurationValue -InputObject $Cached -Name 'models' -Default @()) | ForEach-Object { [string]$_ })
                $Row.CostUsd = Get-CurationNonNegativeNumber -Value (Get-CurationValue -InputObject $Cached -Name 'cost_usd' -Default 0.0) -Field 'cost_usd' -RecordId ([string](Get-CurationValue -InputObject $Cached -Name 'source_run_id' -Default '(unknown run)'))
                $CachedChecks = @(Get-CurationValue -InputObject $Cached -Name 'checks' -Default @())
                if ($CachedChecks.Count -gt 0) { $Checks = [System.Collections.Generic.List[PSObject]]::new([PSObject[]]$CachedChecks) }
                if ($Row.Decision -eq 'add' -and -not $AdditionAllowed) {
                    $Row.Decision = 'wait'; $Row.ReasonCode = 'weekly_addition_limit'; $Row.Reason = 'The weekly addition allowance is exhausted.'
                }
                elseif ($Row.Decision -eq 'add' -and $CountedAddGroups.Add($Row.GroupId)) { $PreviewAdds++ }
            }
            else { $Row.ReasonCode = 'evaluation_required'; $Row.Reason = 'The free checks passed; a final decision needs a separately approved evaluation.' }
            $Row.Checks = $Checks.ToArray()
            $Rows.Add($Row)
        }
        if ($Selected) {
            $ReviewEntries.Add([pscustomobject]@{ Group = $Group; Support = $Support; IndependentFirst = @($Support.IndependentDocIds).Count -ge 2 })
        }
    }
    $ReviewLines = [System.Collections.Generic.List[string]]::new()
    foreach ($Entry in @($ReviewEntries | Sort-Object @{ Expression = { -not $_.IndependentFirst } }, @{ Expression = { $_.Group.Members[0].DocId } }, @{ Expression = { $_.Group.Members[0].ConceptIndex } })) {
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
                    $ReviewLines.Add("  Possible duplicate of $($Duplicate.NodeId) $($Duplicate.Label) [$($Duplicate.Search -join ' + ')]")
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
    $Run.SelectedGroupCount = $SelectedGroups
    $Run.NewGroupCount = $NewGroups.Count
    $Run.NewGroupIds = $NewGroups.ToArray()
    $Run.CacheHitCount = $CacheHits
    $Run.Results = $Rows.ToArray()
    return $Run
}
