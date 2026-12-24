// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2746: parity cases for researchBrief.ts (see ../harness.ts, ../registry.ts).
import type { CaseMap } from '../harness.js';
import { buildResearchBrief } from '../../researchBrief.js';
import type { SynthesisCrux } from '../../types/synthesis.js';
import { CAMPS, type Camp } from '../scenario.js';

const crux = (camp: Camp): SynthesisCrux => ({
  question: 'Does federal licensing slow safety research?',
  if_yes: `The ${camp} position weakens because licensing then costs safety work.`,
  if_no: 'The licensing position strengthens because the safety cost does not appear.',
  type: 'EMPIRICAL', resolution_status: 'active', resolution_evidence: 'The camps cite different audit results.', speakers: [camp],
});

export const cases: CaseMap = {
  'researchBrief.buildResearchBrief@values-note': () => buildResearchBrief({ ...crux('safetyist'), type: 'VALUES' }),
  'researchBrief.buildResearchBrief@resolved-note': () => buildResearchBrief({ ...crux('skeptic'), resolution_status: 'resolved' }),
};
for (const camp of CAMPS) cases[`researchBrief.buildResearchBrief@${camp}`] = () => buildResearchBrief(crux(camp));

export const excluded: Record<string, string> = {
  normalise: 'string utility, not a prompt builder; researchBrief.test.ts covers it',
  countWords: 'numeric utility, not a prompt builder; researchBrief.test.ts covers it',
  clipField: 'field-clipping utility, not a prompt builder; researchBrief.test.ts covers it',
  noteFor: 'note-selection helper whose text is pinned through buildResearchBrief cases and exported note constants',
  lowerFirst: 'string utility, not a prompt builder; researchBrief.test.ts covers it',
  between: 'one phrase of a research plan task line, pinned through the brief and plan cases',
};
