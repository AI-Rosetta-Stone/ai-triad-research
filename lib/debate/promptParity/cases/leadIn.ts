// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2342: parity cases for prompts/leadIn.ts (see ../harness.ts, ../registry.ts).
import type { CaseMap } from '../harness.js';
import { buildLeadInBlock, type LeadInNodes } from '../../prompts/leadIn.js';

const NODES: LeadInNodes = {
  'AN-1': { speaker: 'skeptic', camp: 'Skeptic', text: 'Independent audits catch planted flaws far more often than self-certification does in practice.', order: 0 },
  'AN-2': { speaker: 'safetyist', camp: 'Safetyist', text: 'A stopped clock keeps review honest.', order: 1 },
  'AN-3': { speaker: 'accelerationist', camp: 'Accelerationist', text: 'Cooling-off periods slow hiring.', order: 2 },
};
const plan = (...moves: [string, string][]) => JSON.stringify({ planned_moves: moves.map(([move, target]) => ({ move, target, detail: 'x' })) });

export const cases: CaseMap = {
  'leadIn.buildLeadInBlock@adopt-opponent': () => buildLeadInBlock(plan(['INTEGRATE', 'AN-1']), NODES, 'safetyist'),
  'leadIn.buildLeadInBlock@own-point-and-dispute': () => buildLeadInBlock(plan(['EXTEND', 'AN-2'], ['COUNTEREXAMPLE', 'AN-3']), NODES, 'safetyist'),
  'leadIn.buildLeadInBlock@none-qualifies': () => buildLeadInBlock(plan(['SPECIFY', 'AN-1']), NODES, 'safetyist'),
};
export const excluded: Record<string, string> = { leadInLines: 'returns structured lines (no prompt text of its own); buildLeadInBlock renders them and is covered, and leadIn.test.ts tests the lines' };
