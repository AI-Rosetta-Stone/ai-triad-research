// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1952: parity cases for prompts/reflectionTagCheck.ts (see ../harness.ts, ../registry.ts).
import { BUILTIN_AI_CONTEXT } from '../../../topic/browser.js';
import type { CaseMap } from '../harness.js';
import { buildCustodianCheckPrompt } from '../../prompts/reflectionTagCheck.js';
import type { CustodianCheckInput } from '../../prompts/reflectionTagCheck.js';

const INPUT: CustodianCheckInput = {
  editType: 'revise',
  currentLabel: 'Market-Led Governance',
  currentDescription: 'Voluntary standards and liability, not licensing, govern frontier models.',
  proposedLabel: 'Market-Led Governance With Audits',
  proposedDescription: 'Voluntary standards and liability govern frontier models, backed by independent audits.',
  rationale: 'Debate showed audits are compatible with a market-led approach.',
  nodeTags: ['institutional'],
  seatTag: 'institutional',
  custodians: [
    { soul: 'skeptic.institutional', label: 'Institutional Skeptic', value_hierarchy: ['proven institutions', 'incremental change'], boundaries: { hardcoded: ['Never endorse unproven oversight bodies'], softcoded: ['Prefer existing regulators'] } },
    { soul: 'skeptic.critical', label: 'Critical Skeptic', value_hierarchy: ['evidence', 'falsifiability'], boundaries: { hardcoded: ['Never accept a claim without a stated test'], softcoded: [] } },
  ],
};

export const cases: CaseMap = {
  'reflectionTagCheck.buildCustodianCheckPrompt@revise': () => buildCustodianCheckPrompt(BUILTIN_AI_CONTEXT, INPUT),
  'reflectionTagCheck.buildCustodianCheckPrompt@qualify-untagged-seat': () => buildCustodianCheckPrompt(BUILTIN_AI_CONTEXT, { ...INPUT, editType: 'qualify', seatTag: null, nodeTags: [] }),
  'reflectionTagCheck.buildCustodianCheckPrompt@deprecate': () => buildCustodianCheckPrompt(BUILTIN_AI_CONTEXT, { ...INPUT, editType: 'deprecate', proposedLabel: '', proposedDescription: '', nodeTags: ['critical', 'institutional'], seatTag: 'critical' }),
};

export const excluded: Record<string, string> = {
  parseCustodianCheckOutput: 'parser of the model reply, not a prompt',
};
