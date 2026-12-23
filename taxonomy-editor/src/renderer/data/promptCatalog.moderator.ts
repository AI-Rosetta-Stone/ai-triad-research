// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2370: 'moderator' group catalog entries, moved verbatim out of promptCatalog.ts (split by PromptGroup).
import { CATALOG_CAMPS } from './promptCatalog.camps';
import { crossRespondSelectionPrompt, moderatorInterventionPrompt, moderatorSelectionPrompt, probingQuestionsPrompt } from '../prompts/debate';
import { narrativeVoicingPrompt } from '@lib/debate/prompts';
import type { PromptCatalogEntry } from './promptCatalog';

export const MODERATOR_CATALOG_ENTRIES: PromptCatalogEntry[] = [

  // === Moderator ===
  {
    id: 'debate-moderator-selection',
    title: 'Debate: Moderator Selection',
    description: 'The active moderator selects who speaks next, what they should address, and whether an intervention is warranted.',
    source: 'lib/debate/prompts.ts',
    template: moderatorSelectionPrompt(CATALOG_CAMPS, '{recent_transcript}', ['{debater_1}', '{debater_2}'], '{edge_context}', '{trigger_evaluation_context}'),
    group: 'moderator',
    purpose: 'Fires between every debate turn. The moderator analyzes the debate state, selects the next speaker/addressee/focus, checks for semantic drift, and optionally recommends an intervention (REDIRECT, PIN, PROBE, CHALLENGE, CLARIFY, etc.).',
    phase: 'response',
    applicableDataSources: ['argumentNetwork', 'establishedPoints', 'commitments', 'sourceDocument'],
  },
  {
    id: 'debate-moderator-intervention',
    title: 'Debate: Moderator Intervention',
    description: 'Composes the text of a moderator intervention after the selection stage recommends one.',
    source: 'lib/debate/prompts.ts',
    template: moderatorInterventionPrompt('CLARIFY' as never, 'repair' as never, '{target_debater}', '{trigger_reason}', '{source_claim}', '{recent_transcript}'),
    group: 'moderator',
    purpose: 'Fires when the engine validates an intervention recommendation. Composes move-specific text (e.g., PIN asks for yes/no, PROBE asks for evidence, CLARIFY asks for definition). Procedurally authoritative but not substantively evaluative.',
    applicableDataSources: ['argumentNetwork', 'sourceDocument'],
  },
  {
    id: 'debate-cross-selection',
    title: 'Debate: Cross-Respond Selection',
    description: 'Moderator analysis to pick which debater should respond next and about what point.',
    source: 'prompts/debate.ts',
    template: crossRespondSelectionPrompt('{recent_transcript}', ['{debater_1}', '{debater_2}']),
    group: 'moderator',
    purpose: 'Fires between debate turns to determine which debater should respond next and on what topic. Uses argument network and established points to find the most productive exchange to advance.',
    phase: 'cross-respond',
    applicableDataSources: ['argumentNetwork', 'establishedPoints'],
  },
  {
    id: 'debate-probing',
    title: 'Debate: Probing Questions',
    description: 'Generates 3-5 probing questions to advance a debate, targeting unstated assumptions or unexplored areas.',
    source: 'prompts/debate.ts',
    template: probingQuestionsPrompt(CATALOG_CAMPS, '{topic}', '{transcript}', ['{unreferenced_node}']),
    group: 'moderator',
    purpose: 'Fires on demand during a debate. Identifies unstated assumptions, unexplored taxonomy nodes, and weak spots in the argument to generate questions that push the debate into more productive territory.',
    applicableDataSources: ['taxonomyNodes', 'situationNodes', 'argumentNetwork'],
  },

  // === Opening narrative voicing (h3) ===
  {
    id: 'debate-narrative-voicing',
    title: 'Moderator: Opening Narrative Voicing',
    description: 'Before the openings, the moderator retells each camp\'s story (what it fears losing, what history it carries) without judgment.',
    source: 'lib/debate/prompts/narrative.ts',
    template: narrativeVoicingPrompt(CATALOG_CAMPS, '{topic}', [{ pov: '{pov}', label: '{label}', context: '{taxonomy_context}' }]),
    group: 'moderator',
    purpose: 'Fires once before the opening statements when "Moderator voices each camp\'s story" is on. The voicing is shown in the transcript, injected into each debater\'s opening brief and draft (where the debater affirms or amends its own camp\'s account), and embedded as each camp\'s drift reference. Hidden from the neutral evaluator and claim extraction.',
    phase: 'opening',
    applicableDataSources: ['taxonomyNodes', 'situationNodes'],
  },
];
