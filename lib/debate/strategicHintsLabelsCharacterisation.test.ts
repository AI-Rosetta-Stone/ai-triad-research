// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2064 (phase 2 slice B4, t/1967): CHARACTERISATION of detectCapabilityGaps' area labels. The label of a taxonomy prefix is prompt WORDING that reaches the
// debater ("sparse coverage in safety taxonomy": note "safety", not the camp key), so it is phase 3 content and stays as it is in phase 2; this file pins the
// text so that a later change to it is a deliberate one. Baselines already covering this code: none; strategicHints.test.ts also passes.
import { BUILTIN_AI_CONTEXT } from '../topic/browser.js';
import { describe, it, expect } from 'vitest';
import { detectCapabilityGaps } from './strategicHints.js';
import type { ArgumentNetworkNode } from './types.js';

const node = (id: string, speaker: string, refs: string[]): ArgumentNetworkNode => ({
  id, text: `Claim ${id}`, speaker: speaker as never, source_entry_id: 'e1', taxonomy_refs: refs, turn_number: 1, computed_strength: 0.5,
});

describe('detectCapabilityGaps names the area by the prefix of the refs the speaker leans on', () => {
  const run = (prefix: string, camps: Parameters<typeof detectCapabilityGaps>[2] = BUILTIN_AI_CONTEXT) => detectCapabilityGaps('accelerationist', [
    node('c1', 'accelerationist', [`${prefix}-beliefs-001`, `${prefix}-beliefs-002`, `${prefix}-desires-003`]),
    node('c2', 'safetyist', []),
  ], camps);
  it.each([['acc', 'accelerationist'], ['saf', 'safety'], ['skp', 'skeptic'], ['cc', 'cross-cutting'], ['xyz', 'xyz']])('refs under %s- read as the area "%s"', (prefix, label) => {
    expect(run(prefix)).toEqual([{
      type: 'capability_gap', target_speaker: 'safetyist',
      hint: `safetyist has sparse coverage in ${label} taxonomy (0 refs vs your 3). Consider steering toward this area to exploit the knowledge gap.`,
    }]);
  });
  it('another topic gets its own camp labels, never the AI table, even under a prefix the table has (t/2778 slice 6)', () => {
    const area = (prefix: string, camps: Parameters<typeof detectCapabilityGaps>[2]) => run(prefix, camps)[0].hint.match(/coverage in (.+) taxonomy/)?.[1];
    const other = { id: 'orchard-trade', campKeys: ['grower', 'doubter'], camps: [{ key: 'grower', label: 'Grower', prefix: 'grw' }, { key: 'doubter', label: 'Doubter', prefix: 'skp' }] } as unknown as typeof BUILTIN_AI_CONTEXT;
    expect(['grw', 'skp', 'saf', 'cc'].map(p => area(p, other))).toEqual(['Grower', 'Doubter', 'saf', 'cc']);
  });
  it('the shared pol- and sit- areas are skipped; fewer than 3 own refs, or 2 or more of the opponent\'s, give no hint', () => {
    expect(run('pol')).toEqual([]);
    expect(run('sit')).toEqual([]);
    expect(detectCapabilityGaps('accelerationist', [node('c1', 'accelerationist', ['saf-beliefs-001', 'saf-beliefs-002']), node('c2', 'safetyist', [])], BUILTIN_AI_CONTEXT)).toEqual([]);
    expect(detectCapabilityGaps('accelerationist', [node('c1', 'accelerationist', ['saf-beliefs-001', 'saf-beliefs-002', 'saf-beliefs-003']), node('c2', 'safetyist', ['saf-beliefs-009', 'saf-beliefs-010'])], BUILTIN_AI_CONTEXT)).toEqual([]);
  });
});
