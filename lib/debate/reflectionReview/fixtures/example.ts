// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * MADE-UP ideas for building against the past-edit review files (t/3563). Nothing here is in the taxonomy and no model wrote it.
 * `example-run.json` and `example-run.decisions.json` are these two objects as written to disk; a test keeps them the same.
 */

import { REFLECTION_REVIEW_FORMAT_VERSION, reviewTextHash, type ReviewDecisionsFile, type ReviewRunFile, type ReviewStep } from '../types.js';

const RUN_ID = 'example-run';

const GENERAL = {
  label: 'Test Before Release',
  description: 'A Desire within safetyist discourse that risky systems are tested before release.\nEncompasses: release testing, named testers, published results.\nExcludes: research bans, liability after harm.',
};
const NARROWED = {
  label: 'Test School Tutoring Systems Before Release',
  description: 'A Desire within safetyist discourse that tutoring systems are tested before schools use them.\nEncompasses: classroom trials, named school testers, parent notice.\nExcludes: research bans, liability after harm.',
};
const RESTORED = {
  label: 'Test Before Release',
  description: 'A Desire within safetyist discourse that risky systems are tested before release.\nEncompasses: release testing, named testers, published results.\nExcludes: research bans, liability after harm.',
};
const STEADY = {
  label: 'Keep a Human Able to Stop It',
  description: 'A Desire within safetyist discourse that a person can stop a running system.\nEncompasses: stop controls, named operators, stop drills.\nExcludes: full manual operation, shutdown of research.',
};

const firstStep = (text: { label: string; description: string }): ReviewStep => ({
  ...text, wording: 1, date: '2026-05-25', source: 'initial', debate_id: null, debate_title: null, reason: null,
  scope_checked: false, direction: null, lost: [], added: [], size: 0, reason_earns_it: null, problem: null,
});

export const EXAMPLE_REVIEW_RUN: ReviewRunFile = {
  format_version: REFLECTION_REVIEW_FORMAT_VERSION,
  run_id: RUN_ID,
  created_at: '2026-12-27T15:00:00.000Z',
  updated_at: '2026-12-27T15:02:00.000Z',
  model: 'made-up-model',
  prompt_version: 'example',
  formula_version: 1,
  cost_cap_usd: 5,
  calls: 4,
  cost_usd: 0.12,
  items: [
    {
      status: 'done',
      node_id: 'saf-desires-901',
      pov: 'safetyist',
      category: 'Desires',
      current_hash: reviewTextHash(NARROWED.label, NARROWED.description),
      summary: 'This idea was a general call for testing before release, and one debate about school tutoring turned it into a rule about schools. The proposed text puts the general idea back and keeps the school point as a separate idea.',
      steps: [
        firstStep(GENERAL),
        {
          ...NARROWED, wording: 2, date: '2026-12-26', source: 'debate_reflection',
          debate_id: '00000000-0000-4000-8000-000000000901', debate_title: 'Should schools use AI tutors?',
          reason: 'The debate was about tutoring, so I focused the item on schools.',
          scope_checked: true, direction: 'replaced', lost: ['release testing', 'published results'], added: ['classroom trials', 'parent notice'], reworded: [{ from: 'named testers', to: 'named school testers' }], size: 2,
          reason_earns_it: 'no', problem: 'The item was rewritten to be about the subject of one debate.',
        },
      ],
      proposal: { kind: 'new_text', ...RESTORED },
      answers: [{ problem: 'The item was rewritten to be about the subject of one debate.', how_the_proposal_deals_with_it: 'It puts the general wording back and keeps the school point as its own item.' }],
      restored: [{ entry: 'release testing', from_wording: 1 }, { entry: 'published results', from_wording: 1 }],
      added_new: [],
      new_ideas: [{
        label: 'Trial Tutoring Systems in Classrooms First',
        description: 'A Desire within safetyist discourse that tutoring systems are trialled before wide school use.\nEncompasses: classroom trials, parent notice, teacher review.\nExcludes: bans on school software, general release testing.',
        from_wording: 2,
      }],
      confidence: 'high',
      could_not_tell: null,
      checks: [],
    },
    {
      status: 'done',
      node_id: 'saf-desires-902',
      pov: 'safetyist',
      category: 'Desires',
      current_hash: reviewTextHash(STEADY.label, STEADY.description),
      summary: 'This idea has had one wording since it was first saved, so no edit has taken anything away. The current text is fine as it is.',
      steps: [firstStep(STEADY)],
      proposal: { kind: 'no_change' },
      answers: [],
      restored: [],
      added_new: [],
      new_ideas: [],
      confidence: 'medium',
      could_not_tell: 'Whether a change before the first saved wording lost anything.',
      checks: [],
    },
    {
      status: 'failed',
      node_id: 'acc-beliefs-901',
      pov: 'accelerationist',
      category: 'Beliefs',
      current_hash: reviewTextHash('Made-up belief', 'A made-up description.'),
      error: 'The reply could not be read as the required JSON, twice.',
    },
  ],
};

export const EXAMPLE_REVIEW_DECISIONS: ReviewDecisionsFile = {
  format_version: REFLECTION_REVIEW_FORMAT_VERSION,
  run_id: RUN_ID,
  decisions: {
    'saf-desires-901': {
      state: 'accepted',
      at: '2026-12-28T13:00:00.000Z',
      final: RESTORED,
      previous: NARROWED,
      new_ideas: [{
        id: 'saf-desires-903',
        index: 0,
        label: 'Trial Tutoring Systems in Classrooms First',
        description: 'A Desire within safetyist discourse that tutoring systems are trialled before wide school use.\nEncompasses: classroom trials, parent notice, teacher review.\nExcludes: bans on school software, general release testing.',
      }],
      edited_by_person: false,
    },
    'saf-desires-902': { state: 'kept', at: '2026-12-28T13:01:00.000Z', edited_by_person: false },
  },
};
