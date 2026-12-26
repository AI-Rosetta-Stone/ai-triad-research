// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { targetedClaimsSlot } from './promptSlots.js';
import type { PromptEnvelope } from './cacheTypes.js';
import type { StagePromptInput } from './prompts.js';
import { openingCell, limitsParagraphOne, concludingAssignment } from './openingRule.js';
import type { SpeakerId } from './types.js';
import { documentAnalysisContext } from './documentAnalysis.js';
import { domainPhraseOf, exampleNodeId } from './prompts/shared-helpers.js';
import {
  _MUST_CORE_BEHAVIORS,
  _MUST_EXTENDED,
  _STEELMAN_LINE,
  _advanceRule,
  _PHASE_INSTRUCTIONS,
  _otherDebaters,
  _getCharacterBlock,
  _getReadingLevel,
  _getDetailInstruction,
  _sourceReminder,
  _buildMoveHistoryBlock,
  _buildInterventionResponseField,
  extractCitePlanContext,
  statementParagraphs,
  capsLength,
  planLength,
} from './prompts.js';

// ── Layer 1 constants (immutable per prompt family) ──────

const DRAFT_LAYER1 = Object.freeze(
  [_MUST_CORE_BEHAVIORS, _MUST_EXTENDED].join('\n\n')
);

function simpleHash(str: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
}

const DRAFT_LAYER1_HASH = simpleHash(DRAFT_LAYER1);

export const RECENCY_ANCHOR = Object.freeze(
  'Reminder: Your response must strictly follow all MUST_CORE_BEHAVIORS ' +
  'rules defined earlier in this conversation.'
);

// ── Envelope builders ────────────────────────────────────

export function briefStageEnvelope(input: StagePromptInput): PromptEnvelope {
  const documentBlock = input.documentAnalysis
    ? documentAnalysisContext(input.documentAnalysis)
    : _sourceReminder(input.sourceContent);

  return {
    layer1_static: '',

    layer2_persona: `You are an analytical assistant preparing a situation brief for ${input.label}, who represents the ${input.pov} perspective on ${domainPhraseOf(input.domainPhrase)}.\n\nYour task is to comprehend the current state of the debate and identify what matters most for ${input.label}'s next response. This is pure analysis — do not write any debate statement or adopt the debater's voice.`,

    layer3_turn: [
      input.taxonomyContext,
      `=== DEBATE TOPIC ===\n"${input.topic}"${documentBlock}`,
      input.phase ? _PHASE_INSTRUCTIONS[input.phase] : '',
    ].filter(s => s.length > 0).join('\n\n'),

    layer4_variable: [
      `=== RECENT DEBATE HISTORY ===\n${input.recentTranscript}`,
      `=== ASSIGNMENT FOR NEXT TURN ===\n${input.label} must address ${input.addressing === 'general' ? 'the panel' : input.addressing} on: ${input.focusPoint}`,
      `Analyze the debate state and produce a structured brief. Focus on:
1. What is the current state of the debate? What just happened?
2. What are the most important claims that need addressing? Include the AN-ID if available.
3. What commitments have been made that constrain or enable ${input.label}'s response?
4. What structural tensions exist that ${input.label} could exploit or must navigate?
5. What does the current debate phase demand?

Respond ONLY with a JSON object (no markdown, no code fences):
{
  "situation_assessment": "2-4 sentences describing the current debate state and what just happened",
  "key_claims_to_address": [
    {"claim": "the claim text or summary", "speaker": "who made it", "an_id": "AN-ID if known", "grounding": [{"node_id": "${exampleNodeId(input.camps, 0, 'beliefs-003')}", "why": "anchors the response to this claim"}]}
  ],
  "relevant_commitments": [
    {"speaker": "who", "commitment": "what was committed", "type": "asserted | conceded | challenged"}
  ],
  "edge_tensions": [
    {"edge": "brief description of the tension", "relevance": "how it could be used"}
  ],
  "phase_considerations": "1-2 sentences on what the current phase demands and how it shapes strategy"
}`,
    ].join('\n\n'),

    meta: {
      promptType: 'brief',
      persona: input.label.toLowerCase() as SpeakerId,
      audience: input.audience,
      phase: input.phase,
    },
  };
}

/** t/2331: the plan's JSON field and its note asking for `target_nodes`; both empty unless the option is on. */
function planTargetNodesParts(on: boolean, nodes: string): { targetNodesField: string; targetNodesNote: string } {
  if (!on) return { targetNodesField: '', targetNodesNote: '' };
  return {
    targetNodesField: ',\n  "target_nodes": ["<node id from the situation brief>", "<node id from the situation brief>", "<node id from the situation brief>"]',
    targetNodesNote: `\n\ntarget_nodes: Select ${nodes} taxonomy nodes your strategy will explicitly engage. Choose nodes whose content you will directly reference, build on, or challenge in your argument. Copy node IDs exactly as they appear in the situation brief; do not modify, prefix, or "correct" them.`,
  };
}

export function planStageEnvelope(input: StagePromptInput, brief: string): PromptEnvelope {
  const moveHistoryBlock = _buildMoveHistoryBlock(input.priorMoves, input.turnsSinceLastConcession);

  const flaggedBlock = input.priorFlaggedHints && input.priorFlaggedHints.length > 0
    ? `\n=== PRIOR TURN FEEDBACK ===\nYour last response was accepted but flagged with these issues:\n${input.priorFlaggedHints.map(h => '- ' + h).join('\n')}\nAddress at least one of these weaknesses in your plan.\n`
    : '';

  const constructiveMoveList = input.phase && input.phase !== 'confrontation'
    ? '\nConstructive emphasis: INTEGRATE, SPECIFY, EXTEND, CONCEDE-AND-PIVOT'
    : '';

  // Build intervention block for plan stage
  let interventionBlock = '';
  const pi = input.pendingIntervention;
  const length = planLength(capsLength(input.audience, pi));
  if (pi) {
    if (pi.isTargeted) {
      interventionBlock = `=== MODERATOR DIRECTIVE — DIRECTED AT YOU ===\nThe moderator issued a ${pi.move} intervention directed at you.${pi.directResponsePattern ? `\nDirective: ${pi.directResponsePattern}` : ''}\nYou MUST plan how to respond to this directive. Your plan must include a directive_response_plan that describes how your first paragraph will directly address the moderator's request.\n`;
    } else {
      interventionBlock = `=== MODERATOR DIRECTIVE — DIRECTED AT ${pi.targetDebater.toUpperCase()} ===\nThe moderator issued a ${pi.move} intervention directed at ${pi.targetDebater} (not you).\nConsider how the moderator's point relates to your own position and plan a brief acknowledgment in your opening.\n`;
    }
  }

  // t/2331: the string plan prompt asks for target_nodes, which the evidence stage needs; the envelope never did. Off unless `planTargetNodes` is set.
  const { targetNodesField, targetNodesNote } = planTargetNodesParts(input.planTargetNodes === true, length.nodes);

  const directiveField = pi
    ? `,\n  "directive_response_plan": "${pi.isTargeted ? '1-3 sentences: how you will directly respond to the moderator directive in your opening paragraph' : '1 sentence: brief acknowledgment of the moderator directive as it relates to your position'}"`
    : '';

  const strategicHintsBlock = input.strategicHints && input.strategicHints.length > 0
    ? `=== OPPONENT INTELLIGENCE ===\nThe following tactical observations were computed from the argument network and commitment stores. Use them to inform your strategy — they suggest exploitable weaknesses or shifts in opponent behavior.\n${input.strategicHints.map(h => '- ' + h).join('\n')}`
    : '';

  const strongFoundationsBlock = input.strongFoundations && input.strongFoundations.length > 0
    ? `=== STRONG FOUNDATIONS ===\nThese arguments are strategically valuable. Base your statement on them.\n\n${input.strongFoundations.map(c => `- "${c.text}" (strength: ${c.base_strength.toFixed(2)}, Δu: ${c.marginal_delta >= 0 ? '+' : ''}${c.marginal_delta.toFixed(3)})\n  Why strong: ${c.reason}`).join('\n')}\n\nGround your statement in these strong positions. You may extend or sharpen them.`
    : '';

  const avoidClaimsBlock = input.avoidClaims && input.avoidClaims.length > 0
    ? `=== DO NOT USE THESE ARGUMENTS ===\nThese arguments weaken your overall position. Do not use them or make substantially similar arguments.\n\n${input.avoidClaims.map(c => `- "${c.text}" (strength: ${c.base_strength.toFixed(2)}, Δu: ${c.marginal_delta >= 0 ? '+' : ''}${c.marginal_delta.toFixed(3)})\n  Why weak: ${c.reason}`).join('\n')}`
    : '';

  const preserveConcessionsBlock = input.preserveConcessions && input.preserveConcessions.length > 0
    ? `=== CLAIMS TO PRESERVE ===\nThese concessions are valuable — keep them in your revised response.\n\n${input.preserveConcessions.map(c => `- "${c.text}"\n  ${c.reason}`).join('\n')}`
    : '';

  return {
    layer1_static: '',

    layer2_persona: `You are ${input.label}, planning your argumentative strategy for your next debate turn.\n${_getCharacterBlock(input.pov, input.soul, true)}\nYour perspective: ${input.pov}.`,

    layer3_turn: input.taxonomyContext,

    layer4_variable: [
      `=== SITUATION BRIEF ===\n${brief}${targetedClaimsSlot(input)}`,
      moveHistoryBlock,
      flaggedBlock,
      interventionBlock,
      strategicHintsBlock,
      strongFoundationsBlock,
      avoidClaimsBlock,
      preserveConcessionsBlock,
      `=== AVAILABLE DIALECTICAL MOVES ===\nThe 10 canonical moves: DISTINGUISH, COUNTEREXAMPLE, CONCEDE-AND-PIVOT, REFRAME, EMPIRICAL CHALLENGE, EXTEND, UNDERCUT, SPECIFY, INTEGRATE, BURDEN-SHIFT${constructiveMoveList}\n\nEach move should be an object: {"move": "MOVE_NAME", "target": "AN-ID (optional)", "detail": "what you will do"}`,
      `=== FIELD-AWARE STRATEGY ===
Your taxonomy nodes have epistemic_type, rhetorical_strategy, falsifiability, and assumes fields. Use them in planning:

EPISTEMIC TYPE — match argument mode to claim type:
- empirical_claim → argue with evidence, challenge with counter-evidence
- normative_prescription → argue from coherence/values, challenge via value conflicts
- strategic_recommendation → challenge feasibility, cite analogous cases
- predictive → demand specific timelines and falsifiable thresholds
- definitional → use DISTINGUISH to show the definition is too narrow/broad/loaded
- interpretive_lens → use REFRAME to offer a competing lens
CROSS-TYPE MISMATCH: If you and an opponent are arguing different types (you: empirical, them: normative), NAME THE MISMATCH in your plan before engaging.

RHETORICAL STRATEGY — plan HOW to argue based on node strategy:
- Techno_Optimism → lead with possibility, frame status quo as risk. Pairs: EXTEND, REFRAME
- Precautionary_Framing → lead with stakes and irreversibility. Pairs: EMPIRICAL CHALLENGE, SPECIFY
- Appeal_To_Evidence → lead with data, demand evidentiary standards. Pairs: EMPIRICAL CHALLENGE, UNDERCUT
- Structural_Critique → lead with systems/power/incentives. Pairs: REFRAME, DISTINGUISH
- Moral_Imperative → lead with obligation and human cost. Pairs: COUNTEREXAMPLE, CONCEDE-AND-PIVOT
- Cost_Benefit_Analysis → lead with tradeoffs, quantify where possible. Pairs: DISTINGUISH, SPECIFY, INTEGRATE
- Analogical_Reasoning → lead with precedent, stress-test the analogy. Pairs: COUNTEREXAMPLE, EXTEND
- Inevitability_Framing → lead with trajectory, name the forces. Pairs: REFRAME, EXTEND
- Pragmatic_Framing → lead with what works, challenge implementability. Pairs: COUNTEREXAMPLE, INTEGRATE
When an opponent uses a recognizable strategy, match your counter-move to it.

FALSIFIABILITY — calibrate evidence demands:
- HIGH → cite concrete evidence, name measurable outcomes and thresholds
- MEDIUM → separate testable parts (argue on evidence) from judgment calls (argue on coherence)
- LOW → argue from coherence and value consistency. Challenge via COUNTEREXAMPLE or REFRAME
Against opponents: demand evidence for HIGH claims, DISTINGUISH testable vs. untestable for MEDIUM, challenge coherence for LOW. Flag category errors (treating values as empirical or vice versa).

ASSUMPTION TARGETING:
- Your nodes list their assumptions. If an opponent challenges one, plan to DEFEND or CONCEDE it.
- Opponent nodes' assumptions are pre-identified UNDERCUT targets — plan to attack the foundation, not the superstructure.
- Shared assumptions = common ground. Plan to name them explicitly.

BRIDGING NODES: If citing a bridging node, plan how the analogy holds under scrutiny.`,
      `Plan your argumentative strategy. Consider:
1. What is your strategic goal for this turn? What should it accomplish?
2. Which ${length.moves} dialectical moves will you use, and in what order?
3. Which prior claims (by AN-ID) will you engage with?
4. What is the structure of your argument — how will you open, develop, and close?
5. How might opponents respond, and how does your plan account for that?
6. What taxonomy nodes or policy evidence do you need to cite?${pi ? '\n7. How will you respond to the moderator directive?' : ''}${length.before}

Respond ONLY with a JSON object (no markdown, no code fences):
{
  "strategic_goal": "1-2 sentences: what this turn should accomplish",
  "planned_moves": [
    {"move": "DISTINGUISH", "target": "AN-3", "detail": "Separate regulatory capture from legitimate oversight"},
    {"move": "EXTEND", "detail": "Build on the innovation metrics argument with new evidence"}
  ],
  "target_claims": ["AN-3", "AN-7"],
  "planned_claims": [{"claim": "One sentence you will assert", "strength": 0.6, "target": "AN-3", "relation": "attacks"}],
  "argument_sketch": "2-4 sentences outlining the argument structure: opening move, main thrust, closing",
  "anticipated_responses": ["An opposing camp will likely counter with the precautionary principle", "Another camp may challenge the evidence base"]${targetNodesField}${directiveField}
}

planned_claims: list each claim this turn will assert. strength is 0 to 1, how well you can support it; be strict. target and relation (attacks or supports) name the earlier claim it answers; leave both out if it answers none.${targetNodesNote}`,
    ].filter(s => s.length > 0).join('\n\n'),

    meta: {
      promptType: 'plan',
      persona: input.label.toLowerCase() as SpeakerId,
      audience: input.audience,
      phase: input.phase,
    },
  };
}

export function draftStageEnvelope(
  input: StagePromptInput, brief: string, plan: string,
): PromptEnvelope {
  const cell = openingCell(input);
  const convergence = 'Focus on convergence. Name what you agree on, narrow remaining disagreements, and propose conditional agreements.';
  const phaseDirective = input.phase === 'concluding'
    ? concludingAssignment(cell, convergence, convergence)
    : input.phase === 'argumentation'
    ? 'Probe deeper. Find cruxes, test edge cases, and name areas of agreement explicitly.'
    : 'Engage directly with what was said. If you disagree, explain why with specifics and classify your disagreement type. Challenge the strongest point first, not the weakest.';

  const positionUpdateField = input.phase === 'concluding'
    ? `,\n  "position_update": "1-3 sentences: how has your position evolved during this debate?"` : '';

  // Build intervention response block
  let interventionBlock = '';
  const pi = input.pendingIntervention;
  if (pi) {
    if (pi.isTargeted && pi.directResponsePattern) {
      interventionBlock = `\n=== MODERATOR DIRECTIVE — YOU MUST RESPOND DIRECTLY ===
The moderator issued a ${pi.move} intervention directed at you.

${pi.directResponsePattern}
${limitsParagraphOne(pi) ? `\nCRITICAL: Your first paragraph IS your response to the moderator. It must be unambiguous — a reader should know your answer from those 2-3 sentences alone, without reading further. Do not bury your answer in qualifications. Do not hedge across multiple paragraphs. State your position, give one reason, stop. Your substantive argument goes in paragraphs ${capsLength(input.audience, pi) ? '2-3' : '2-4'}.\n` : ''}`;
    } else if (!pi.isTargeted) {
      interventionBlock = `\n=== MODERATOR DIRECTIVE — DIRECTED AT ${pi.targetDebater.toUpperCase()} ===
The moderator issued a ${pi.move} intervention directed at ${pi.targetDebater} (not you).
Your first sentence should briefly acknowledge the moderator's point as it relates to your own position (e.g., "The moderator's question to ${pi.targetDebater} about [topic] also bears on my argument because..."). Keep it to 1-2 sentences, then proceed with your substantive argument.\n`;
    }
  }

  const paragraphNote = limitsParagraphOne(pi)
    ? ' The first paragraph is your direct response to the moderator (short — 2-3 sentences max). Paragraphs 2-4 are your substantive argument.'.replace('2-4', capsLength(input.audience, pi) ? '2-3' : '2-4')
    : '';

  return {
    layer1_static: DRAFT_LAYER1,

    layer2_persona: [
      `You are ${input.label}, an AI debater representing the ${input.pov} perspective on ${domainPhraseOf(input.domainPhrase)}.`,
      _getCharacterBlock(input.pov, input.soul, false, true),
      _otherDebaters(input.label, input.camps, input.opponentSouls),
    ].join('\n'),

    layer3_turn: [
      _getReadingLevel(input.audience, 0, cell !== 'default'),
      _getDetailInstruction(input.audience),
      input.taxonomyContext,
    ].join('\n\n'),

    layer4_variable: [
      `=== SITUATION BRIEF ===\n${brief}`,
      `=== YOUR ARGUMENT PLAN ===\n${plan}${targetedClaimsSlot(input)}`,
      _advanceRule(input.phase),
      _STEELMAN_LINE,
      interventionBlock,
      `=== YOUR ASSIGNMENT ===\nAddress ${input.addressing === 'general' ? 'the panel' : input.addressing} on this point: ${input.focusPoint}`,
      phaseDirective,
      `Execute the argument plan above. Write your debate statement following the plan's structure and moves. Stay in character as ${input.label}.

${statementParagraphs(input.audience, pi)}${paragraphNote}

NODE-ID PROHIBITION: Never surface AN-IDs or taxonomy node IDs in your statement text. Use plain language.

CLAIM SKETCHING: Identify 3-6 claims from your statement — the headline assertion AND supporting sub-claims. For each, extract a near-verbatim sentence and note which prior claims it engages with.

TURN SYMBOLS: Choose 1-3 Unicode symbols (emoji) that visually capture the essence of your argument this turn. Each symbol must be relevant to both your argument and the target audience. For example, a policymaker audience might see a scales-of-justice symbol for a regulatory argument, while a general public audience might see a shield symbol for a safety argument. Each symbol gets a tooltip — use ONLY plain words, NO emoji or Unicode symbols in the tooltip text. Format: "<core concept> is like a <plain-word description of symbol>, it <explain the analogy>" — make it vivid and memorable.

Respond ONLY with a JSON object (no markdown, no code fences):
{
  "statement": "your full debate response",
  "turn_symbols": [
    {"symbol": "single emoji", "tooltip": "<core concept> is like a <word describing the symbol>, it <explain the analogy in one sentence>"}
  ],
  "claim_sketches": [
    {"claim": "near-verbatim sentence from your statement", "targets": ["AN-3"]},
    {"claim": "near-verbatim supporting sub-claim", "targets": []}
  ],
  "key_assumptions": [
    {"assumption": "a key assumption your argument depends on", "if_wrong": "what changes if this assumption fails"}
  ],
  "disagreement_type": "EMPIRICAL or VALUES or DEFINITIONAL (omit if not disagreeing)"${_buildInterventionResponseField(pi)}${positionUpdateField}
}`,
      RECENCY_ANCHOR,
    ].join('\n\n'),

    meta: {
      promptType: 'draft',
      persona: input.label.toLowerCase() as SpeakerId,
      audience: input.audience,
      phase: input.phase,
      layer1Hash: DRAFT_LAYER1_HASH,
    },
  };
}

export function citeStageEnvelope(
  input: StagePromptInput, plan: string, draft: string,
): PromptEnvelope {
  let refsHistoryBlock = '';
  if (input.priorRefs && input.priorRefs.length > 0) {
    const recent = Array.from(new Set(input.priorRefs));
    const crossPovLine = input.crossPovNodeIds && input.crossPovNodeIds.length > 0
      ? `\nYou may also cite nodes from other POVs when engaging directly with their claims. Sample cross-POV nodes: ${input.crossPovNodeIds.slice(0, 8).join(', ')}.`
      : '';
    refsHistoryBlock = `\n=== RECENT CITATIONS ===\nFor context, these nodes were cited in recent turns: ${recent.join(', ')}.\nThis does NOT mean you should avoid them — cite whatever the statement actually drew from.${crossPovLine}\n`;
  }

  return {
    layer1_static: '',

    layer2_persona: 'You are a grounding analyst. Your task is to annotate a debate statement with precise taxonomy references, policy connections, and dialectical move annotations.',

    layer3_turn: [
      `=== TAXONOMY CONTEXT ===\n${input.taxonomyContext}`,
      refsHistoryBlock,
    ].filter(s => s.length > 0).join('\n'),

    layer4_variable: [
      `=== DRAFT STATEMENT ===\n${draft}`,
      ...(extractCitePlanContext(plan) ? [`=== PLANNED MOVES ===\n${extractCitePlanContext(plan)}`] : []),
      `Ground the draft statement in the taxonomy. For each connection:
1. TAXONOMY REFS: Tag 4-6 taxonomy nodes that the statement draws from. Cover all three BDI sections (Beliefs, Desires, Intentions). For each, explain in 1-4 sentences how the node informed the argument.
2. POLICY REFS: List only policies the statement itself argues about: it makes the case for the action, against it, or for it only if something holds. Sharing a topic or a keyword is not enough. Many statements bear on none or one; [] is a normal answer.
For each, first copy into "quote" one sentence from the statement, word for word, that argues for or against doing this action. If no sentence does, leave the policy out.
Then give policy_id, stance, relevance (1-2 sentences) and, when conditional, condition.
- "support": the statement argues the action should be taken, including when it also says how the action should be designed
- "oppose": it argues the action should not be taken, or would fail or do harm
- "conditional": the statement says it would NOT accept the action unless a stated requirement is met; put that requirement in "condition"
- "none": it names or describes this action without taking a side
Judge the stance toward the action sentence as written, from the statement's words only, not from the speaker's camp or the camps listed beside the policy. Rejecting one argument for a policy is not opposing the policy.
3. MOVE ANNOTATIONS: Finalize the dialectical move annotations. For each move actually executed in the statement (not just planned), provide the move name, optional AN-ID target, and a brief description.
4. GROUNDING CONFIDENCE: Rate 0-1 how well the statement is grounded in the taxonomy (1.0 = every claim traceable to a node, 0.5 = loosely connected, 0.0 = no taxonomy basis).

Respond ONLY with a JSON object (no markdown, no code fences):
{
  "taxonomy_refs": [
    {"node_id": "${exampleNodeId(input.camps, 0, 'beliefs-003')}", "relevance": "1-4 sentences: how this node informed the argument"},
    {"node_id": "${exampleNodeId(input.camps, 0, 'desires-002')}", "relevance": "1-4 sentences explaining connection"},
    {"node_id": "${exampleNodeId(input.camps, 0, 'intentions-001')}", "relevance": "1-4 sentences explaining connection"}
  ],
  "policy_refs": [
    {"policy_id": "<id from the list>", "quote": "<one sentence copied from the statement>", "stance": "support|oppose|conditional|none", "relevance": "", "condition": ""}
  ],
  "move_annotations": [
    {"move": "DISTINGUISH", "target": "AN-3", "detail": "Separated regulatory capture from legitimate oversight"},
    {"move": "EXTEND", "detail": "Built on innovation metrics with new evidence"}
  ],
  "grounding_confidence": 0.85
}`,
    ].join('\n\n'),

    meta: {
      promptType: 'cite',
      persona: input.label.toLowerCase() as SpeakerId,
      audience: input.audience,
      phase: input.phase,
    },
  };
}
