// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1952: parity cases for glossary (see ../harness.ts, ../registry.ts).
import type { CaseMap } from '../harness.js';
import { glossaryPrompt, glossaryTermDraftPrompt } from '../../prompts/glossary.js';
import { TOPIC } from '../scenario.js';

const NUMBERED = [
  '[turn 0] Prometheus (statement): We could adopt the weight escrow so labs keep training freely.',
  '[turn 1] Sentinel (statement): The weight escrow only works with the two-key rule for release.',
  '[turn 2] Cassandra (statement): I accept the bridge compromise if the escrow is audited.',
].join('\n\n');
const SYNTHESIS = 'The debaters converged on a weight escrow released under a two-key rule.';

export const cases: CaseMap = {
  'glossary.glossaryPrompt': () => glossaryPrompt(TOPIC, NUMBERED, 2),
  'glossary.glossaryTermDraftPrompt@no-hint-no-synthesis': () => glossaryTermDraftPrompt('weight escrow', NUMBERED, 2, '', []),
  'glossary.glossaryTermDraftPrompt@hint-and-synthesis': () => glossaryTermDraftPrompt('two-key rule', NUMBERED, 2, SYNTHESIS, [1, 2]),
};
export const excluded: Record<string, string> = {};
