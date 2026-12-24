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
        workedExamples = Get-AIWorkedExample -EndOfLine $EndOfLine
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

function Get-AIWorkedExample {
    # The AI topic's worked examples (t/2755), verbatim from the prompt files.
    [CmdletBinding()]
    [OutputType([hashtable])]
    param([string]$EndOfLine = "`n")

    $Table = @{
        'attribute-extraction' = @'
WORKED EXAMPLE:

  Input node: saf-intentions-008 "Mandating Pre-Deployment Safety Evaluations"
    Category: Intentions | POV: safetyist
    Description: "An Intention within safetyist discourse that advocates requiring
      independent safety testing of frontier AI models before public deployment.
      Encompasses: red-team exercises, capability evaluations, adversarial testing
      protocols, third-party audit requirements.
      Excludes: voluntary industry self-assessment, post-deployment monitoring."

  Reasoning:
    1. Core argument: Frontier models must pass mandatory safety tests before release.
       This is a strategic policy proposal, not an empirical claim.
    2. Discourse type: strategic_recommendation (proposes a policy mechanism).
       Even though it's an Intentions node, I need to verify — yes, it proposes
       a concrete action (mandatory testing), not just a reasoning framework.
    3. Hidden assumptions: Models CAN be meaningfully evaluated pre-deployment
       (evaluation science is mature enough). Independent testers exist with
       sufficient capability. Safety-relevant properties are detectable in
       controlled settings.
    4. Fallacy check: Steelmanned, this is a reasonable policy proposal.
       No obvious fallacy — it doesn't claim testing eliminates all risk, just
       that it should be required. No slippery slope, no false dilemma.
    5. Steelman vulnerability: Pre-deployment evaluation assumes dangerous
       capabilities manifest during testing, but emergent capabilities may
       appear only at deployment scale or in real-world contexts that
       controlled testing cannot replicate.

  Result:
    epistemic_type: "strategic_recommendation"
    rhetorical_strategy: "precautionary_framing"
    assumes: [
      "Evaluation science is mature enough to detect safety-relevant properties",
      "Independent testing organizations with frontier-model expertise exist",
      "Dangerous capabilities manifest in controlled test environments"
    ]
    falsifiability: "medium"
    audience: "policymakers, technical_researchers"
    emotional_register: "cautionary"
    policy_actions: [{
      policy_id: null,
      action: "Require independent safety audits before frontier model deployment",
      framing: "The node's core proposal — mandatory pre-deployment testing — translates directly into a regulatory requirement for third-party safety evaluations."
    }]
    intellectual_lineage: ["FDA drug approval analogy", "nuclear safety testing regimes"]
    steelman_vulnerability: "Emergent capabilities may appear only at deployment scale or in real-world interaction patterns that controlled pre-deployment testing cannot replicate, making evaluations systematically incomplete."
    possible_fallacies: []
    node_scope: "scheme"
'@
        'edge-discovery' = @'
WORKED EXAMPLE:

  Source node: acc-beliefs-012 "Scaling laws reliably predict capability gains"
    Core claim: Increasing compute, data, and parameters yields predictable, smooth
    improvements in AI capabilities, following power-law scaling.

  Candidate: saf-desires-003 "Pausing Frontier Model Training"
    Reasoning: The scaling-laws belief directly undermines the rationale for a pause —
    if capability gains are predictable, then the "dangerous surprise" justification
    for pausing is weakened. But this is not a full CONTRADICTS: the safetyist
    could argue that predictable gains make dangerous thresholds EASIER to identify,
    which supports pausing at the right time. The relationship is genuine tension
    rather than contradiction.
    → TENSION_WITH, confidence 0.80, weight 0.7

  Candidate: acc-intentions-005 "Investing in Compute Infrastructure"
    Reasoning: If scaling laws hold, then investing in compute is the rational
    strategy — more compute means more capability. The belief directly supports
    the intention. But the intention doesn't require the belief (compute investment
    could be justified by other arguments), so this is SUPPORTS not ASSUMES.
    → SUPPORTS, confidence 0.85, weight 0.6

  Candidate: skp-beliefs-018 "Benchmark Saturation"
    Reasoning: Both nodes discuss AI capability measurement, and share the keyword
    "capability," but the claims don't interact substantively. Benchmark saturation
    is about evaluation methodology limitations, not about whether scaling works.
    → NO EDGE (superficial keyword overlap, not a meaningful relationship)
'@
        'pov-aphorism' = @'
Examples of the target register:
- Belief (skeptic): "Fear is a business model."
- Belief (accelerationist): "The universe was always going to compute."
- Intention (safetyist): "Bake it in, don't bolt it on."
'@
        'policy-actions' = @'
 An accelerationist node about
   "removing barriers to AI development" implies different policy actions than a
   safetyist node about "preventing catastrophic AI risks" — even if both might
   touch on the same policy domain.
'@
    }
    foreach ($Key in @($Table.Keys)) { $Table[$Key] = $Table[$Key] -replace '\r?\n', $EndOfLine }
    $Table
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
