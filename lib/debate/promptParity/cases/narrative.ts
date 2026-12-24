// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1952: parity cases for narrative (see ../harness.ts, ../registry.ts).
import { BUILTIN_AI_CONTEXT } from '../../../topic/browser.js';
import type { CaseMap } from '../harness.js';
import { narrativeVoicingPrompt, narrativeVoicingDebaterBlock } from '../../prompts/narrative.js';
import { CAMPS, LABELS, TOPIC, BACKGROUND, BDI } from '../scenario.js';

const materials = () => CAMPS.map(c => ({
  pov: c,
  label: LABELS[c],
  context: `Beliefs: ${BDI[c].belief}\nDesires: ${BDI[c].desire}\nIntentions: ${BDI[c].intention}`,
}));
const NARRATIVE = (label: string) => `If I were ${label}, I would remember the winters when promising work was shut down.`;

export const cases: CaseMap = {
  'narrative.narrativeVoicingPrompt@no-background': () => narrativeVoicingPrompt(BUILTIN_AI_CONTEXT, TOPIC, materials()),
  'narrative.narrativeVoicingPrompt@background': () => narrativeVoicingPrompt(BUILTIN_AI_CONTEXT, TOPIC, materials(), BACKGROUND),
  'narrative.narrativeVoicingPrompt@two-camps': () => narrativeVoicingPrompt(BUILTIN_AI_CONTEXT, TOPIC, materials().slice(0, 2)),
  ...Object.fromEntries(CAMPS.map(c => [
    `narrative.narrativeVoicingDebaterBlock@${c}`,
    () => narrativeVoicingDebaterBlock(
      { label: LABELS[c], narrative: NARRATIVE(LABELS[c]) },
      CAMPS.filter(o => o !== c).map(o => ({ label: LABELS[o], narrative: NARRATIVE(LABELS[o]) })),
    ),
  ])),
  'narrative.narrativeVoicingDebaterBlock@no-own': () => narrativeVoicingDebaterBlock(undefined, [{ label: LABELS.safetyist, narrative: NARRATIVE(LABELS.safetyist) }]),
  'narrative.narrativeVoicingDebaterBlock@none': () => narrativeVoicingDebaterBlock(undefined, []),
};
export const excluded: Record<string, string> = {};
