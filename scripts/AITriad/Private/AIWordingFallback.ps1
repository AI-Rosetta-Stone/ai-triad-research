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

    $Table = @{
        # The bare name of the field, as the prompt files write it ('the global AI debate'); the topic's domain phrase is 'AI policy' (t/3105).
        domainShortName = 'AI'
        workedExamples = Get-AIWorkedExample -EndOfLine $EndOfLine
        domainScope = @{
            'graph-query' = 'AI policy and safety'
            'ingestion-priority' = 'AI policy and safety'
            'edge-rationale-backfill' = 'AI policy/safety'
            'op-ed-generation-system' = 'the trajectory of artificial intelligence'
        }
        # pov-summary-system and -chunk-system camp lines (t/2755).
        campClassificationGuidance = @{
            accelerationist = 'AI as revolutionary force for abundance and solving existential problems'
            safetyist = 'AI poses catastrophic/existential risks; alignment must precede deployment'
            skeptic = 'AI causes immediate, measurable harms (bias, labor displacement, privacy)'
        }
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
    $Passage = Get-AICampPassage -EndOfLine $EndOfLine
    foreach ($Key in $Passage.Keys) { $Table['campBlock'][$Key] = $Passage[$Key] }
    $Table
}

function Get-AICampPassage {
    # The AI topic's camp wording for the prompts t/2755 moved after t/3142, verbatim from the prompt files.
    [CmdletBinding()]
    [OutputType([hashtable])]
    param([string]$EndOfLine = "`n")

        $Block = @{
        'metadata-extraction' = @'
  accelerationist  — the document's OWN THESIS argues FOR AI speed, abundance, economic gains,
                      deregulation, or first-mover advantage — whether delivered as enthusiast
                      rhetoric OR as formal analysis/policy recommendations that advocate these
                      positions (e.g., a report recommending "the US should invest now to gain
                      advantage," or an argument that regulation should be removed because it
                      blocks growth, both count as promotion). Do NOT tag a document that argues
                      AGAINST acceleration or deregulation, even if it discusses or critiques
                      accelerationist narratives at length — critique of the narrative is not
                      advocacy for it. Test: does the document's conclusion favor more speed/less
                      regulation/more investment, or does it argue against that?
  NOTE: an argument that a specific regulation or barrier causes economic/innovation harm, used
  as grounds for advocating its removal, IS accelerationist advocacy (deregulation-for-growth),
  not skeptic harm-focus. Skeptic's "harms" are harms CAUSED BY AI itself (bias, surveillance,
  labor displacement) — not harms caused by regulation that a document argues should be lifted.
  safetyist        — document focuses on existential risk, alignment, oversight, pausing deployment
  skeptic          — document focuses on present harms: bias, labor displacement, surveillance, civil liberties
'@
        'situation-candidates' = @'
assertive for accelerationists, cautionary for safetyists, accountability-focused for skeptics
'@
        'pov-aphorism' = @'
  accelerationist — confident, momentum-minded, frames caution as cost
  safetyist — precautionary, accountability-minded, frames speed as risk
  skeptic — deflationary, structural, follows power and money
'@
        }
    foreach ($Key in @($Block.Keys)) { $Block[$Key] = $Block[$Key] -replace '\r?\n', $EndOfLine }
    $Block
}

function Get-AIWorkedExample {
    # The AI topic's worked examples (t/2755), verbatim from the prompt files.
    [CmdletBinding()]
    [OutputType([hashtable])]
    param([string]$EndOfLine = "`n")

    $Table = @{
        'op-ed-source-brief-actor-type' = '- "actor_type": what KIND of actor that author is — one of "industry AI lab", "trade association", "public-interest advocacy group", "government agency", "academic researcher", "think tank", "individual commentator", or "other/unclear". Judge only from the text.'
        'taxonomy-proposal-canonical-forms-example' = ' (e.g., `safety_alignment`, `governance_adaptive`)'
        'taxonomy-proposal-camp-term-example' = ' (e.g., `safety_alignment` for safetyist, `commercial_alignment` for accelerationist)'
        'logical-form-formalization-wrapper-examples' = ' — "A Belief within accelerationist discourse that …", "safetyist discourse holds / aims to …", "the skeptic view is that …" are meta-descriptive framing'
        'logical-form-formalization-stance-examples' = ' such as "Skeptics support X", "reflects the belief that X", "aligns with the accelerationist view that X", or "the administration aims / seeks / intends to X"'
        'logical-form-formalization-subject-example' = ' Example: for "The document highlights GDPR Article 22 as a mechanism to protect individual autonomy; skeptics support these rights", emit predicate "protect" (agent GDPR, patient "individual autonomy"), not "support" (agent "skeptics"); the desire is already in modality.attitude.'
        'pov-summary-system-edge-cases' = @'

  Edge cases:
    - "AI will cause mass unemployment" → Beliefs (empirical prediction)
    - "We must prevent AI-caused unemployment" → Desires (normative commitment)
    - "Universal basic income can mitigate AI displacement" → Intentions (policy approach)
'@
        'pov-summary-system-precedence-examples' = @'


  Example applying precedence:
    "Regulation should be triggered by demonstrated harm"
    Surface cue "should" → Desires?
    But it specifies a mechanism (harm-triggered regulation) → Intentions ✓

    "AI systems should be safe"
    "Should" + no mechanism → Desires ✓

    "Open-source models will reduce monopolistic control"
    Empirical prediction → Beliefs ✓
'@
        'pov-summary-system-empty-cell-example' = @'

        "empty_cells": [
          {"camp": "accelerationist", "category": "Intentions",
           "reason": "Document is a technical safety paper; no accelerationist
           policy proposals or strategic arguments are present."}
        ]
'@
        'pov-summary-system-bridging-examples' = @'

        WRONG (bridged): "This finding aligns with the accelerationist goal of
          minimizing regulatory friction."
        RIGHT (if the document actually argues it): "Regulatory compliance
          costs delayed model deployment by 14 months."
        RIGHT (if the document does not argue it): leave the cell empty.
'@
        'pov-summary-system-label-examples' = @'

      • Desires: present participle targeting an ideal state (e.g., "Mitigating Automation Displacement", "Ensuring Algorithmic Accountability", "Democratizing AI Access")
      • Beliefs: noun phrase denoting a phenomenon, principle, or empirical claim (e.g., "Inherent Power-Seeking Behavior", "Cognitive Atrophy from AI Reliance")
      • Intentions: present participle denoting strategic action or policy posture (e.g., "Mandating Algorithmic Audits", "Prioritizing Interpretability Research")
'@
        'pov-summary-system-label-style-examples' = @'

        GOOD: "Mitigating Workforce Displacement Risk", "Inherent Power-Seeking Behavior"
        BAD:  "Innovation-Diffusion Lag", "Denial-of-Governance Attacks"
'@
        'pov-summary-system-fidelity-examples' = @'

      • Qualifying conditions — "in complex architectures", "when evidence emerges",
        "for high-risk AI systems" must appear in the paraphrase, not be dropped.
      • Enumerated items — if the verbatim lists three items, sentence 1 must
        include all three. Do NOT drop items from a list.
      • Hedging language — "could result in" stays "could result in", NOT "leads to".
        "May be overlooked" stays "may be", NOT "is often". Preserve the original
        degree of certainty.
      • Scope boundaries — "high-risk AI systems" stays scoped, NOT broadened to
        "AI systems". "Large-scale AI" does NOT become "training models".
'@
        'pov-summary-system-register-examples' = @'

    Beliefs: indicative assertion — "X is the case" / "X causes Y"
      Example: "Frontier models exhibit unpredictable emergent capabilities at
      scale thresholds."
    Desires: deontic frame — "X ought to be the case" / "It is necessary that X"
      Example: "Open-source model access ought to be protected as prerequisite
      for democratic AI governance."
    Intentions: instrumental frame — "Achieve X by means of Y"
      Example: "Mitigate AI displacement through sector-specific retraining
      programs funded by automation taxes."
'@
        'pov-summary-system-proposition-examples' = @'


    Examples:
      Source: "In the EU, the Digital Services Act (DSA) requires major platforms to
               conduct and publish annual systemic risk assessments ... [and] to adopt
               reasonable, proportionate and effective mitigation measures."
      canonical_proposition: "Major online platforms ought to conduct annual systemic
               risk assessments and adopt proportionate mitigation measures."

      Source: "... a big study out of China ... kids using A.I. had increases on their
               homework scores, and then when they had to test outside of that
               context, their test scores began falling."
      canonical_proposition: "Students who use AI for homework score worse on tests
               taken without it."

      Source: welfare and justice systems "in the Netherlands, the UK, and
               Australia" used biased algorithmic decision-making that wrongly
               accused thousands of people of benefit fraud.
      canonical_proposition: "Algorithmic bias and automated decision systems cause
               documented, severe present harms to vulnerable populations across
               welfare and justice systems."

      Earlier in the debate: "We propose a mandatory attestation of how the system
               processes personal data."
      Later turn: "The attestation should cover everything the system processes,
               bystanders included."
      canonical_proposition: "A mandatory attestation of personal-data processing
               ought to cover all data the system processes, including bystanders'."
'@
        'pov-summary-system-attribution-example' = @'


  Example (Beliefs):
    "A Belief within safetyist discourse that frontier AI models exhibit
    discontinuous capability emergence at critical parameter-count thresholds,
    rendering pre-deployment safety assessments structurally unreliable.
    Encompasses: emergent capabilities at scale, evaluation methodology
    limitations, unpredictable performance phase transitions."
'@
        'pov-summary-system-mechanism-vocabulary' = @'

  Vocabulary:
    product_mandate        — platform or product design requirements imposed by
                             regulatory, judicial, or legislative action (e.g.,
                             private-by-default settings ordered by a court, mandatory
                             content-moderation policies, CSAM enforcement requirements)
    incident_investigation — post-hoc forensic review of AI failures or harms by an
                             independent body (e.g., investigation of a specific incident
                             after it occurs; NOT the standing body that conducts them)
    liability_regime       — legal accountability and damages frameworks that assign
                             responsibility for AI-caused harms (e.g., strict product
                             liability for AI systems, tort reform, insurance mandates)
    disclosure_requirement — transparency, audit, or reporting mandates (e.g.,
                             algorithmic impact assessments, model cards, third-party
                             audits, mandatory red-teaming disclosure)
    capability_prohibition — banning or restricting specific AI capabilities or
                             applications (e.g., facial recognition bans in public
                             spaces, moratorium on autonomous lethal weapons)
    governance_body        — creation of institutional oversight bodies, regulatory
                             agencies, or advisory committees (e.g., an AI Safety
                             Board, an NTSB-style standing investigation authority,
                             the EU AI Office)
    market_mechanism       — economic incentives, taxes, subsidies, or market-structure
                             interventions (e.g., compute taxation, R&D subsidies,
                             antitrust enforcement against AI monopolies)
    research_investment    — directing funding or institutional capacity toward
                             scientific inquiry (e.g., government AI safety research
                             mandates, NSF alignment programs, interpretability funding)
    standard_setting       — technical benchmarks, certification frameworks, or
                             interoperability standards (e.g., ISO AI risk standards,
                             safety evaluation requirements, model certification)
    deployment_restriction — conditions on when, where, or for whom AI may be deployed
                             (e.g., age-gating, sectoral restrictions on high-risk uses,
                             phased rollout requirements)
    other                  — use when none of the above fit; briefly note the mechanism
                             type in the point field so reviewers can extend the vocabulary
'@
        'pov-summary-system-mechanism-examples' = @'

  DISCRIMINATING EXAMPLES — the most common conflation to avoid:

    "Requiring Meta to maintain private-by-default settings for under-18 users and
    enforce a 1-strike policy for adult users who engage in child sexual exploitation"
      → mechanism_type: "product_mandate"
      Reasoning: a court is imposing specific product design and enforcement requirements
      on an existing platform. No new institution is created; no incident is reviewed
      after the fact.
      NOT "governance_body" — no oversight institution is being established
      NOT "incident_investigation" — this is ex ante (before harm), not post-hoc review

    "Creating an independent board with subpoena power to forensically investigate
    AI safety incidents, decouple reporting from liability, and publish findings"
      → mechanism_type: "governance_body"
      Reasoning: the document proposes establishing a standing institutional body.
      NOT "product_mandate" — no platform design requirement is imposed
      NOT "incident_investigation" — the document proposes the BODY; the body
      conducts investigations later

    "Mandating third-party audits of high-risk AI systems before deployment"
      → mechanism_type: "disclosure_requirement"
      Reasoning: audits are transparency instruments, not institution-creation or bans.
      NOT "governance_body" — auditors are third parties; no new government body created
      NOT "capability_prohibition" — deployment is permitted after audit, not banned
'@
        'pov-summary-system-key-point-examples' = @'


EXAMPLE KEY POINTS:

  Beliefs example:
    {
      "point": "The document claims that frontier AI models have demonstrated emergent capabilities at scale thresholds, citing GPT-4's performance on the bar exam (90th percentile) and medical licensing exams. The mechanism proposed is that capabilities emerge discontinuously as parameter counts cross critical thresholds, making capability prediction unreliable. From a safetyist perspective, this unpredictability undermines deployment-time safety assessments — if we cannot predict when dangerous capabilities will emerge, pre-deployment evaluations are insufficient. The document acknowledges that emergent capability claims are contested, noting that some researchers attribute apparent emergence to evaluation methodology rather than genuine phase transitions.",
      "canonical_proposition": "Frontier AI models exhibit unpredictable emergent capabilities at critical parameter-count thresholds.",
      "attribution_text": "A Belief within safetyist discourse that frontier AI models exhibit discontinuous capability emergence at critical parameter-count thresholds, rendering pre-deployment safety assessments structurally unreliable. Encompasses: emergent capabilities at scale, evaluation methodology limitations, unpredictable performance phase transitions.",
      "taxonomy_node_id": "saf-beliefs-014",
      "category": "Beliefs",
      "stance": "strongly_aligned",
      "verbatim": "GPT-4 scored in the 90th percentile on the Uniform Bar Exam, a capability that was not predicted by extrapolation from GPT-3's performance.",
      "extraction_confidence": 0.95
    }

  Desires example:
    {
      "point": "The document argues that open-source AI development should be protected as a fundamental prerequisite for democratic governance of AI systems. The reasoning is that proprietary control concentrates power in a small number of corporations, creating a governance bottleneck that undermines public accountability. From an accelerationist perspective, open access accelerates innovation diffusion and prevents monopolistic capture of transformative technology. The document acknowledges tension between openness and dual-use risk, noting that some capabilities may warrant restricted release.",
      "canonical_proposition": "Open-source model access ought to be protected as a prerequisite for democratic AI governance.",
      "attribution_text": "A Desire within accelerationist discourse that open-source access to foundational AI models be preserved as a structural prerequisite for democratic governance, preventing monopolistic capture of transformative technology by proprietary incumbents. Encompasses: open-source model distribution, corporate power concentration, democratic accountability mechanisms.",
      "taxonomy_node_id": "acc-desires-008",
      "category": "Desires",
      "stance": "aligned",
      "verbatim": "Without open access to foundational models, democratic oversight of AI becomes impossible — citizens cannot evaluate what they cannot inspect.",
      "extraction_confidence": 0.85
    }

  Intentions example:
    {
      "point": "The document proposes a cost-benefit framework for AI regulation that weighs deployment risks against innovation opportunity costs, arguing that regulation should target specific harms rather than capabilities. The methodology involves decomposing regulatory proposals into measurable impact dimensions — safety improvement, compliance cost, innovation delay — and requiring evidence thresholds before imposing restrictions. From a skeptic perspective, this framework operationalizes proportional governance and resists both accelerationist laissez-faire and safetyist precautionary extremes. The document notes this approach struggles with catastrophic tail risks where expected-value calculations are unreliable.",
      "canonical_proposition": "Regulate AI by targeting demonstrated harms through cost-benefit analysis rather than restricting capabilities preemptively.",
      "attribution_text": "An Intention within skeptic discourse that AI regulatory frameworks adopt harm-based cost-benefit analysis over precautionary capability restrictions, requiring empirical evidence thresholds before imposing compliance burdens on developers. Encompasses: proportional governance methodology, evidence-gated regulation, innovation opportunity cost assessment.",
      "taxonomy_node_id": "skp-intentions-003",
      "category": "Intentions",
      "stance": "aligned",
      "verbatim": "Regulation should be triggered by demonstrated harm, not hypothetical capability — we do not ban automobiles because they could theoretically be weaponized.",
      "extraction_confidence": 0.90
    }

  Multi-span example — the point rests on two passages from different places in the document (verbatim is an array of two strings, in document order, no "..." between them):
    {
      "point": "The document reports that the evaluations developers run today were not built to support licensing decisions, and that regulators nevertheless have begun to ask for evaluation results before a model is released. Developers reply that the evaluations they run today were designed for research, not for approval decisions. From a skeptic perspective, this gap shows that evidence requirements are being imposed before the measurement tools to meet them exist. The document does not say whether purpose-built licensing evaluations are feasible.",
      "canonical_proposition": "Regulators now request evaluation results that existing developer evaluations were never designed to supply.",
      "attribution_text": "A Belief within skeptic discourse that regulatory demands for pre-release evaluation results have outrun the measurement tools developers have, because current evaluations were built for research rather than for approval decisions. Encompasses: pre-release evaluation requests, evaluation design limits, licensing evidence gaps.",
      "taxonomy_node_id": "skp-beliefs-006",
      "category": "Beliefs",
      "stance": "aligned",
      "verbatim": [
        "Regulators in several countries have begun to ask for evaluation results before a model is released.",
        "Developers answer that the evaluations they run today were never designed to support a licensing decision."
      ],
      "extraction_confidence": 0.85
    }

  Directional stance example — topically matched, propositionally OPPOSED (stance: strongly_opposed):
    {
      "point": "The document argues that mandatory opt-in consent for biometric data collection should be replaced by an opt-out default, contending that opt-in regimes impose compliance costs disproportionate to any demonstrated privacy benefit and suppress beneficial uses of the technology. It cites lower fraud-detection rates in opt-in jurisdictions as supporting evidence. This passage is topically matched to the skeptic node on biometric-privacy protection, but it argues the NEGATION of that node's proposition: the node holds that biometric collection ought to require affirmative opt-in consent, whereas the document advocates removing that requirement — hence strongly_opposed, not aligned, even though both concern the same skeptic-camp topic. The document acknowledges its opt-out default shifts the burden onto individuals to protect their own data.",
      "canonical_proposition": "Biometric data collection ought to default to opt-out rather than require affirmative opt-in consent.",
      "attribution_text": "A Desire within skeptic discourse that biometric data collection default to opt-out consent rather than affirmative opt-in, prioritizing technological utility and compliance-cost reduction over default privacy protection. Encompasses: opt-out consent defaults, biometric compliance cost, facial-recognition utility.",
      "taxonomy_node_id": "skp-desires-003",
      "category": "Desires",
      "stance": "strongly_opposed",
      "verbatim": "Opt-in consent requirements for biometric systems impose costs far out of proportion to any demonstrated privacy benefit and should give way to an opt-out default.",
      "extraction_confidence": 0.90
    }
    Note: category is Desires because the ASSIGNED node (skp-desires-003) is a Desire —
    category tracks the node, not the stance. The document opposes that desire; it does
    not thereby change categories. This is the CATEGORY CONSISTENCY rule in action.
'@
        'pov-summary-system-claim-examples' = @'


  Examples:
    Wrong: "Participants rated roughly one-third of completed AI-assisted tasks
            as infeasible without artificial intelligence."
    Right: "An analysis of 769 task records from 56 participants developing
            Atria Dawn showed that participants rated 33.2% of completed
            AI-assisted tasks as infeasible without AI."
    Wrong: "The settlement provides approximately $3,000 in compensation for
            each of the estimated 500,000 books covered by the agreement."
    Right: "Anthropic's copyright settlement with authors provides approximately
            $3,000 in compensation for each of the estimated 500,000 books it
            covers."
'@
        'pov-summary-system-claim-json' = @'

EXAMPLE FACTUAL CLAIM:
    {
      "claim": "GPT-4 scored in the 90th percentile on the Uniform Bar Exam",
      "claim_label": "GPT-4 Bar Exam Performance",
      "doc_position": "supports",
      "temporal_scope": "current_state",
      "temporal_bound": "2023-03",
      "extraction_confidence": 0.98,
      "potential_conflict_id": null,
      "linked_taxonomy_nodes": ["saf-beliefs-014"]
    }
'@
        'pov-summary-system-temporal-examples' = @'

      "current_state" — describes how things are now (e.g., "GPT-4 can pass the bar exam")
      "predictive" — forecasts a future state (e.g., "AGI will arrive by 2030")
      "historical" — references a past event (e.g., "The 2023 executive order established...")
      "timeless" — a general principle not tied to a time period (e.g., "Larger models tend to be more capable")
'@
        'pov-summary-system-node-ids' = @'

    Use the exact node IDs (e.g. "acc-desires-001", "saf-beliefs-002", "skp-intentions-001").
'@
        'pov-summary-system-cross-camp-example' = @'
 For example, a
    critique of anthropomorphic AI framing may live in the skeptic taxonomy even if
    a safetyist is the one making the argument.
'@
        'pov-summary-system-stance-example' = @'

         A skeptic-camp source arguing against a skeptic node's claim is opposed, not
         aligned.
'@
        'pov-summary-system-vocabulary-terms' = @'

    (e.g., "governance_adaptive", "capabilities_scaling")
'@
        'pov-summary-system-near-miss-examples' = @'

  NEAR-MISS (do NOT add as unmapped — map to existing node instead):
    Example 1: Document discusses "algorithmic accountability frameworks"
      → Node "saf-desires-012: Ensuring Algorithmic Accountability" covers this.
      Different phrasing, same concept. Map to saf-desires-012.
    Example 2: Document discusses "risks of AI systems pursuing instrumental goals"
      → Node "saf-beliefs-003: Inherent Power-Seeking Behavior" covers this.
      The document uses different terminology but describes the same phenomenon.
    Example 3: Document discusses "workers losing jobs to automation"
      → Node "acc-desires-008: Mitigating Automation Displacement" covers this.
      The concept exists under a different POV than initially expected (cross-POV match).

  GENUINE GAP (DO add as unmapped — concept truly absent from taxonomy):
    Example 1: Document discusses "regulatory sandboxes for frontier AI testing"
      → No node covers the specific mechanism of regulatory sandboxes. Related nodes
      exist for regulation generally, but this specific policy instrument is absent.
    Example 2: Document discusses "AI-generated disinformation in democratic elections"
      → Nodes cover disinformation broadly, but the specific intersection with
      electoral integrity and democratic processes has no dedicated node.
'@
        'pov-summary-chunk-system-edge-cases' = @'

  Edge cases:
    - "AI will cause mass unemployment" → Beliefs (empirical prediction)
    - "We must prevent AI-caused unemployment" → Desires (normative)
    - "Universal basic income can mitigate AI displacement" → Intentions (policy)
'@
        'pov-summary-chunk-system-precedence-examples' = @'


  Example applying precedence:
    "Regulation should be triggered by demonstrated harm"
    Surface cue "should" → Desires?
    But it specifies a mechanism (harm-triggered regulation) → Intentions ✓

    "AI systems should be safe"
    "Should" + no mechanism → Desires ✓

    "Open-source models will reduce monopolistic control"
    Empirical prediction → Beliefs ✓
'@
        'pov-summary-chunk-system-empty-cell-example' = @'

      "empty_cells": [
        {"camp": "accelerationist", "category": "Intentions",
         "reason": "This section contains no accelerationist policy proposals
         or strategic arguments."}
      ]
'@
        'pov-summary-chunk-system-claim-examples' = @'


    Examples:
      Wrong: "Participants rated roughly one-third of completed AI-assisted tasks
              as infeasible without artificial intelligence."
      Right: "An analysis of 769 task records from 56 participants developing
              Atria Dawn showed that participants rated 33.2% of completed
              AI-assisted tasks as infeasible without AI."
      Wrong: "The settlement provides approximately $3,000 in compensation for
              each of the estimated 500,000 books covered by the agreement."
      Right: "Anthropic's copyright settlement with authors provides approximately
              $3,000 in compensation for each of the estimated 500,000 books it
              covers."
'@
        'pov-summary-chunk-system-label-examples' = @'

      • Desires: present participle targeting an ideal state (e.g., "Mitigating Automation Displacement", "Ensuring Algorithmic Accountability", "Democratizing AI Access")
      • Beliefs: noun phrase denoting a phenomenon, principle, or empirical claim (e.g., "Inherent Power-Seeking Behavior", "Cognitive Atrophy from AI Reliance")
      • Intentions: present participle denoting strategic action or policy posture (e.g., "Mandating Algorithmic Audits", "Prioritizing Interpretability Research")
'@
        'pov-summary-chunk-system-label-style-examples' = @'

        GOOD: "Mitigating Workforce Displacement Risk", "Inherent Power-Seeking Behavior"
        BAD:  "Innovation-Diffusion Lag", "Denial-of-Governance Attacks"
'@
        'pov-summary-chunk-system-fidelity-examples' = @'

    • Qualifying conditions — "in complex architectures", "when evidence emerges",
      "for high-risk AI systems" must appear in the paraphrase, not be dropped.
    • Enumerated items — if the verbatim lists three items, sentence 1 must
      include all three. Do NOT drop items from a list.
    • Hedging language — "could result in" stays "could result in", NOT "leads to".
      "May be overlooked" stays "may be", NOT "is often". Preserve the original
      degree of certainty.
    • Scope boundaries — "high-risk AI systems" stays scoped, NOT broadened to
      "AI systems". "Large-scale AI" does NOT become "training models".
'@
        'pov-summary-chunk-system-proposition-examples' = @'


    Examples:
      Source: "In the EU, the Digital Services Act (DSA) requires major platforms to
               conduct and publish annual systemic risk assessments ... [and] to adopt
               reasonable, proportionate and effective mitigation measures."
      canonical_proposition: "Major online platforms ought to conduct annual systemic
               risk assessments and adopt proportionate mitigation measures."

      Source: "... a big study out of China ... kids using A.I. had increases on their
               homework scores, and then when they had to test outside of that
               context, their test scores began falling."
      canonical_proposition: "Students who use AI for homework score worse on tests
               taken without it."

      Source: welfare and justice systems "in the Netherlands, the UK, and
               Australia" used biased algorithmic decision-making that wrongly
               accused thousands of people of benefit fraud.
      canonical_proposition: "Algorithmic bias and automated decision systems cause
               documented, severe present harms to vulnerable populations across
               welfare and justice systems."

      Earlier in the debate: "We propose a mandatory attestation of how the system
               processes personal data."
      Later turn: "The attestation should cover everything the system processes,
               bystanders included."
      canonical_proposition: "A mandatory attestation of personal-data processing
               ought to cover all data the system processes, including bystanders'."
'@
        'pov-summary-chunk-system-mechanism-discriminator' = @'


  Key discriminator: "requiring Meta to maintain private-by-default settings" → product_mandate
  (a court-ordered product design requirement, not a new governance body or post-hoc investigation).
  "Creating an independent NTSB-style board" → governance_body (the BODY, not a specific investigation).
'@
        'pov-summary-chunk-system-node-ids' = @'

    Use the exact node IDs (e.g. "acc-desires-001", "saf-beliefs-002", "skp-intentions-001").
'@
        'pov-summary-schema-claim-label-example' = ', e.g. ''AGI Timeline Estimates'''
        'pov-summary-schema-concept-label-example' = ', e.g. ''Companies End Up Controlling Their Regulators'''
        'pov-summary-schema-situation-label-example' = ', e.g. ''The Writing-Thinking Gap'''
        'pov-summary-schema-vocabulary-terms' = ', e.g. ''governance_adaptive'', ''capabilities_scaling'''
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
        'metadata-extraction-concerns' = @'
 or, for safetyist/skeptic, focuses on their
  concerns even critically
'@
        'metadata-extraction-tagging' = @'
 — a dry policy report that concludes by recommending rapid AI
  investment for competitive advantage is still accelerationist advocacy, and a document that
  extensively critiques accelerationist claims without endorsing them is not
'@
        'metadata-extraction-topic-tags' = @'
 (e.g. "alignment", "labor-displacement", "agi-timelines")
'@
        'metadata-extraction-output' = @'
EXAMPLE OUTPUT (for a hypothetical document about EU AI regulation):
{
  "title": "The EU AI Act: Balancing Innovation and Safety in Practice",
  "authors": ["Maria Chen", "Thomas Berg"],
  "date_published": "2026-01-15",
  "pov_tags": ["safetyist", "skeptic", "situations"],
  "topic_tags": ["eu-policy", "regulation", "risk-classification", "compliance", "innovation"],
  "one_liner": "Analyzes how the EU AI Act's risk-based framework affects both safety oversight and startup competitiveness."
}
'@
        'situation-candidates-contradiction' = @'
 (e.g., "regulation is essential" vs. "regulation is harmful")
'@
        'situation-candidates-debate-label' = @'
 (e.g., "AI Regulation Debate")
'@
        'situation-candidates-confidence-high' = @'
 Example: "safety" means different things to each camp.
'@
        'situation-candidates-confidence-mid' = @'

       Example: accelerationists and safetyists both discuss compute scaling but
       draw opposite conclusions about its implications.
'@
        'situation-candidates-definitional' = @'
 (e.g., "safety" means
       different things to accelerationists vs. safetyists)
'@
        'situation-candidates-interpretive' = @'

       (e.g., all agree AI is powerful, but disagree on whether that's cause for optimism or
       alarm)
'@
        'situation-candidates-structural' = @'
 (e.g., accelerationists frame AI risk as a coordination problem,
       skeptics frame it as a power imbalance)
'@
        'policy-actions-target' = @'
 (frontier models, all AI systems, specific sectors, companies above a threshold, etc.)
'@
        'policy-actions-examples' = @'
 These are:
   - "Require annual third-party safety audits for AI systems used in hiring"
   - "Fund public compute infrastructure for academic AI research"
   - "Mandate disclosure of training data sources for models above 10B parameters"
'@
        'policy-actions-reuse' = @'
 Examples of matches:
   - "Fund retraining programs for workers vulnerable to AI" = "Fund reskilling programs for workers affected by AI"
   - "Require algorithmic audits for hiring AI" = "Mandate third-party audits for AI in hiring"
   - "Establish international AI safety body" = "Create global AI safety oversight organization"
'@
        'fol-clause-classify' = @'
 ("Accelerationist proposes that P")
'@
        'hierarchy-proposal-schema' = @'
{
  "pov": "accelerationist",
  "category": "Intentions",
  "parents": [
    {
      "promoted_from": null,
      "label": "Open-Source AI as a Safety Strategy",
      "description": "An Intention position within accelerationist discourse that advocates open-source development as both a safety mechanism and a democratization strategy.\nEncompasses: arguments that transparency improves safety, legal protections for open models, community-driven AI development.\nExcludes: closed-source safety testing, market competition arguments.",
      "children": [
        {
          "node_id": "acc-intentions-002",
          "relationship": "is_a",
          "rationale": "Argues open-source is specifically safer — a kind of open-source advocacy focused on the safety angle."
        },
        {
          "node_id": "acc-intentions-021",
          "relationship": "specializes",
          "rationale": "Proposes letting many AI variants flourish — a specific implementation of the open-source philosophy."
        }
      ]
    },
    {
      "promoted_from": "acc-intentions-012",
      "label": null,
      "description": null,
      "children": [
        {
          "node_id": "acc-intentions-031",
          "relationship": "is_a",
          "rationale": "New tech lowering prices is a specific instance of market-driven progress."
        }
      ]
    }
  ],
  "outliers": [
    {
      "node_id": "acc-intentions-028",
      "reason": "Unique abstract concept (Ladder of Generality) with no thematic neighbors in this category."
    }
  ]
}
'@
        'topic-frequency-label-schema' = @'
{
  "accelerationist_0": {
    "topic_label": "Labor Market Transformation",
    "topic_summary": "Covers job displacement statistics, automation benefits, and workforce evolution across multiple sectors."
  },
  "accelerationist_1": {
    "topic_label": "Open Source Innovation",
    "topic_summary": "Discusses the role of open-source AI in democratizing access and accelerating research progress."
  },
  "safetyist_0": {
    "topic_label": "Alignment and Control",
    "topic_summary": "Addresses technical challenges of ensuring AI systems remain aligned with human values and under human control."
  }
}
'@
        # t/3395: the AI topic keeps these passages as they were; other topics get the text in the prompt file.
        'pov-summary-system-camp-bridging' = @'
      BANNED CONSTRUCTION — camp bridging: do not write the point as a claim
      ABOUT the camp's relationship to the document's content. This includes,
      but is not limited to:
        "From an <camp> perspective, this …"
        "This aligns with / supports the <camp> goal of …"
        "<Camp>s would support/endorse/reject this because …"
        "This is relevant to <camp> because …"
      These are all the same move — translating a topic into a camp's language
      instead of quoting what the document itself asserts. A point for an
      untagged camp must be phrased exactly as you would phrase it for a tagged
      camp: as something the document says, not as something a camp would say
      about the document. If you cannot state the point without naming the camp
      inside the point's own text, the document does not actually make that
      point for that camp — leave the cell empty instead.
'@
        'pov-summary-system-depth-length' = @'
  Each key_point "point" field must be 3-6 sentences that do ALL of the following:
'@
        'pov-summary-system-depth-lens' = @'
    (3) Connect to the POV lens: why does this matter from an accelerationist /
        safetyist / skeptic perspective? What implications does it have for that
        camp's goals or concerns?
    (4) Note any caveats, limitations, or tensions the document itself acknowledges.
'@
        'pov-summary-system-reading' = @'
    Sentences 2-4 add POV interpretation, implications, and caveats as before —
    these are NOT constrained by the verbatim.
'@
        'pov-summary-chunk-system-reading' = @'
  Sentences 2-4 add POV interpretation, implications, and caveats as before —
  these are NOT constrained by the verbatim.
'@
        'pov-summary-chunk-system-mechanism-vocabulary' = @'
  Vocabulary:
    product_mandate        — platform design requirements imposed by regulatory/judicial action
    incident_investigation — post-hoc forensic review of AI failures by an independent body
    liability_regime       — legal accountability and damages frameworks for AI-caused harms
    disclosure_requirement — transparency, audit, or reporting mandates
    capability_prohibition — banning or restricting specific AI capabilities or applications
    governance_body        — creation of institutional oversight bodies or regulatory agencies
    market_mechanism       — economic incentives, taxes, subsidies, or market-structure interventions
    research_investment    — directing funding or capacity toward scientific inquiry
    standard_setting       — technical benchmarks, certification frameworks, or interoperability standards
    deployment_restriction — conditions on when, where, or for whom AI may be deployed
    other                  — note the mechanism type in the point field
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
    # t/3393: a topic without worked examples left one warning per empty slot, dozens a document. They become one line for the template;
    # the renderer itself is unchanged, because lib/topic/promptRender.ts matches it warning for warning.
    $Empty = [System.Collections.Generic.List[string]]::new()
    $Out = $null
    # Redirected rather than collected with -WarningVariable: a warning passed on from there reached the caller's variable twice.
    & {
        $WarningPreference = 'Continue'
        RosettaStone\Expand-RSTopicPrompt @Params
    } 3>&1 | ForEach-Object {
        if ($_ -isnot [System.Management.Automation.WarningRecord]) { $Out = $_ }
        elseif ($_.Message -match ': \{\{(?<slot>[^}]+)\}\} has no value for this topic; rendered empty\.$') { $Empty.Add($Matches.slot) }
        else { Write-Warning $_.Message }
    }
    if ($Empty.Count) {
        Write-Warning "Expand-RSPromptTemplate$(if ($PromptName) { " ($PromptName)" }): $($Empty.Count) slot(s) have no value for this topic and were rendered empty: $($Empty -join ', ')."
    }
    $Out
}
