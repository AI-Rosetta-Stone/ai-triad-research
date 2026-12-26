# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/2755: the one loader of the three pov-summary-* prompts. A situation concept's reply carries one text per camp under the names the
# topic's pack stores them as (ADR-0005 section 7, through Write-RSCampRecord): the listed names for a pack with a
# compat.campFields['summary.unmapped_concept'] entry (the AI pack: "<Camp> Interpretation"), else interpretations { <campKey>: text }.

function Get-AITSummaryInterpretationPrompt {
    # The two blocks the prompts take as caller placeholders: INTERPRETATION_INSTRUCTION (system and chunk) and INTERPRETATION_FIELDS
    # (schema). For the AI pack they are the text those prompts always held.
    [CmdletBinding()]
    [OutputType([hashtable])]
    param([Parameter(Mandatory)][System.Collections.IDictionary]$Manifest, [string]$DataRoot = '')

    $Keys = @(@($Manifest['camps']) | ForEach-Object { [string]$_['key'] })
    $Probe = [ordered]@{}; foreach ($K in $Keys) { $Probe[$K] = $K }
    $Written = RosettaStone\Write-RSCampRecord -Manifest $Manifest -RecordId 'summary.unmapped_concept' -Record @{} -Values $Probe -DataRoot $DataRoot
    $Words = @{ 1 = 'one'; 2 = 'two'; 3 = 'three'; 4 = 'four'; 5 = 'five'; 6 = 'six' }
    $Count = if ($Words.ContainsKey($Keys.Count)) { $Words[$Keys.Count] } else { [string]$Keys.Count }
    $Plain = '<2-5 sentences in plain language (write for a policy reporter — active voice, concrete examples, quotable sentences): '

    $Bullets = [System.Collections.Generic.List[string]]::new()
    $Fields = [System.Collections.Generic.List[string]]::new()
    if ($Written.Contains('interpretations')) {
        $Lead = "an `"interpretations`" object with one field per camp ($Count fields)"
        foreach ($K in $Keys) {
            $Bullets.Add("      • `"$K`": 1-3 sentences")
            $Comma = if ($K -ceq $Keys[-1]) { '' } else { ',' }
            $Fields.Add("        `"$K`": `"$($Plain)how the $K camp would interpret or use this concept>`"$Comma")
        }
        $Fields.Insert(0, '      "interpretations": {')
        $Fields.Add('      }')
    }
    else {
        $Lead = "$Count interpretation fields"
        # The written record's keys are the field names; map each back through its (unique) probe value, in camp order.
        foreach ($K in $Keys) {
            foreach ($F in $Written.Keys) {
                if ([string]$Written[$F] -cne $K) { continue }
                $Bullets.Add("      • `"$F`": 1-3 sentences")
                $Comma = if ($K -ceq $Keys[-1]) { '' } else { ',' }
                $Fields.Add("      `"$F`": `"$($Plain)how $($K)s would interpret or use this concept>`"$Comma")
            }
        }
    }

    @{
        INTERPRETATION_LEAD    = $Lead
        INTERPRETATION_BULLETS = $Bullets -join "`n"
        INTERPRETATION_FIELDS  = $Fields -join "`n"
    }
}

function Get-AITSummaryPointPrompt {
    # t/3395: what the schema asks of a key point's "point". The AI topic's request stays as it was; other topics keep what the document
    # says apart from the camp's reading of it (Comp-Linguist's wording).
    [CmdletBinding()]
    [OutputType([hashtable])]
    param([Parameter(Mandatory)][string]$TopicId)

    if ($TopicId -ceq 'ai-policy') {
        return @{
            POINT_LEAD_FIRST = "3-6 sentences: (1) state what the document claims, (2) explain the evidence/reasoning/mechanism it uses, (3) connect to this POV's goals or concerns, (4) note caveats — "
            POINT_LEAD       = '3-6 sentences: position, evidence/reasoning, POV implications, caveats — '
            POINT_TAIL       = ' lens'
            CLAIM_VERBATIM_FIELD = ''
        }
    }
    $Lead = '2-5 sentences. First what the document says (1-3 sentences, no camp names), then \"For the '
    # t/3395: a claim with a figure also gives the document's sentence; Repair-SummaryClaimSentence checks it.
    $Sentence = 'REQUIRED when the claim states a figure (a number, percentage or amount, in digits or words; a year or the day in a date does not count); omit otherwise. Copy, word for word, the sentence or sentences of the document that state it: one string, or an array of 2 to 4 strings when the figures are in separate places. The copied sentences must say what your claim says: the same subject, measure, period and direction, and who said or estimated it. Do not calculate or convert a figure. A claim whose quoted sentences do not hold its figures is discarded.'
    @{
        POINT_LEAD_FIRST     = $Lead
        POINT_LEAD           = $Lead
        POINT_TAIL           = ' camp, ...\" (1-2 sentences, interpretation only)'
        CLAIM_VERBATIM_FIELD = "`n      `"verbatim`": `"<$Sentence>`","
    }
}

function Get-AITSummaryPrompt {
    <#
    .SYNOPSIS
        Loads one pov-summary-* prompt for the active topic with the interpretation placeholders filled.
    .DESCRIPTION
        WORD_COUNT, KP_MAX and UC_MAX are filled per document by the summary pipeline, so they may be left unfilled here.
    #>
    [CmdletBinding()]
    [OutputType([string])]
    param(
        [Parameter(Mandatory)][ValidateSet('pov-summary-system', 'pov-summary-chunk-system', 'pov-summary-schema')][string]$Name,
        [hashtable]$Replacements = @{}
    )

    # The manifest only: these fields need nothing else of the topic context.
    $DataRoot = [string](Get-DataRoot)
    $Manifest = Get-AITriadTopicManifestForRead -DataRoot $DataRoot
    $All = Get-AITSummaryInterpretationPrompt -Manifest $Manifest -DataRoot $DataRoot
    $All += Get-AITSummaryPointPrompt -TopicId ([string]$Manifest['topic']['id'])
    foreach ($Key in $Replacements.Keys) { $All[$Key] = $Replacements[$Key] }
    # t/3437: on a new topic the model names the document's sentences and code writes the words, so it gets its own prompts.
    $File = if ([string]$Manifest['topic']['id'] -ceq 'ai-policy') { $Name }
            elseif ($Name -eq 'pov-summary-schema') { 'pov-summary-sentences-schema' } else { 'pov-summary-sentences-system' }
    Get-Prompt -Name $File -Replacements $All -AllowUnresolved
}
