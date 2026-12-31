# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/3437 (design t/3395 (c)): for a new topic the model names the sentences that support a point and code writes the
# words. Input units come from Get-SentenceUnit. Deterministic; no model call.

$script:CopiedQuoteMaxSpans = 4    # the limit saved quotes already have
$script:ChosenSentenceMax = 3

function Add-SentenceMarker {
    # The document with [S41] before each sentence that may be chosen. The sentences' offsets are into $Text.
    param([Parameter(Mandatory)][AllowEmptyString()][string]$Text, [Parameter(Mandatory)][AllowEmptyCollection()][object[]]$Units)
    Set-StrictMode -Version Latest
    $Out = [System.Text.StringBuilder]::new($Text)
    foreach ($U in @($Units | Where-Object Selectable | Sort-Object { $_.Pieces[0].Start } -Descending)) {
        $null = $Out.Insert($U.Pieces[0].Start, "[$($U.Id)] ")
    }
    $Out.ToString()
}

function ConvertTo-SentenceId {
    # The ids a reply field names, in any of the forms a model writes them: "S41", "[S41]", 41.
    param($Value)
    Set-StrictMode -Version Latest
    foreach ($One in @($Value)) {
        if ("$One" -match '^\s*\[?\s*[Ss]?\s*(\d+)\s*\]?\s*$') { "S$($Matches[1])" }
    }
}

function Get-CopiedQuote {
    # The exact source text of the given units: one span for each unbroken run.
    param([Parameter(Mandatory)][string]$Text, [Parameter(Mandatory)][object[]]$Units)
    Set-StrictMode -Version Latest
    $Spans = [System.Collections.Generic.List[object]]::new()
    foreach ($P in @($Units.Pieces | Sort-Object Start)) {
        $Last = if ($Spans.Count) { $Spans[$Spans.Count - 1] } else { $null }
        if ($Last -and $P.Start -ge $Last.End -and [string]::IsNullOrWhiteSpace($Text.Substring($Last.End, $P.Start - $Last.End))) { $Last.End = $P.Start + $P.Length }
        else { $Spans.Add([pscustomobject]@{ Start = $P.Start; End = $P.Start + $P.Length }) }
    }
    foreach ($S in $Spans) { $Text.Substring($S.Start, $S.End - $S.Start) }
}

function ConvertTo-PlainSentence {
    # A sentence as shown in a point: Markdown marks and list bullets removed. The saved quote keeps them.
    param([Parameter(Mandatory)][string]$Text)
    $T = $Text -replace '^\s*(>\s*)+', '' -replace '^([-*+\u2022\u25AA\u25CF\u25E6\uF0B7\uF0A7]|\d{1,2}[.)])\s+', ''
    $T = $T -replace '!?\[([^\]]*)\]\([^)]*\)', '$1' -replace '\*\*|__|`', '' -replace '(?<![\p{L}\p{Nd}])[*_](?=\S)|(?<=\S)[*_](?![\p{L}\p{Nd}])', ''
    ($T -replace '\s+', ' ').Trim()
}

function Get-TextNotInSource {
    # The numbers and capitalised names a model sentence states that the copied sentences do not. The first word is
    # capitalised because it opens the sentence, so it is not read as a name.
    param([AllowEmptyString()][AllowNull()][string]$Said, [Parameter(Mandatory)][AllowEmptyString()][string]$Source)
    Set-StrictMode -Version Latest
    if (-not $Said) { return }
    $Numbers = @([regex]::Matches($Source, '\d+(?:[.,]\d+)*') | ForEach-Object { $_.Value -replace ',', '' })
    $Words = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
    foreach ($M in [regex]::Matches($Source, '\p{L}+')) { $null = $Words.Add($M.Value) }
    foreach ($M in [regex]::Matches($Said, '\d+(?:[.,]\d+)*')) { if (($M.Value -replace ',', '') -notin $Numbers) { $M.Value } }
    $First = $true
    foreach ($M in [regex]::Matches($Said, '\p{L}+')) {
        if (-not $First -and $M.Value -cmatch '^\p{Lu}' -and -not $Words.Contains($M.Value)) { $M.Value }
        $First = $false
    }
}

function Get-LowerWord {
    # The words the document writes without a capital. A capitalised word outside this set is read as a name.
    param([Parameter(Mandatory)][AllowEmptyString()][string]$Text)
    $Set = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::Ordinal)
    foreach ($M in [regex]::Matches($Text, '(?<!\p{L})\p{Ll}\p{L}*')) { $null = $Set.Add($M.Value.ToLowerInvariant()) }
    , $Set
}

function Get-NamedWord {
    param([AllowEmptyString()][string]$Text, [Parameter(Mandatory)][AllowEmptyCollection()][System.Collections.Generic.HashSet[string]]$Lower)
    foreach ($M in [regex]::Matches($Text, '(?<!\p{L})\p{Lu}\p{L}+')) { if (-not $Lower.Contains($M.Value.ToLowerInvariant())) { $M.Value } }
}

function Get-ClaimLabel {
    # A claim's label, or one made from its section and first words when the model's names a number or a name the
    # copied sentences do not (t/3395#48).
    param([Parameter(Mandatory)][AllowEmptyString()][string]$Label, [Parameter(Mandatory)][string]$Sentences,
          [AllowEmptyString()][string]$Section, [Parameter(Mandatory)][AllowEmptyCollection()][System.Collections.Generic.HashSet[string]]$Lower)
    Set-StrictMode -Version Latest
    $Source = "$Sentences $Section"
    $Numbers = @([regex]::Matches($Source, '\d+(?:[.,]\d+)*') | ForEach-Object { $_.Value -replace ',', '' })
    $Wrong = @([regex]::Matches($Label, '\d+(?:[.,]\d+)*') | Where-Object { ($_.Value -replace ',', '') -notin $Numbers }) +
             @(Get-NamedWord -Text $Label -Lower $Lower | Where-Object { $Source -notmatch "(?<!\p{L})$([regex]::Escape($_))" })
    if ($Label.Trim() -and -not $Wrong) { return $Label }
    $First = @($Sentences -split '\s+' | Select-Object -First 8) -join ' '
    if ($Section) { "$(($Section -split ' > ')[-1]): $First" } else { $First }
}

function Resolve-ChosenSentence {
    # The units an item names, with the linked ones: { Units; Spans; Added; Warned; Dropped }. Dropped says why the
    # item cannot be saved; nothing is ever trimmed, so the other side is not what gets cut.
    param([Parameter(Mandatory)]$Item, [Parameter(Mandatory)][hashtable]$ById, [Parameter(Mandatory)][object[]]$Units, [Parameter(Mandatory)][string]$Text,
          [System.Collections.Generic.HashSet[string]]$Lower = (Get-LowerWord -Text $Text))
    Set-StrictMode -Version Latest
    $Drop = { param($Why) [pscustomobject]@{ Units = @(); Spans = @(); Added = @(); Warned = @(); Dropped = $Why } }
    $Named = @(ConvertTo-SentenceId $(if ($Item.PSObject.Properties['sentences']) { $Item.sentences }) | Select-Object -Unique)
    if (-not $Named) { return & $Drop 'no sentence named' }
    if ($Named.Count -gt $script:ChosenSentenceMax) { return & $Drop "more than $($script:ChosenSentenceMax) sentences named" }
    if (@($Named | Where-Object { -not $ById.ContainsKey($_) -or -not $ById[$_].Selectable })) { return & $Drop 'a sentence number that cannot be chosen' }
    $Other = @(ConvertTo-SentenceId $(if ($Item.PSObject.Properties['other_side']) { $Item.other_side }) | Where-Object { $ById.ContainsKey($_) })
    $Linked = Add-LinkedSentence -Units $Units -Id @($Named + $Other)
    $Chosen = @($Linked.Ids | ForEach-Object { $ById[$_] })
    # No name in sight ("The agency", "The charge"): the sentence before usually says which (t/3395#48).
    $NameWords = 0
    if (-not @(Get-NamedWord -Text "$(@($Chosen.Text) -join ' ') $($Chosen[0].Section)" -Lower $Lower)) {
        $At = [array]::IndexOf([object[]]@($Units.Id), $Chosen[0].Id)
        if ($At -gt 0 -and $Units[$At - 1].Section -eq $Chosen[0].Section -and $Units[$At - 1].Selectable) {
            $Had = @($Linked.Ids)
            $Wider = Add-LinkedSentence -Units $Units -Id @($Had + $Units[$At - 1].Id)
            foreach ($Id in $Wider.Ids) { if ($Id -notin $Had) { $NameWords += [regex]::Matches($ById[$Id].Text, '\S+').Count } }
            $Linked = [pscustomobject]@{ Ids = $Wider.Ids; Added = @($Linked.Added); Warned = $Wider.Warned }
            $Chosen = @($Linked.Ids | ForEach-Object { $ById[$_] })
        }
    }
    $Spans = @(Get-CopiedQuote -Text $Text -Units $Chosen)
    if ($Spans.Count -gt $script:CopiedQuoteMaxSpans) { return & $Drop "needs more than $($script:CopiedQuoteMaxSpans) quotes" }
    if (@($Spans | Where-Object { ($_ -replace '[^\p{L}\p{Nd}]', '').Length -lt $script:SentenceUnitMinLetters })) { return & $Drop 'a quote would be too short' }
    [pscustomobject]@{ Units = $Chosen; Spans = $Spans; Added = $Linked.Added; Warned = $Linked.Warned; NameWords = $NameWords; Dropped = $null }
}

function Set-SummaryField {
    param([Parameter(Mandatory)]$Object, [Parameter(Mandatory)][string]$Name, $Value)
    $Object | Add-Member -NotePropertyName $Name -NotePropertyValue $Value -Force
}

function Set-CopiedField {
    # The fields both points and claims get; the model's choice fields are removed.
    param([Parameter(Mandatory)]$Item, [Parameter(Mandatory)]$Chosen)
    Set-StrictMode -Version Latest
    Set-SummaryField $Item 'verbatim' $(if ($Chosen.Spans.Count -eq 1) { $Chosen.Spans[0] } else { $Chosen.Spans })
    Set-SummaryField $Item 'sentence_ids' @($Chosen.Units.Id)
    foreach ($Name in 'sentences', 'other_side', 'reading') { $Item.PSObject.Properties.Remove($Name) }
}

function ConvertTo-CopiedKeyPoint {
    # Rewrites one reply key point in place. Returns { Unsourced }. The model is still asked for a camp reading, so that it
    # chooses sentences as it was tested; the reading is discarded (t/3395#53).
    param([Parameter(Mandatory)]$Item, [Parameter(Mandatory)]$Chosen, [Parameter(Mandatory)][string]$CampLabel, [AllowEmptyString()][string]$Title = '')
    Set-StrictMode -Version Latest
    $Sentences = @($Chosen.Units | ForEach-Object { ConvertTo-PlainSentence $_.Text }) -join ' '
    $Section = [string]$Chosen.Units[0].Section
    $Source = "$Sentences $Section $Title"
    $Unsourced = @(foreach ($Name in 'canonical_proposition', 'attribution_text') {
            if ($Item.PSObject.Properties[$Name]) {
                # The attribution's own frame ("A Belief within <camp> discourse ... Encompasses:") is not a claim about the document.
                $New = @(Get-TextNotInSource -Said ([string]$Item.$Name) -Source "$Source $CampLabel Belief Desire Intention Encompasses Excludes")
                if ($New) { "$Name ($($New -join ', '))" }
            }
        })
    $Point = $Sentences
    $Where = @($(if ($Title -and $Section -cne $Title -and -not "$Section".StartsWith("$Title > ")) { "Document: $Title" }), $(if ($Section) { "Section: $Section" })) | Where-Object { $_ }
    if ($Where) { $Point += " ($($Where -join '; '))" }
    if ($Section) { Set-SummaryField $Item 'excerpt_context' $Section }
    else { $Item.PSObject.Properties.Remove('excerpt_context') }
    $Item.PSObject.Properties.Remove('camp_reading')
    Set-SummaryField $Item 'point' $Point
    Set-CopiedField -Item $Item -Chosen $Chosen
    [pscustomobject]@{ Unsourced = $Unsourced }
}

function New-CopiedStat {
    [pscustomobject]@{
        Points = 0; Claims = 0; Added = 0; Warned = 0
        Dropped = [System.Collections.Generic.List[string]]::new()           # one reason per point or claim dropped
        Unsourced = [System.Collections.Generic.List[string]]::new()
        NoOtherSideField = 0
        NameWords = 0; LabelsReplaced = 0
    }
}

function Convert-CopiedList {
    # The items of one list (a camp's key points, or the claims) that can be saved, rewritten.
    param($Items, [Parameter(Mandatory)][hashtable]$ById, [Parameter(Mandatory)][object[]]$Units,
          [Parameter(Mandatory)][string]$Text, [Parameter(Mandatory)]$Stat, [string]$CampLabel, [string]$Title,
          [Parameter(Mandatory)][AllowEmptyCollection()][System.Collections.Generic.HashSet[string]]$Lower)
    Set-StrictMode -Version Latest
    foreach ($Item in @($Items | Where-Object { $null -ne $_ })) {
        $Chosen = Resolve-ChosenSentence -Item $Item -ById $ById -Units $Units -Text $Text -Lower $Lower
        if ($Chosen.Dropped) { $Stat.Dropped.Add($Chosen.Dropped); continue }
        $Stat.Added += @($Chosen.Added).Count
        $Stat.NameWords += $Chosen.NameWords
        if ($Chosen.Warned) { $Stat.Warned++ }
        if ($CampLabel) {
            if (-not $Item.PSObject.Properties['other_side']) { $Stat.NoOtherSideField++ }
            $Made = ConvertTo-CopiedKeyPoint -Item $Item -Chosen $Chosen -CampLabel $CampLabel -Title $Title
            foreach ($U in $Made.Unsourced) { $Stat.Unsourced.Add($U) }
            $Stat.Points++
        }
        else {
            $Sentences = @($Chosen.Units | ForEach-Object { ConvertTo-PlainSentence $_.Text }) -join ' '
            Set-SummaryField $Item 'claim' $Sentences
            $Said = if ($Item.PSObject.Properties['claim_label']) { [string]$Item.claim_label } else { '' }
            $Label = Get-ClaimLabel -Label $Said -Sentences $Sentences -Section ([string]$Chosen.Units[0].Section) -Lower $Lower
            if ($Label -cne $Said) { $Stat.LabelsReplaced++; Set-SummaryField $Item 'claim_label_source' 'code' }   # for the reviewer to reword
            Set-SummaryField $Item 'claim_label' $Label
            Set-CopiedField -Item $Item -Chosen $Chosen
            $Stat.Claims++
        }
        $Item
    }
}

function Convert-SentenceReply {
    # Rewrites a reply that names sentences into the saved form. CampLabels maps each camp key to the name a reason
    # is written with. Returns the counts; the reply object is changed in place.
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Reply, [Parameter(Mandatory)][object[]]$Units, [Parameter(Mandatory)][string]$Text,
          [Parameter(Mandatory)][System.Collections.IDictionary]$CampLabels, $Stat = (New-CopiedStat), [string]$Title = '')
    Set-StrictMode -Version Latest
    $ById = @{}; foreach ($U in $Units) { $ById[$U.Id] = $U }
    $Common = @{ ById = $ById; Units = $Units; Text = $Text; Stat = $Stat; Title = $Title; Lower = Get-LowerWord -Text $Text }
    if ($Reply.PSObject.Properties['pov_summaries'] -and $Reply.pov_summaries) {
        foreach ($Camp in $Reply.pov_summaries.PSObject.Properties) {
            if (-not $Camp.Value -or -not $Camp.Value.PSObject.Properties['key_points']) { continue }
            $Label = if ($CampLabels.Contains($Camp.Name)) { [string]$CampLabels[$Camp.Name] } else { $Camp.Name }
            $Camp.Value.key_points = @(Convert-CopiedList -Items $Camp.Value.key_points -CampLabel $Label @Common)
        }
    }
    if ($Reply.PSObject.Properties['factual_claims']) { $Reply.factual_claims = @(Convert-CopiedList -Items $Reply.factual_claims @Common) }
    $Stat
}

function Limit-CopiedText {
    # A summary repeats at most a fifth of the document's words, and at most 1,500 (t/3395#41). Each sentence counts
    # once. Over the limit, one point per section is kept first, then the most confident; claims come after points,
    # and last the quotes folded into a kept item's evidence_spans, where only the quote is dropped.
    # Returns { Limit; Words; Dropped; QuotesDropped }; the summary object is changed in place.
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Summary, [Parameter(Mandatory)][AllowEmptyCollection()][object[]]$Units, [Parameter(Mandatory)][string]$Text,
          [double]$Share = 0.2, [int]$Cap = 1500)
    Set-StrictMode -Version Latest
    $Limit = [Math]::Min($Cap, [int][Math]::Floor($Share * [regex]::Matches($Text, '\S+').Count))
    $ById = @{}; foreach ($U in $Units) { $ById[$U.Id] = $U }
    $Camps = @(if ($Summary.PSObject.Properties['pov_summaries'] -and $Summary.pov_summaries) {
            $Summary.pov_summaries.PSObject.Properties | ForEach-Object { $_.Value } | Where-Object { $_ -and $_.PSObject.Properties['key_points'] }
        })
    $Claims = @(if ($Summary.PSObject.Properties['factual_claims']) { $Summary.factual_claims })
    $Confidence = { if ($_.PSObject.Properties['extraction_confidence'] -and $null -ne $_.extraction_confidence) { [double]$_.extraction_confidence } else { 0.0 } }
    $Points = @($Camps | ForEach-Object { $_.key_points } | Where-Object { $_ } | Sort-Object $Confidence -Descending -Stable)
    $Sections = [System.Collections.Generic.HashSet[string]]::new()
    $First = [System.Collections.Generic.List[object]]::new(); $Rest = [System.Collections.Generic.List[object]]::new()
    foreach ($P in $Points) {
        if ($Sections.Add([string]$ById[$P.sentence_ids[0]].Section)) { $First.Add($P) } else { $Rest.Add($P) }
    }
    $Used = [System.Collections.Generic.HashSet[string]]::new()
    $Out = [System.Collections.Generic.HashSet[object]]::new([System.Collections.Generic.ReferenceEqualityComparer]::Instance)
    $Words = 0
    foreach ($Item in @($First) + @($Rest) + @($Claims | Where-Object { $_ })) {
        $New = @($Item.sentence_ids | Where-Object { -not $Used.Contains($_) })
        $Cost = 0; foreach ($Id in $New) { $Cost += [regex]::Matches($ById[$Id].Text, '\S+').Count }
        if ($Words + $Cost -gt $Limit) { $null = $Out.Add($Item); continue }
        $Words += $Cost; foreach ($Id in $New) { $null = $Used.Add($Id) }
    }
    $QuotesDropped = 0
    foreach ($Item in @($First) + @($Rest) + @($Claims | Where-Object { $_ })) {
        if ($Out.Contains($Item) -or -not $Item.PSObject.Properties['evidence_spans']) { continue }
        $Kept = @(foreach ($Span in @($Item.evidence_spans | Where-Object { $_ })) {
                $New = @(if ($Span.PSObject.Properties['sentence_ids']) { $Span.sentence_ids | Where-Object { -not $Used.Contains($_) } })
                $Cost = 0; foreach ($Id in $New) { $Cost += [regex]::Matches($ById[$Id].Text, '\S+').Count }
                if ($Words + $Cost -gt $Limit) { $QuotesDropped++; continue }
                $Words += $Cost; foreach ($Id in $New) { $null = $Used.Add($Id) }
                $Span
            })
        $Item.evidence_spans = $Kept
    }
    if ($Out.Count) {
        foreach ($Camp in $Camps) { $Camp.key_points = @($Camp.key_points | Where-Object { $_ -and -not $Out.Contains($_) }) }
        if ($Summary.PSObject.Properties['factual_claims']) { $Summary.factual_claims = @($Claims | Where-Object { $_ -and -not $Out.Contains($_) }) }
    }
    [pscustomobject]@{ Limit = $Limit; Words = $Words; Dropped = $Out.Count; QuotesDropped = $QuotesDropped }
}

function Get-CoverageSection {
    # The sections of 150 words or more: each needs a point or a stated reason for having none.
    param([Parameter(Mandatory)][AllowEmptyCollection()][object[]]$Units, [int]$MinWords = 150)
    Set-StrictMode -Version Latest
    foreach ($G in $Units | Where-Object Section | Group-Object Section) {
        $Words = 0; foreach ($U in $G.Group) { $Words += [regex]::Matches($U.Text, '\S+').Count }
        if ($Words -ge $MinWords) { $G.Name }
    }
}

$script:NoPointReasons = @('no camp bearing', 'repeats another section', 'navigation or references')

function Get-UncoveredSection {
    # The listed sections with no saved point or claim. A section with an allowed reason in Explained (the reply's
    # [{ section; reason }] entries) is left out: it needs no second call.
    param([AllowEmptyCollection()][string[]]$Sections = @(), [Parameter(Mandatory)]$Summary, [Parameter(Mandatory)][AllowEmptyCollection()][object[]]$Units, $Explained)
    Set-StrictMode -Version Latest
    $ById = @{}; foreach ($U in $Units) { $ById[$U.Id] = $U }
    $Items = @(if ($Summary.PSObject.Properties['pov_summaries'] -and $Summary.pov_summaries) {
            $Summary.pov_summaries.PSObject.Properties | ForEach-Object { $_.Value } | Where-Object { $_ -and $_.PSObject.Properties['key_points'] } | ForEach-Object { $_.key_points }
        }) + @(if ($Summary.PSObject.Properties['factual_claims']) { $Summary.factual_claims })
    $Folded = @($Items | Where-Object { $_ -and $_.PSObject.Properties['evidence_spans'] } | ForEach-Object { $_.evidence_spans })
    $Have = @(@($Items) + $Folded | Where-Object { $_ -and $_.PSObject.Properties['sentence_ids'] } | ForEach-Object { $_.sentence_ids } | Where-Object { $_ } | ForEach-Object { $ById[$_].Section })
    $Excused = @(foreach ($E in @($Explained | Where-Object { $_ })) {
            if ($E.PSObject.Properties['section'] -and $E.PSObject.Properties['reason'] -and "$($E.reason)".Trim().ToLowerInvariant() -in $script:NoPointReasons) { "$($E.section)".Trim() }
        })
    foreach ($S in $Sections) { if ($S -notin $Have -and $S -notin $Excused) { $S } }
}

function Get-SentenceSummaryContext {
    # What a new topic's summary of this text needs, or $null on the AI topic, whose requests stay as they were.
    param([Parameter(Mandatory)][AllowEmptyString()][string]$SnapshotText, [AllowEmptyString()][AllowNull()][string]$Title = '')
    Set-StrictMode -Version Latest
    $Manifest = Get-AITriadTopicManifestForRead -DataRoot ([string](Get-DataRoot))
    if ([string]$Manifest['topic']['id'] -ceq 'ai-policy') { return $null }
    $Read = Get-SentenceUnit -Text $SnapshotText
    # Said before any paid call: a point is made of sentences, so without one there is nothing to save (t/3455).
    if (-not @($Read.Units | Where-Object Selectable)) {
        $Name = if ("$Title".Trim()) { "'$("$Title".Trim())'" } else { 'the document' }
        New-ActionableError -Goal "Summarize $Name" -Problem 'It has no sentence that can be quoted (only headings, tables or short fragments), so there is nothing to summarize' `
            -Location 'Get-SentenceSummaryContext' -NextSteps @('Check the converted text of the document: the conversion may have lost its paragraphs', 'Leave the document out of this topic') -Throw
    }
    $Labels = @{}; foreach ($C in @($Manifest['camps'])) { $Labels[[string]$C['key']] = [string]$C['label'] }
    @{
        Text = $SnapshotText; Title = "$Title".Trim(); Units = $Read.Units; Tables = $Read.Tables; Labels = $Labels
        Marked = Add-SentenceMarker -Text $SnapshotText -Units $Read.Units
        Sections = @(Get-CoverageSection -Units $Read.Units)
        Stat = New-CopiedStat
        Explained = [System.Collections.Generic.List[object]]::new()
    }
}

function Format-SentenceRequest {
    # The marked text of the document or of one part of it, followed by the sections in it that need attention.
    # -Header goes inside the data marks with the text; the list of sections is ours and stays outside them.
    param([Parameter(Mandatory)][hashtable]$Context, [Parameter(Mandatory)][AllowEmptyString()][string]$MarkedText, [string]$Header = '')
    Set-StrictMode -Version Latest
    $Here = [System.Collections.Generic.HashSet[string]]::new()
    foreach ($M in [regex]::Matches($MarkedText, '\[(S\d+)\] ')) { $null = $Here.Add($M.Groups[1].Value) }
    $Sections = @($Context.Units | Where-Object { $Here.Contains($_.Id) -and $_.Section -in $Context.Sections } | ForEach-Object Section | Select-Object -Unique)
    $Block = Format-AITDocumentData -Text $(if ($Header) { "$Header`n$MarkedText" } else { $MarkedText })
    if (-not $Sections) { return $Block }
    "$Block`n`n--- SECTIONS THAT EACH NEED A POINT, A CLAIM OR A REASON ---`n$($Sections -join "`n")"
}

function Add-SentenceReply {
    # Rewrites one reply in place and keeps the sections it explained.
    param([Parameter(Mandatory)][hashtable]$Context, [Parameter(Mandatory)]$Reply)
    Set-StrictMode -Version Latest
    if ($Reply.PSObject.Properties['sections_without_points']) {
        foreach ($E in @($Reply.sections_without_points)) { $Context.Explained.Add($E) }
        $Reply.PSObject.Properties.Remove('sections_without_points')
    }
    $null = Convert-SentenceReply -Reply $Reply -Units $Context.Units -Text $Context.Text -CampLabels $Context.Labels -Stat $Context.Stat -Title $Context.Title
}

function Get-SentenceFollowUp {
    # The text to ask about once more: the long sections that got no point, claim or reason. $null when none.
    param([Parameter(Mandatory)][hashtable]$Context, [Parameter(Mandatory)]$Summary)
    Set-StrictMode -Version Latest
    $Missing = @(Get-UncoveredSection -Sections $Context.Sections -Summary $Summary -Units $Context.Units -Explained $Context.Explained.ToArray())
    if (-not $Missing) { return $null }
    $Parts = foreach ($S in $Missing) {
        "## $S`n" + (@($Context.Units | Where-Object Section -CEQ $S | ForEach-Object { if ($_.Selectable) { "[$($_.Id)] $($_.Text)" } else { $_.Text } }) -join "`n")
    }
    [pscustomobject]@{ Sections = $Missing; Text = $Parts -join "`n`n" }
}

function Invoke-SentenceFollowUp {
    # One more call, about the missed sections only; its points and claims join the summary (t/3395#48). A failure is
    # warned about and the sections stay listed. Returns the call's result, or $null when the call gave nothing.
    param([Parameter(Mandatory)][hashtable]$Context, [Parameter(Mandatory)]$Summary, [Parameter(Mandatory)][string]$Prompt,
          [Parameter(Mandatory)][string]$SystemInstruction, [Parameter(Mandatory)][string]$Model,
          [AllowEmptyString()][AllowNull()][string]$ApiKey, [double]$Temperature, [int]$MaxTokens, [Parameter(Mandatory)][string]$DocId)
    Set-StrictMode -Version Latest
    $Result = $null
    try {
        $Result = Invoke-AIApi -Prompt $Prompt -SystemInstruction $SystemInstruction -Model $Model -ApiKey $ApiKey `
            -Temperature $Temperature -MaxTokens $MaxTokens -JsonMode -TimeoutSec 600
        if ($null -eq $Result) { throw 'the call returned nothing' }
        $Json = ($Result.Text -replace '(?s)^```json\s*', '' -replace '(?s)\s*```$', '').Trim()
        $Reply = try { $Json | ConvertFrom-Json } catch { Repair-TruncatedJson -Text $Json | ConvertFrom-Json }
        Add-SentenceReply -Context $Context -Reply $Reply
        Add-SentenceFollowUpItem -Summary $Summary -Reply $Reply
    }
    catch {
        Write-Warning "WARN: ${DocId}: the second call about the missed sections failed, so they stay listed: $($_.Exception.Message)"
    }
    $Result
}

function Add-SentenceFollowUpItem {
    param([Parameter(Mandatory)]$Summary, [Parameter(Mandatory)]$Reply)
    Set-StrictMode -Version Latest
    if ($Reply.PSObject.Properties['pov_summaries'] -and $Reply.pov_summaries) {
        if (-not $Summary.PSObject.Properties['pov_summaries'] -or -not $Summary.pov_summaries) { Set-SummaryField $Summary 'pov_summaries' ([pscustomobject]@{}) }
        foreach ($Camp in $Reply.pov_summaries.PSObject.Properties) {
            if (-not $Camp.Value -or -not $Camp.Value.PSObject.Properties['key_points']) { continue }
            $Have = $Summary.pov_summaries.PSObject.Properties[$Camp.Name]
            if ($Have -and $Have.Value -and $Have.Value.PSObject.Properties['key_points']) { $Have.Value.key_points = @($Have.Value.key_points) + @($Camp.Value.key_points) }
            else { Set-SummaryField $Summary.pov_summaries $Camp.Name $Camp.Value }
        }
    }
    foreach ($Name in 'factual_claims', 'unmapped_concepts') {
        if (-not $Reply.PSObject.Properties[$Name]) { continue }
        $Old = if ($Summary.PSObject.Properties[$Name]) { @($Summary.$Name) } else { @() }
        Set-SummaryField $Summary $Name @(@($Old) + @($Reply.$Name) | Where-Object { $null -ne $_ })
    }
}

function Complete-SentenceSummary {
    # The limit and the coverage count over the whole summary, and one line for everything that was left out.
    param([Parameter(Mandatory)][hashtable]$Context, [Parameter(Mandatory)]$Summary, [Parameter(Mandatory)][string]$DocId)
    Set-StrictMode -Version Latest
    $Stat = $Context.Stat
    $Limit = Limit-CopiedText -Summary $Summary -Units $Context.Units -Text $Context.Text
    $Missing = @(Get-UncoveredSection -Sections $Context.Sections -Summary $Summary -Units $Context.Units)
    Write-Host "  │  copied from the document: $($Limit.Words) of $($Limit.Limit) words; tables skipped: $($Context.Tables); linked sentences added: $($Stat.Added); words added to name the subject: $($Stat.NameWords); claim labels replaced: $($Stat.LabelsReplaced); items with a contrast left out: $($Stat.Warned)" -ForegroundColor Gray
    if ($Stat.Dropped.Count) { Write-Warning "WARN: ${DocId}: $($Stat.Dropped.Count) point(s) or claim(s) dropped: $(@($Stat.Dropped | Group-Object | ForEach-Object { "$($_.Name) ($($_.Count))" }) -join '; ')" }
    if ($Limit.Dropped) { Write-Warning "WARN: ${DocId}: $($Limit.Dropped) point(s) or claim(s) left out by the copy limit of $($Limit.Limit) words" }
    if ($Limit.QuotesDropped) { Write-Warning "WARN: ${DocId}: $($Limit.QuotesDropped) folded quote(s) left out by the copy limit of $($Limit.Limit) words; their points are kept" }
    if ($Stat.Unsourced.Count) { Write-Warning "WARN: ${DocId}: $($Stat.Unsourced.Count) model sentence(s) state what the copied sentences do not: $($Stat.Unsourced -join '; ')" }
    if ($Stat.NoOtherSideField) { Write-Warning "WARN: ${DocId}: $($Stat.NoOtherSideField) point(s) came without the required other_side field" }
    $Listed = @(foreach ($S in $Missing) {
            $Why = @($Context.Explained | Where-Object { $_ -and $_.PSObject.Properties['section'] -and $_.PSObject.Properties['reason'] -and "$($_.section)".Trim() -ceq $S } | ForEach-Object { "$($_.reason)".Trim() })
            [pscustomobject]@{ section = $S; model_reason = $(if ($Why) { $Why[0] } else { $null }) }
        })
    if ($Missing) { Write-Warning "WARN: ${DocId}: $($Missing.Count) long section(s) have no point or claim: $(@($Listed | ForEach-Object { "$($_.section) ($(if ($_.model_reason) { "the model's reason: $($_.model_reason)" } else { 'no reason given' }))" }) -join '; ')" }
    # Saved with the summary, for the person who reviews it.
    Set-SummaryField $Summary 'review_notes' ([pscustomobject]@{
            sections_not_covered        = $Listed
            tables_skipped              = [int]$Context.Tables
            left_out_over_copy_limit    = [int]$Limit.Dropped
            folded_quotes_left_out      = [int]$Limit.QuotesDropped
            left_out_unusable_sentences = $Stat.Dropped.Count
        })
}
