// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1952: parity cases for editPass (see ../harness.ts, ../registry.ts).
import type { CaseMap } from '../harness.js';
import type { DebateAudience } from '../../types.js';
import { readabilityEditPassPrompt } from '../../prompts/editPass.js';
import { STATEMENT } from '../scenario.js';

const AUDIENCES: DebateAudience[] = ['policymakers', 'technical_researchers', 'industry_leaders', 'academic_community', 'general_public'];
const VIOLATIONS = 'Flesch-Kincaid grade 15.2 (target 12, ceiling 13). Sentence 2 has 41 words. Polysyllabic words: implementation, enforcement, feasibility.';

export const cases: CaseMap = Object.fromEntries(
  AUDIENCES.map(a => [`editPass.readabilityEditPassPrompt@${a}`, () => readabilityEditPassPrompt(STATEMENT, a, VIOLATIONS)]),
);
export const excluded: Record<string, string> = {};
