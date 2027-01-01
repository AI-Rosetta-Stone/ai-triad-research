# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/3960: every key-point sentence of a new summary is compared with the paper; code takes out what the paper
# doesn't support and keeps it in the summary's own `fidelity` block, outside pov_summaries.

$script:FidelityMarks = @('supported', 'goes_further', 'not_in_document', 'camp_reading')
$script:FidelityFaultMarks = @('goes_further', 'not_in_document')
# Written into every block, because the file is public (the words are the Tech Lead's, t/3960#6).
$script:FidelityNote = 'A check found that the paper does not support these sentences. They are kept only so that a person can review them. Do not cite them.'
$script:FidelityPassageWords = 25

function Split-FidelitySentence {
    # The split the tested check used (t/3944): collapse white space, then break after . ? ! before a capital or an opening quote.
    param([AllowEmptyString()][AllowNull()][string]$Text)
    $Flat = (([string]$Text) -replace '\s+', ' ').Trim()
    [regex]::Split($Flat, '(?<=[.?!])\s+(?=[A-Z"\u201c])') | Where-Object { $_.Trim() }
}

function ConvertTo-FidelityWords {
    param([AllowEmptyString()][AllowNull()][string]$Text)
    (([string]$Text).ToLowerInvariant() -replace '[^a-z0-9]+', ' ').Trim()
}

function Test-FidelityPassage {
    # Is the checker's passage really in the paper? Each part of six words or more needs a six-word run in the paper
    # (the tested rule, t/3944); a shorter passage has to be there word for word.
    param([AllowEmptyString()][AllowNull()][string]$Passage, [Parameter(Mandatory)][AllowEmptyString()][string]$PaperWords)
    $Parts = @([regex]::Split([string]$Passage, '(?<=[.?!])\s+|\[\.\.\.\]|\.\.\.|\u2026') |
        ForEach-Object { , @((ConvertTo-FidelityWords $_) -split ' ' | Where-Object { $_ }) } | Where-Object { $_.Count -ge 6 })
    $Paper = " $PaperWords "
    if (-not $Parts.Count) {
        $Short = ConvertTo-FidelityWords $Passage
        return [bool]($Short -and $Paper.Contains(" $Short "))
    }
    foreach ($Words in $Parts) {
        $Found = $false
        for ($i = 0; $i -le $Words.Count - 6 -and -not $Found; $i++) { $Found = $Paper.Contains(($Words[$i..($i + 5)] -join ' ')) }
        if (-not $Found) { return $false }
    }
    $true
}

function Get-FidelityModel {
    # The checker's model, from ai-models.json purposeModels.summaryFidelityCheck. $null (with a WARN) when it isn't there.
    [CmdletBinding()]
    param()
    $Block = if ($script:AIModelConfig) { $script:AIModelConfig.PSObject.Properties['purposeModels'] }
    if ($Block -and $Block.Value.PSObject.Properties['summaryFidelityCheck']) { return [string]$Block.Value.summaryFidelityCheck }
    Write-Warning 'WARN: ai-models.json names no purposeModels.summaryFidelityCheck, so summaries are saved as not checked.'
    $null
}

function Get-FidelityPointList {
    # Every key point with its camp, its place in that camp and its sentences, numbered k.n as the checker sees them.
    param($Summary)
    $Number = 0
    if (-not $Summary.PSObject.Properties['pov_summaries'] -or -not $Summary.pov_summaries) { return }
    foreach ($Camp in @(Get-FidelityCampName -PovSummaries $Summary.pov_summaries)) {
        $Index = 0
        foreach ($Point in @(Get-SummaryProp (Get-SummaryProp $Summary.pov_summaries $Camp) 'key_points' | Where-Object { $null -ne $_ })) {
            $Number++
            $Sentences = @(Split-FidelitySentence (Get-SummaryProp $Point 'point'))
            $n = 0
            [pscustomobject]@{
                Camp      = $Camp
                Index     = $Index
                Point     = $Point
                Sentences = @(foreach ($S in $Sentences) { $n++; [pscustomobject]@{ Id = "$Number.$n"; N = $n; Text = $S } })
            }
            $Index++
        }
    }
}

function Get-FidelityCampName {
    param($PovSummaries)
    if ($null -eq $PovSummaries) { return }
    if ($PovSummaries -is [System.Collections.IDictionary]) { @($PovSummaries.Keys) } else { @($PovSummaries.PSObject.Properties | ForEach-Object Name) }
}

function Get-FidelityRequest {
    # The request in the tested layout: the paper between the data marks, then the numbered sentences, a blank line between points.
    param([Parameter(Mandatory)][AllowEmptyString()][string]$DocumentText, [Parameter(Mandatory)][object[]]$Points)
    $Safe = $DocumentText -replace '<(\s*)/(\s*)document-data', '<\/document-data'
    $Blocks = @(foreach ($P in $Points) { if ($P.Sentences.Count) { (@($P.Sentences | ForEach-Object { "$($_.Id) $($_.Text)" }) -join "`n") + "`n" } })
    $Count = @($Points | ForEach-Object { $_.Sentences }).Count
    "<document-data>`n$Safe`n</document-data>`n`nSENTENCES TO CHECK ($Count):`n`n" + ($Blocks -join "`n")
}

function Read-FidelityReply {
    # id -> answer, for the answers that can be used: a known mark, and for a mark that quotes, a passage found in the paper.
    param([AllowEmptyString()][AllowNull()][string]$Text, [Parameter(Mandatory)][AllowEmptyString()][string]$PaperWords, [string]$DocId)
    $Usable = @{}; $Refused = 0
    try {
        $Json = (([string]$Text).Trim() -replace '(?s)^```(?:json)?\s*', '' -replace '(?s)\s*```$', '')
        $Parsed = $Json | ConvertFrom-Json -ErrorAction Stop
        foreach ($Answer in @($Parsed.sentences)) {
            $Id = [string](Get-SummaryProp $Answer 'id')
            $Mark = [string](Get-SummaryProp $Answer 'mark')
            if (-not $Id -or $script:FidelityMarks -cnotcontains $Mark) { $Refused++; continue }
            $Passage = [string](Get-SummaryProp $Answer 'passage')
            if ($Mark -in 'supported', 'goes_further' -and -not (Test-FidelityPassage -Passage $Passage -PaperWords $PaperWords)) { $Refused++; continue }
            $Usable[$Id] = [pscustomobject]@{ Mark = $Mark; Passage = $Passage; Words = [string](Get-SummaryProp $Answer 'words') }
        }
    }
    catch { Write-Warning "WARN: ${DocId}: the fidelity checker's reply could not be read: $($_.Exception.Message)" }
    if ($Refused) { Write-Warning "WARN: ${DocId}: $Refused answer(s) from the fidelity checker were not used: an unknown mark, or a passage that is not in the document." }
    $Usable
}

function Get-FidelityAnswer {
    # Ask about every sentence, then once more about the ones with no usable answer. Returns the answers and the calls made.
    param([Parameter(Mandatory)][object[]]$Points, [Parameter(Mandatory)][AllowEmptyString()][string]$DocumentText,
        [Parameter(Mandatory)][string]$Model, [string]$ApiKey = '', [string]$DocId)
    $PaperWords = ConvertTo-FidelityWords $DocumentText
    $System = Get-Prompt -Name 'summary-fidelity-check'
    $Answers = @{}
    $Results = [System.Collections.Generic.List[object]]::new()
    $Ask = $Points
    foreach ($Attempt in 1, 2) {
        try {
            $Result = Invoke-AIApi -Prompt (Get-FidelityRequest -DocumentText $DocumentText -Points $Ask) -SystemInstruction $System `
                -Model $Model -ApiKey $ApiKey -Temperature 0.0 -MaxTokens 32768 -JsonMode -TimeoutSec 600 -MaxRetries 3 -FallbackModels @() -SkipTokenCheck
            if ($null -eq $Result) { Write-Warning "WARN: ${DocId}: fidelity check call $Attempt returned nothing." }
            else {
                $Results.Add($Result)
                $Got = Read-FidelityReply -Text $Result.Text -PaperWords $PaperWords -DocId $DocId
                foreach ($Id in $Got.Keys) { $Answers[$Id] = $Got[$Id] }
            }
        }
        catch { Write-Warning "WARN: ${DocId}: fidelity check call $Attempt failed: $($_.Exception.Message)" }
        $Ask = @(foreach ($P in $Points) {
                $Left = @($P.Sentences | Where-Object { -not $Answers.ContainsKey($_.Id) })
                if ($Left.Count) { [pscustomobject]@{ Sentences = $Left } }
            })
        if (-not $Ask.Count) { break }
    }
    @{ Answers = $Answers; Results = $Results }
}

function Copy-FidelityObject {
    param($Value)
    $Value | ConvertTo-Json -Depth 20 | ConvertFrom-Json
}

function Set-FidelityPointText {
    # A point that lost a sentence: the kept sentences, unreworded. The restatements nobody checked go (t/3960#3).
    # With attribution_text gone, the later retrieval-confidence step skips the point, so its link is not checked there.
    param($Point, [string]$Text, [string]$RemovedId)
    if ($Point -is [System.Collections.IDictionary]) {
        $Point['point'] = $Text; $Point['shortened'] = $RemovedId
        $Point.Remove('canonical_proposition'); $Point.Remove('attribution_text')
        return
    }
    $Point.point = $Text
    $Point | Add-Member -NotePropertyName 'shortened' -NotePropertyValue $RemovedId -Force
    foreach ($Name in 'canonical_proposition', 'attribution_text') { $Point.PSObject.Properties.Remove($Name) }
}

function Limit-FidelityPassage {
    # The data repo is public: a saved passage keeps only what is needed to find the place in the paper (t/3960#6).
    param([AllowNull()][string]$Passage)
    $Words = @(([string]$Passage) -split '\s+' | Where-Object { $_ })
    if ($Words.Count -le $script:FidelityPassageWords) { return [string]$Passage }
    ($Words[0..($script:FidelityPassageWords - 1)] -join ' ') + ' ...'
}

function Edit-FidelitySummary {
    # Takes the faulty sentences out of the summary. A faulty first sentence takes the whole point. Returns the removed records.
    param([Parameter(Mandatory)]$Summary, [Parameter(Mandatory)][AllowEmptyCollection()][object[]]$Points,
        [Parameter(Mandatory)][hashtable]$Answers, [int]$FirstId = 1)
    $Next = $FirstId
    $Removed = [System.Collections.Generic.List[object]]::new()
    $Gone = [System.Collections.Generic.List[object]]::new()
    foreach ($P in $Points) {
        $Bad = @($P.Sentences | Where-Object { $Answers.ContainsKey($_.Id) -and $script:FidelityFaultMarks -ccontains $Answers[$_.Id].Mark })
        if (-not $Bad.Count) { continue }
        $Id = "r$Next"; $Next++
        $Whole = $Bad[0].N -eq 1
        $Removed.Add([ordered]@{
                id             = $Id
                camp           = $P.Camp
                # The point's place among the points this check saw: for a summary made in parts, its place in its part,
                # not in the combined summary. Do not use it to put a point back.
                original_index = $P.Index
                action         = $(if ($Whole) { 'point' } else { 'sentence' })
                sentences      = @($Bad | ForEach-Object { [ordered]@{ n = $_.N; text = $_.Text; mark = $Answers[$_.Id].Mark; passage = Limit-FidelityPassage $Answers[$_.Id].Passage; words = $Answers[$_.Id].Words } })
                key_point      = Copy-FidelityObject $P.Point
            })
        if ($Whole) { $Gone.Add($P) }
        else { Set-FidelityPointText -Point $P.Point -RemovedId $Id -Text (@($P.Sentences | Where-Object { $Bad.Id -notcontains $_.Id } | ForEach-Object { $_.Text }) -join ' ') }
    }
    foreach ($Camp in @($Gone | ForEach-Object { $_.Camp } | Select-Object -Unique)) {
        $Drop = @($Gone | Where-Object { $_.Camp -eq $Camp } | ForEach-Object { $_.Point })
        $Section = Get-SummaryProp $Summary.pov_summaries $Camp
        $Keep = @(Get-SummaryProp $Section 'key_points' | Where-Object { $point = $_; $null -ne $point -and -not @($Drop | Where-Object { [object]::ReferenceEquals($_, $point) }).Count })
        if ($Section -is [System.Collections.IDictionary]) { $Section['key_points'] = $Keep } else { $Section.key_points = $Keep }
    }
    , $Removed.ToArray()
}

function Invoke-SummaryFidelityCheck {
    <#
    .SYNOPSIS
        Checks one reply's key points against the text it was made from, edits them, and returns the fidelity block (t/3960).
    .OUTPUTS
        @{ Block = <ordered fidelity block>; Results = <the AI call results, for the usage count> }.
        Block.status is 'checked' only when every sentence got a usable answer, 'not_run' when none did, else 'partial'.
    #>
    param([Parameter(Mandatory)]$Summary, [Parameter(Mandatory)][AllowEmptyString()][string]$DocumentText,
        [Parameter(Mandatory)][string]$DocId, [string]$ApiKey = '', [int]$FirstId = 1, [string]$Model = (Get-FidelityModel))
    $Total = 0; $Results = @(); $Before = $null
    try {
        $Points = @(Get-FidelityPointList -Summary $Summary)
        $Total = @($Points | ForEach-Object { $_.Sentences }).Count
        $Answers = @{}
        if ($Total -and $Model) {
            $Asked = Get-FidelityAnswer -Points @($Points | Where-Object { $_.Sentences.Count }) -DocumentText $DocumentText -Model $Model -ApiKey $ApiKey -DocId $DocId
            $Answers = $Asked.Answers; $Results = @($Asked.Results)
        }
        $Unanswered = @($Points | ForEach-Object { $_.Sentences } | Where-Object { -not $Answers.ContainsKey($_.Id) }).Count
        $Status = if (-not $Total -or -not $Unanswered) { 'checked' } elseif ($Unanswered -eq $Total) { 'not_run' } else { 'partial' }
        if ($Status -ne 'checked') { Write-Warning "WARN: ${DocId}: $Unanswered of $Total key-point sentence(s) could not be checked against the document; the summary is saved as '$Status'." }
        if ($Total) { $Before = Copy-FidelityObject $Summary.pov_summaries }
        $Removed = Edit-FidelitySummary -Summary $Summary -Points $Points -Answers $Answers -FirstId $FirstId
    }
    catch {
        # A fault in the check never costs the summary, and never passes for checked: the points go back as they were.
        Write-Warning "WARN: ${DocId}: the fidelity check failed; the key points are kept unchecked and the summary is saved as 'not_run': $($_.Exception.Message)"
        if ($null -ne $Before) { $Summary.pov_summaries = $Before }
        $Status = 'not_run'; $Total = [Math]::Max($Total, 1); $Unanswered = $Total; $Removed = @()
    }
    @{
        Block   = [ordered]@{ note = $script:FidelityNote; status = $Status; model = $Model; sentences = $Total; not_checked = $Unanswered; removed = $Removed }
        Results = $Results
    }
}

function Join-FidelityBlock {
    # One block for a summary made in parts: 'checked' only if every part was.
    param([Parameter(Mandatory)][AllowEmptyCollection()][AllowNull()][object[]]$Blocks)
    $Blocks = @($Blocks | Where-Object { $null -ne $_ })
    if (-not $Blocks.Count) { return $null }
    $Sentences = 0; $Left = 0; $Removed = @(); $Model = $null
    foreach ($B in $Blocks) { $Sentences += $B.sentences; $Left += $B.not_checked; $Removed += @($B.removed); if ($B.model) { $Model = $B.model } }
    $Status = if (@($Blocks | Where-Object { $_.status -ne 'checked' }).Count -eq 0) { 'checked' } elseif ($Left -eq $Sentences) { 'not_run' } else { 'partial' }
    [ordered]@{ note = $script:FidelityNote; status = $Status; model = $Model; sentences = $Sentences; not_checked = $Left; removed = $Removed }
}

function Set-FidelityBlock {
    param([Parameter(Mandatory)]$Summary, $Block)
    if ($null -eq $Block) { return }
    $Summary | Add-Member -NotePropertyName 'fidelity' -NotePropertyValue $Block -Force
}

function Invoke-ResultFidelityCheck {
    # The one-call paths: checks the pipeline result's summary against the text it was made from, before anything copies a
    # point's text, and counts the checker's calls with the document's. A topic whose points are copied from the document's
    # own sentences has nothing to check.
    param([Parameter(Mandatory)]$PipelineResult, [Parameter(Mandatory)][AllowEmptyString()][string]$DocumentText,
        [Parameter(Mandatory)][string]$DocId, [string]$ApiKey = '', [Parameter(Mandatory)][string]$SummaryModel)
    if (Get-TopicUsageField -InputObject $PipelineResult -Name 'SentenceMode') { return }
    $Model = Get-FidelityModel
    $Check = Invoke-SummaryFidelityCheck -Summary $PipelineResult.Summary -DocumentText $DocumentText -DocId $DocId -Model $Model `
        -ApiKey (Get-FidelityApiKey -ApiKey $ApiKey -SummaryModel $SummaryModel -CheckerModel $Model)
    Set-FidelityBlock -Summary $PipelineResult.Summary -Block $Check.Block
    if (-not $Check.Results.Count) { return }
    $Total = New-TopicUsageTotal
    Add-TopicUsage -Total $Total -Usage (Get-TopicUsageField -InputObject $PipelineResult -Name 'Usage') | Out-Null
    foreach ($Result in $Check.Results) { Add-TopicResultUsage -Total $Total -Result $Result }
    $Calls = [int](Get-TopicUsageField -InputObject $PipelineResult -Name 'total_api_calls') + $Check.Results.Count
    foreach ($Pair in @{ Usage = (ConvertTo-TopicUsageObject -Total $Total); total_api_calls = $Calls }.GetEnumerator()) {
        if ($PipelineResult -is [System.Collections.IDictionary]) { $PipelineResult[$Pair.Key] = $Pair.Value }
        else { $PipelineResult | Add-Member -NotePropertyName $Pair.Key -NotePropertyValue $Pair.Value -Force }
    }
}

function Get-FidelityApiKey {
    # The caller's key belongs to the summary model's backend; hand it on only when the checker runs on the same one.
    param([string]$ApiKey, [string]$SummaryModel, [string]$CheckerModel)
    if (-not $ApiKey -or -not $CheckerModel) { return '' }
    try { if ((Get-AIModelBackend -Model $SummaryModel) -eq (Get-AIModelBackend -Model $CheckerModel)) { return $ApiKey } }
    catch { Write-Warning "WARN: the fidelity check reads its key from the environment: $($_.Exception.Message)" }
    ''
}
