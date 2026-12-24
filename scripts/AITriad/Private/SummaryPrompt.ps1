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
    $All = Get-AITSummaryInterpretationPrompt -Manifest (Get-AITriadTopicManifestForRead -DataRoot $DataRoot) -DataRoot $DataRoot
    foreach ($Key in $Replacements.Keys) { $All[$Key] = $Replacements[$Key] }
    Get-Prompt -Name $Name -Replacements $All -AllowUnresolved
}
