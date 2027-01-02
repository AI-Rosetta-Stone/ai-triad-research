# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# The one-page report of Invoke-AITWeeklyCuration (t/3905 part (c)). It reads; it changes no data and makes no AI call.

$script:WeeklyNearestShown = 5

function ConvertTo-WeeklyReportText {
    # Report text comes from imported pages: one line, no e-mail address, no live Markdown link or HTML.
    param([AllowNull()][object]$Text, [int]$Max = 240)
    $Line = (Hide-WeeklyEmail ([string]$Text)) -replace '\s+', ' '
    $Line = $Line.Trim()
    if ($Line.Length -gt $Max) { $Line = $Line.Substring(0, $Max - 3) + '...' }
    # A web address goes in a code span, where it can't become a link. Elsewhere the backslash is escaped first, so
    # that one already in the text can't undo the escape of a bracket after it.
    $Parts = [regex]::Split(($Line -replace '`', ''''), '(?i)((?:[a-z][a-z0-9+.-]*://|www\.)\S*)')
    -join @(for ($i = 0; $i -lt $Parts.Count; $i++) {
            if ($i % 2) { "``$($Parts[$i])``" }
            else { $Parts[$i] -replace '\\', '\\' -replace '<', '&lt;' -replace '\[', '\[' -replace '\]', '\]' }
        })
}

function Get-WeeklyFailureText {
    # An import error is a whole error block; the report keeps the line that says what happened.
    param([AllowNull()][string]$Reason)
    $Match = [regex]::Match([string]$Reason, '(?m)^\s*Error:\s*(.+)$')
    if ($Match.Success) { return ConvertTo-WeeklyReportText $Match.Groups[1].Value }
    ConvertTo-WeeklyReportText $Reason
}

function Get-WeeklyDocumentTitle {
    param([string]$SourcesRoot, [string]$DocId)
    $Path = Join-Path $SourcesRoot $DocId 'metadata.json'
    try {
        $Meta = Get-Content -Raw -LiteralPath $Path -ErrorAction Stop | ConvertFrom-Json
        if ($Meta.PSObject.Properties['title'] -and $Meta.title) { return ConvertTo-WeeklyReportText $Meta.title }
    }
    catch { Write-Warning "Invoke-AITWeeklyCuration: no title for '$DocId' in the report: $($_.Exception.Message)" }
    $DocId
}

function Get-WeeklyFidelityLine {
    # What the summary check did to each of the week's documents (t/3960): counts only, never the removed text. A document
    # that is not fully checked is held back on its own; the others are not affected.
    param([string]$DataRoot, [string]$SourcesRoot, [string[]]$DocIds)
    foreach ($DocId in $DocIds) {
        $Title = Get-WeeklyDocumentTitle $SourcesRoot $DocId
        try {
            $Summary = Get-Content -Raw -LiteralPath (Join-Path (Get-SummariesDir -DataRoot $DataRoot) "$DocId.json") -ErrorAction Stop | ConvertFrom-Json -Depth 30
            $Block = Get-SummaryProp $Summary 'fidelity'
            if ($null -eq $Block) {
                # Copied-sentence summaries quote the paper, so they are not checked and nothing holds them back.
                $Points = @(foreach ($Camp in @(Get-FidelityCampName -PovSummaries (Get-SummaryProp $Summary 'pov_summaries'))) { Get-SummaryProp (Get-SummaryProp $Summary.pov_summaries $Camp) 'key_points' | Where-Object { $null -ne $_ } })
                if ($Points.Count -and -not @($Points | Where-Object { $null -eq (Get-SummaryProp $_ 'sentence_ids') }).Count) {
                    "- $Title (``$DocId``): not checked, its key points are sentences copied from the document."
                }
                else { "- $Title (``$DocId``): **held back**, its summary has no record of the check." }
                continue
            }
            $Removed = @(Get-SummaryProp $Block 'removed' | Where-Object { $null -ne $_ })
            $Dropped = @($Removed | Where-Object { $_.action -eq 'point' })
            # A dropped point takes the sentences nobody flagged with it; they are counted apart (t/3960#8).
            $Flagged = 0; $Unflagged = 0
            foreach ($Record in $Removed) {
                $Gone = @($Record.sentences).Count
                $Flagged += $Gone
                if ($Record.action -eq 'point') { $Unflagged += [Math]::Max(0, @(Split-FidelitySentence ([string]$Record.key_point.point)).Count - $Gone) }
            }
            $Emptied = @($Dropped | ForEach-Object { [string]$_.camp } | Select-Object -Unique | Where-Object {
                    -not @(Get-SummaryProp (Get-SummaryProp $Summary.pov_summaries $_) 'key_points' | Where-Object { $null -ne $_ }).Count })
            $Held = if ($Block.status -ne 'checked') { " **Held back:** $($Block.not_checked) of $($Block.sentences) sentences could not be checked." } else { '' }
            $Empty = if ($Emptied.Count) { " No key point is left for: $($Emptied -join ', ')." } else { '' }
            "- $Title (``$DocId``): $($Block.sentences - $Block.not_checked) of $($Block.sentences) sentences checked, $Flagged flagged and removed; $($Removed.Count - $Dropped.Count) key point(s) shortened, $($Dropped.Count) dropped whole, taking $Unflagged unflagged sentence(s) with them.$Empty$Held"
        }
        catch {
            Write-Warning "Invoke-AITWeeklyCuration: the summary check of '$DocId' could not be read: $($_.Exception.Message)"
            "- $Title (``$DocId``): **held back**, the record of the check could not be read."
        }
    }
}

function Get-WeeklyPublished {
    # What of this week is on the data repository's main (t/3905#44): which summaries, under which pull request, how many
    # claims of the run's own copy were left out of them, and how many the evidence index names. $null when git can't say.
    param([string]$DataRoot, [string[]]$DocIds)
    if ((Invoke-WeeklyGit $DataRoot @('fetch', '-q', 'origin', 'main')).Code -ne 0) {
        Write-Warning 'Invoke-AITWeeklyCuration: the data repository could not be fetched; the report uses the main it already has.'
    }
    $Result = [pscustomobject]@{ Documents = 0; PullRequests = @(); LeftOut = 0; Checked = 0; Indexed = 0 }
    $Numbers = [System.Collections.Generic.SortedSet[int]]::new()
    foreach ($DocId in $DocIds) {
        $File = "summaries/$DocId.json"
        $Listed = Invoke-WeeklyGit $DataRoot @('ls-tree', '--name-only', 'origin/main', '--', "./$File")
        if ($Listed.Code -ne 0) { Write-Warning "Invoke-AITWeeklyCuration: git could not say whether '$File' is on main."; return $null }
        if (-not $Listed.Output.Count) { continue }
        try {
            $Main = (Invoke-WeeklyGit $DataRoot @('show', "origin/main:./$File")).Output -join "`n" | ConvertFrom-Json -Depth 30
            $Mine = Get-Content -Raw -LiteralPath (Join-Path (Get-SummariesDir -DataRoot $DataRoot) "$DocId.json") | ConvertFrom-Json -Depth 30
        }
        catch { Write-Warning "Invoke-AITWeeklyCuration: the published summary of '$DocId' could not be read: $($_.Exception.Message)"; return $null }
        $Result.Documents++
        $Claims = { param($Summary) @(Get-SummaryProp $Summary 'factual_claims' | Where-Object { $null -ne $_ }).Count }
        $Result.LeftOut += [Math]::Max(0, (& $Claims $Mine) - (& $Claims $Main))
        $Block = Get-SummaryProp $Main 'fidelity'
        if ($null -ne $Block -and (Get-SummaryProp $Block 'status') -eq 'checked') { $Result.Checked++ }
        $Added = (Invoke-WeeklyGit $DataRoot @('log', '-1', '--diff-filter=A', '--format=%s', 'origin/main', '--', "./$File")).Output -join ' '
        if ($Added -match '\(#(\d+)\)\s*$') { $null = $Numbers.Add([int]$Matches[1]) }
        if ((Invoke-WeeklyGit $DataRoot @('grep', '-q', '-F', '-e', "`"doc_id`": `"$DocId`"", 'origin/main', '--', '*source_evidence_index.json')).Code -eq 0) { $Result.Indexed++ }
    }
    $Result.PullRequests = @($Numbers)
    $Result
}

function Get-WeeklyPublishLine {
    # The report's first lines: published or not, read from the week's data, so the text is right for any week.
    param($Published, [int]$Summaries)
    $NoPr = 'This command opens no pull request.'
    if ($null -eq $Published) { return "**Whether this week is published could not be checked.** $NoPr" }
    if ($Published.Documents -eq 0) { return "**Nothing from this week is published.** $NoPr" }
    $Where = if ($Published.PullRequests.Count) { " (data pull request $(($Published.PullRequests | ForEach-Object { "#$_" }) -join ', '))" } else { '' }
    $After = if ($Published.Checked -eq $Published.Documents) { ', after the check against their papers' } else { '' }
    $Head = if ($Published.Documents -eq $Summaries) { "**Published.** $(if ($Summaries -eq 1) { 'The 1 summary is' } else { "The $Summaries summaries are" })" }
    else { "**Partly published.** $($Published.Documents) of $Summaries summaries are" }
    "$Head on main in the data repository$Where$After."
    if ($Published.LeftOut) { "$($Published.LeftOut) claim(s) in these summaries were left out by hand before publishing." }
}

function Get-WeeklyWaitingIdea {
    # The waiting ideas that this week's documents support, from the free preview over the whole copy, so a document
    # from an earlier week counts as support too.
    param([string]$DataRoot, [string]$SourcesRoot, [string[]]$DocIds)
    $Result = [pscustomobject]@{ Ideas = @(); NotIdeas = 0 }
    if ($DocIds.Count -eq 0) { return $Result }
    $Run = Invoke-UnmappedConceptCuration -DataRoot $DataRoot -SourcesRoot $SourcesRoot -CandidateLimit 1
    $Concepts = @{}
    $Concept = {
        param($Row)
        if (-not $Concepts.ContainsKey($Row.DocId)) {
            $Summary = Get-Content -Raw -LiteralPath (Join-Path (Get-SummariesDir -DataRoot $DataRoot) "$($Row.DocId).json") | ConvertFrom-Json
            $Concepts[$Row.DocId] = @($Summary.unmapped_concepts)
        }
        $Concepts[$Row.DocId][$Row.ConceptIndex]
    }
    $Field = { param($Item, $Name) if ($Item.PSObject.Properties[$Name]) { [string]$Item.$Name } else { '' } }
    $NotIdeas = 0
    $Ideas = foreach ($Group in @($Run.Results | Group-Object GroupId)) {
        $Mine = @($Group.Group | Where-Object DocId -in $DocIds)
        if ($Mine.Count -eq 0) { continue }
        # A key point whose node id did not exist is moved to the waiting list; it is not a suggested idea (t/3915).
        $Real = @($Mine | Where-Object { (& $Field (& $Concept $_) 'reason') -notlike 'Hallucinated node ID*' })
        $NotIdeas += $Mine.Count - $Real.Count
        if ($Real.Count -eq 0) { continue }
        $Camp = & $Field (& $Concept $Real[0]) 'suggested_pov'
        $Duplicates = @{}
        foreach ($Row in $Real) {
            foreach ($Item in @(@($Row.Checks | Where-Object Name -eq 'not_already_present')[0].Evidence)) {
                if ($null -eq $Item) { continue }
                $Best = $Duplicates[$Item.NodeId]
                if (-not $Best -or ($null -ne $Item.Similarity -and ($null -eq $Best.Similarity -or $Item.Similarity -gt $Best.Similarity))) { $Duplicates[$Item.NodeId] = $Item }
            }
        }
        [pscustomobject]@{
            # The short name the summary already saved; no AI call is made for one.
            Title = & $Field (& $Concept $Real[0]) 'suggested_label'
            Claim = $Real[0].Concept
            Camp = if (-not $Camp -or $Camp -eq 'none') { 'no camp' } else { $Camp }
            Documents = @($Group.Group.DocId | Sort-Object -Unique)
            ThisWeek = @($Real.DocId | Sort-Object -Unique)
            Nearest = @($Duplicates.Values | Sort-Object @{ Expression = { $null -eq $_.Similarity } }, @{ Expression = { -[double]$_.Similarity } }, NodeId)
        }
    }
    $Result.Ideas = @($Ideas | Sort-Object @{ Expression = { -$_.Documents.Count } }, Claim)
    $Result.NotIdeas = $NotIdeas
    $Result
}

function Get-WeeklyLinkedId {
    # The ideas a summary's key points name. Comparing targeted and untargeted ideas counts these links only (t/3906).
    param([string]$SummaryPath)
    $Summary = Get-Content -Raw -LiteralPath $SummaryPath | ConvertFrom-Json
    # Older summaries leave a camp, or the whole section, without key points.
    $Povs = if ($Summary.PSObject.Properties['pov_summaries']) { @($Summary.pov_summaries.PSObject.Properties.Value) } else { @() }
    $Points = @(foreach ($Pov in $Povs) { if ($Pov -and $Pov.PSObject.Properties['key_points']) { $Pov.key_points } })
    @($Points | Where-Object { $_ -and $_.PSObject.Properties['taxonomy_node_id'] -and $_.taxonomy_node_id } | ForEach-Object { [string]$_.taxonomy_node_id })
}

function Get-WeeklyGapLine {
    # The ideas the week's documents were picked for (t/3906), from runs/<week>.gaps.json: [{ id, url }], url empty when
    # the search found nothing, and a row per document. 'Linked' is a key point naming the idea; whether the claim is
    # about it is for a person. The comparison: camp ideas that no earlier summary named and nobody targeted.
    param([string]$Path, [object[]]$Documents, [string]$DataRoot)
    $Gaps = @(Get-Content -Raw -LiteralPath $Path | ConvertFrom-Json)
    $Summaries = Get-SummariesDir -DataRoot $DataRoot
    $Linked = [System.Collections.Generic.HashSet[string]]::new()
    $Targeted = [System.Collections.Generic.HashSet[string]]::new()
    $Lines = foreach ($Gap in $Gaps) {
        $null = $Targeted.Add([string]$Gap.id)
        $Id = ConvertTo-WeeklyReportText $Gap.id
        $Url = if ($Gap.PSObject.Properties['url']) { Hide-WeeklyEmail ([string]$Gap.url) } else { '' }
        if (-not $Url) { "- ${Id}: nothing found."; continue }
        $Shown = "``$($Url -replace '`|\s', '')``"
        $Document = @($Documents | Where-Object url -ceq $Url) | Select-Object -First 1
        $Summary = if ($Document -and $Document.docId) { Join-Path $Summaries "$($Document.docId).json" }
        if (-not $Summary -or -not (Test-Path -LiteralPath $Summary)) { "- ${Id}: $Shown was not summarized."; continue }
        if (@(Get-WeeklyLinkedId $Summary) -ccontains [string]$Gap.id) {
            $null = $Linked.Add([string]$Gap.id)
            "- ${Id}: $Shown has a key point linked to it."
        }
        else { "- ${Id}: $Shown was imported but not linked." }
    }

    $Mine = @($Documents | Where-Object docId | ForEach-Object docId)
    $Before = [System.Collections.Generic.HashSet[string]]::new()
    $Gained = [System.Collections.Generic.HashSet[string]]::new()
    foreach ($File in @(Get-ChildItem -LiteralPath $Summaries -Filter '*.json' -File)) {
        # Not one variable for both sets: assigning an empty set out of an if statement gives $null.
        $Ids = [string[]]@(Get-WeeklyLinkedId $File.FullName)
        if ($File.BaseName -in $Mine) { $Gained.UnionWith($Ids) } else { $Before.UnionWith($Ids) }
    }
    $Taxonomy = Get-TaxonomyDir -DataRoot $DataRoot
    $Other = @(foreach ($File in (Get-TopicFileByPrefix -CampsOnly -DataRoot $DataRoot).Values) {
            foreach ($Node in (Get-Content -Raw -LiteralPath (Join-Path $Taxonomy $File) | ConvertFrom-Json).nodes) {
                if (-not $Before.Contains($Node.id) -and -not $Targeted.Contains($Node.id)) { $Node.id }
            }
        })
    [pscustomobject]@{
        Lines = [string[]]@($Lines); Linked = $Linked.Count; Total = $Targeted.Count
        OtherLinked = @($Other | Where-Object { $Gained.Contains($_) }).Count; Other = $Other.Count
    }
}

function Get-WeeklyCheckLine {
    # Integrity and health of the run's data copy (no repair). A check that fails to run is said, never skipped silently.
    try {
        $Integrity = Test-TaxonomyIntegrity -PassThru 6>$null
        "- Integrity check: $($Integrity.Checks) checks, $($Integrity.Issues) issue(s)."
    }
    catch { Write-Warning "Invoke-AITWeeklyCuration: the integrity check did not run: $($_.Exception.Message)"; '- Integrity check: **did not run**.' }
    try {
        $Health = Get-TaxonomyHealth -PassThru 6>$null
        "- Health check: $(@($Health.OrphanNodes).Count) idea(s) that no document cites."
    }
    catch { Write-Warning "Invoke-AITWeeklyCuration: the health check did not run: $($_.Exception.Message)"; '- Health check: **did not run**.' }
}

function Write-WeeklyReport {
    # Builds <week>.report.md and, beside it, <week>.duplicates.md with every possible duplicate. Returns the report path.
    param(
        [Parameter(Mandatory)][string]$RunDir,
        [Parameter(Mandatory)][string]$Week,
        [Parameter(Mandatory)][string]$DataRoot,
        [Parameter(Mandatory)][string]$SourcesRoot
    )
    $Record = Get-Content -Raw -LiteralPath (Join-Path $RunDir "$Week.json") | ConvertFrom-Json
    $Checked = @((Get-Content -Raw -LiteralPath (Join-Path $RunDir "$Week.checked.json") | ConvertFrom-Json).sources)
    $Documents = @($Record.documents)
    $Money = { param($Value) '${0:N2}' -f [double]$Value }
    $Address = { param($Url) "``$(Hide-WeeklyEmail (([string]$Url) -replace '`|\s', ''))``" }
    $Lines = [System.Collections.Generic.List[string]]::new()
    $Section = {
        param([string]$Heading, [string[]]$Body)
        $Lines.Add(''); $Lines.Add("## $Heading ($($Body.Count))"); $Lines.Add('')
        if ($Body.Count -eq 0) { $Lines.Add('None.') } else { $Lines.AddRange($Body) }
    }

    $Lines.Add("# Weekly curation, week $Week")
    $Lines.Add('')
    $In = @($Documents | Where-Object state -eq 'summarized')
    $Published = Get-WeeklyPublished -DataRoot $DataRoot -DocIds @($In | ForEach-Object docId)
    $Lines.AddRange([string[]]@(Get-WeeklyPublishLine -Published $Published -Summaries $In.Count))
    $Lines.Add('')
    $Lines.Add("AI cost: $(& $Money $Record.spentUsd) of the $(& $Money $Record.budgetUsd) weekly limit.")

    & $Section 'Came in: imported and summarized' @($In | ForEach-Object {
            "- $(Get-WeeklyDocumentTitle $SourcesRoot $_.docId) (camp: $($_.pov); ``$($_.docId)``; $(& $Money $_.costUsd))" })
    & $Section 'Summary check against the paper' @(Get-WeeklyFidelityLine -DataRoot $DataRoot -SourcesRoot $SourcesRoot -DocIds @($In | ForEach-Object docId))
    $LeftOut = @($Documents | Where-Object { $_.state -ne 'summarized' -and [string]$_.reason -like 'left out:*' })
    & $Section 'Not finished for lack of budget' @($LeftOut | ForEach-Object {
            "- $(& $Address $_.url): $(if ($_.docId) { "imported as ``$($_.docId)``, no summary" } else { 'not started' })" })
    & $Section 'Incomplete or failed' @($Documents | Where-Object { $_.state -notin 'summarized', 'refused' -and [string]$_.reason -notlike 'left out:*' } | ForEach-Object {
            $What = if (@($_.missing).Count -gt 0) { "``$($_.docId)`` is missing: $(@($_.missing) -join ', '). " } else { '' }
            "- $(& $Address $_.url): $What$(Get-WeeklyFailureText $_.reason) (cost $(& $Money $_.costUsd))" })

    $Taken = @($Documents | ForEach-Object url)
    $Refused = @($Documents | Where-Object state -eq 'refused' | ForEach-Object { "- $(& $Address $_.url): $(ConvertTo-WeeklyReportText $_.reason)" })
    $Refused += @($Checked | Where-Object { $_.status -eq 'refused' -and (Hide-WeeklyEmail $_.url) -notin $Taken } | ForEach-Object { "- $(& $Address $_.url): $(ConvertTo-WeeklyReportText $_.reason)" })
    & $Section 'Refused' $Refused
    & $Section 'Not taken: needs a look or paywalled' @($Checked | Where-Object { $_.status -notin 'accepted', 'refused' -and (Hide-WeeklyEmail $_.url) -notin $Taken } | ForEach-Object {
            "- $(& $Address $_.url) ($(([string]$_.status) -replace '_', ' ')): $(ConvertTo-WeeklyReportText $_.reason)" })
    # The chosen list holds only what was taken, so there is no saved reason for leaving an accepted source out.
    & $Section 'Not chosen, though accepted' @($Checked | Where-Object { $_.status -eq 'accepted' -and (Hide-WeeklyEmail $_.url) -notin $Taken } | ForEach-Object {
            $Title = if ($_.PSObject.Properties['title'] -and $_.title) { ConvertTo-WeeklyReportText $_.title } else { 'No title saved' }
            "- $Title, $(& $Address $_.url): no reason for leaving it out was saved." })

    $Lines.Add(''); $Lines.Add('## Targeted gaps'); $Lines.Add('')
    $GapFile = Join-Path $RunDir "$Week.gaps.json"
    if (-not (Test-Path -LiteralPath $GapFile)) { $Lines.Add('No list of targeted gaps was given for this week.') }
    else {
        try {
            $Gaps = Get-WeeklyGapLine -Path $GapFile -Documents $Documents -DataRoot $DataRoot
            $Lines.Add("Linked: $($Gaps.Linked) of $($Gaps.Total) targeted.")
            $Lines.Add("Comparison: $($Gaps.OtherLinked) of $($Gaps.Other) uncited ideas that were not targeted gained a link.")
            $Lines.Add('Both count key-point links only; uncited means before this week''s documents. A link does not show the claim is about the idea, so linked is not shrunk.')
            $Lines.Add('')
            $Lines.AddRange($Gaps.Lines)
        }
        catch {
            Write-Warning "Invoke-AITWeeklyCuration: the targeted gaps could not be read: $($_.Exception.Message)"
            $Lines.Add('**The gap list could not be read this run.**')
        }
    }

    $Lines.Add(''); $Lines.Add('## Added to the taxonomy'); $Lines.Add('')
    $Lines.Add('Nothing. The weekly run adds and attaches no ideas during the trial.')

    $DocIds = @($Documents | Where-Object { $_.docId -and (Test-Path -LiteralPath (Join-Path (Get-SummariesDir -DataRoot $DataRoot) "$($_.docId).json")) } | ForEach-Object docId)
    $Full = [System.Collections.Generic.List[string]]::new()
    $Full.Add("# Possible duplicates, week $Week, nearest first"); $Full.Add('')
    $Lines.Add(''); $Lines.Add('## Waiting ideas, for a person'); $Lines.Add('')
    try {
        $Waiting = Get-WeeklyWaitingIdea -DataRoot $DataRoot -SourcesRoot $SourcesRoot -DocIds $DocIds
        $Lines.Add('Some listed ideas may be statistics or definitions, not real ideas. The list can change from run to run.')
        if (@($Waiting.Ideas).Count -eq 0) { $Lines.Add(''); $Lines.Add('None.') }
        $Number = 0
        foreach ($Idea in $Waiting.Ideas) {
            $Number++
            $Lines.Add('')
            # Uncut: a person can't judge half a sentence.
            $Claim = ConvertTo-WeeklyReportText $Idea.Claim -Max ([int]::MaxValue)
            if ($Idea.Title) {
                $Title = ConvertTo-WeeklyReportText $Idea.Title -Max 90
                $Lines.Add("**$Number. $Title**")
                $Lines.Add($Claim)
            }
            else { $Lines.Add("**$Number. $Claim**") }
            $Lines.Add("Suggested camp: $(ConvertTo-WeeklyReportText $Idea.Camp). Supported by $($Idea.Documents.Count) document(s), $($Idea.ThisWeek.Count) of them from this week.")
            foreach ($DocId in $Idea.Documents) { $Lines.Add("Source: $(Get-WeeklyDocumentTitle $SourcesRoot $DocId) (``$DocId``)") }
            $Full.Add("## $Number. $(if ($Idea.Title) { $Title } else { $Claim })")
            $Nearest = @($Idea.Nearest)
            if ($Nearest.Count -eq 0) { $Lines.Add('No duplicate found by the search.'); $Full.Add('- none found'); $Full.Add(''); continue }
            $Lines.Add('Nearest existing ideas:')
            for ($i = 0; $i -lt $Nearest.Count; $i++) {
                $Source = if ($Nearest[$i].DocumentAlreadySource) { ' (already lists this document as a source)' } else { '' }
                $Entry = "- $($Nearest[$i].NodeId) $(ConvertTo-WeeklyReportText $Nearest[$i].Label)$Source"
                if ($i -lt $script:WeeklyNearestShown) { $Lines.Add($Entry) }
                $Full.Add($Entry)
            }
            if ($Nearest.Count -gt $script:WeeklyNearestShown) { $Lines.Add("- $($Nearest.Count - $script:WeeklyNearestShown) more, in ``$Week.duplicates.md``") }
            $Full.Add('')
        }
        if ($Waiting.NotIdeas -gt 0) {
            $Lines.Add(''); $Lines.Add("Not listed: $($Waiting.NotIdeas) key point(s) that named an idea which does not exist. They are not suggested ideas.")
        }
    }
    catch {
        Write-Warning "Invoke-AITWeeklyCuration: the waiting ideas could not be listed: $($_.Exception.Message)"
        $Lines.Add('**This list could not be made this run.** Run again with -ReportOnly.')
    }

    $Lines.Add(''); $Lines.Add('## Checks'); $Lines.Add('')
    $Lines.Add('These figures are for the whole taxonomy, not for this week.')
    $Lines.AddRange([string[]]@(Get-WeeklyCheckLine))
    if ($null -eq $Published) { $Lines.Add('- Evidence index: could not be checked.') }
    elseif ($Published.Documents -eq 0) { $Lines.Add('- Evidence index: this week''s documents are not in it. It is rebuilt after they are merged.') }
    else { $Lines.Add("- Evidence index: it names $($Published.Indexed) of the $($Published.Documents) published documents.$(if ($Published.Indexed -lt $Published.Documents) { ' It has not been rebuilt for all of them since the merge.' })") }

    $Path = Join-Path $RunDir "$Week.report.md"
    Write-Utf8NoBom -Path (Join-Path $RunDir "$Week.duplicates.md") -Value (($Full -join "`n") + "`n")
    Write-Utf8NoBom -Path $Path -Value (($Lines -join "`n") + "`n")
    $Path
}
