// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2746: parity cases for turnValidator/repair.ts (see ../harness.ts, ../registry.ts).
import type { CaseMap } from '../harness.js';
import { buildRepairPrompt } from '../../turnValidator/repair.js';
import { CAMPS } from '../scenario.js';

const VALIDATION = {
  repairHints: ['Unknown move_types: INVENT.', 'Grounding relevance is filler.', 'Hedge density exceeds the threshold.'],
  dimensions: {
    schema: { pass: false }, grounding: { pass: false }, advancement: { pass: false }, clarifies: { pass: false },
  },
} as never;

export const cases: CaseMap = {};
for (const [index, camp] of CAMPS.entries()) {
  cases[`turnValidatorRepair.buildRepairPrompt@${camp}`] = () => buildRepairPrompt(`Base ${camp} prompt.`, VALIDATION, index + 1);
}

export const excluded: Record<string, string> = {
  computeHedgeDensity: 'numeric validation helper, not a prompt builder; turnValidator tests cover it',
  getHedgeThreshold: 'numeric validation helper, not a prompt builder; turnValidator tests cover it',
};
