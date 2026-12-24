# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/2744 step (c): the built-in AI topic's own words for the slots a prompt file reads, used while its pack has no wording file (t/2752 writes
# one). Copied verbatim from the prompt files. Only for topic id 'ai-policy': any other topic gets its pack's text, or what the manifest derives.
# A prompt file that starts reading a slot needs its AI text here first (tests/AIWordingFallback.Tests.ps1 fails without it).

function Get-AIWordingFallback {
    # { slotId = { key = text } }, in the renderer's wording shape. -EndOfLine is the template's, so an AI prompt renders byte for byte.
    [CmdletBinding()]
    [OutputType([hashtable])]
    param([string]$EndOfLine = "`n")

    $Priority = @(
        '- **Accelerationist** (acc-): Favors rapid AI development and deployment.'
        '- **Safetyist** (saf-): Prioritizes caution, alignment research, and risk mitigation.'
        '- **Skeptic** (skp-): Questions AI hype, emphasizes limitations and societal harms.'
    ) -join $EndOfLine

    @{
        # The bare name of the field, as the prompt files write it ('the global AI debate'); the topic's domain phrase is 'AI policy' (t/3105).
        domainShortName = 'AI'
        campBlock = @{
            'graph-query'              = $Priority
            'ingestion-priority'       = $Priority
            'taxonomy-proposal'        = @(
                '- **accelerationist** (prefix `acc-`): Advocates for rapid, unconstrained AI development and deployment.'
                '- **safetyist** (prefix `saf-`): Prioritizes alignment research, existential risk mitigation, and cautious deployment.'
                '- **skeptic** (prefix `skp-`): Focuses on present-day harms, bias, labor displacement, and accountability.'
            ) -join $EndOfLine
            'triad-dialogue-synthesis' = @(
                '- **Accelerationist** (accelerationist): Favors rapid AI development.'
                '- **Safetyist** (safetyist): Prioritizes caution and alignment.'
                '- **Skeptic** (skeptic): Questions AI hype, focuses on societal harms.'
            ) -join $EndOfLine
        }
    }
}

function Expand-AITriadPrompt {
    # The one way AITriad renders a template's platform tokens: RosettaStone, with the AI topic's fallback words for that topic only.
    [CmdletBinding()]
    [OutputType([string])]
    param(
        [Parameter(Mandatory)][AllowEmptyString()][string]$Text,
        [Parameter(Mandatory)][psobject]$TopicContext,
        [System.Collections.IDictionary]$Replacements = @{},
        [string]$PromptName = ''
    )
    $Params = @{ Text = $Text; TopicContext = $TopicContext; Replacements = $Replacements; PromptName = $PromptName }
    if ($TopicContext.TopicId -ceq 'ai-policy') {
        $Params['FallbackWording'] = Get-AIWordingFallback -EndOfLine $(if ($Text.Contains("`r`n")) { "`r`n" } else { "`n" })
    }
    RosettaStone\Expand-RSTopicPrompt @Params
}
