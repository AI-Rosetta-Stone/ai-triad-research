// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2778 (tests first): the synthesis view's camp handling on the AI topic, pinned before the camps come from the topic.
// The debaters list keeps the input order and drops 'user' and any id that is not an AI camp; Strongest arguments lists the
// AI camps in their fixed order, whatever order the debaters came in.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { buildSynthesisView } from './synthesisView.js';
import { POVER_INFO } from './poverInfo.js';
import { setGlobalRecorder, clearGlobalRecorder } from '../flight-recorder/index.js';

import { BUILTIN_AI_CONTEXT } from '../topic/browser.js';   // t/2778: the synthesis view takes the topic's camps (condition 1)
const net = {
  nodes: [
    { id: 'k1', text: 'claim k1', speaker: 'skeptic', source_entry_id: 'e-k1', computed_strength: 0.4, turn_number: 1 },
    { id: 'a1', text: 'claim a1', speaker: 'accelerationist', source_entry_id: 'e-a1', computed_strength: 0.3, turn_number: 2 },
    { id: 'g1', text: 'claim g1', speaker: 'grower', source_entry_id: 'e-g1', computed_strength: 0.9, turn_number: 3 },
  ],
  edges: [{ source: 'a1', target: 'k1', type: 'attacks' }, { source: 'g1', target: 'k1', type: 'supports' }],
};

afterEach(() => clearGlobalRecorder());

describe('buildSynthesisView camps on the AI topic (t/2778 pins)', () => {
  it('debaters keep the input order with their labels, and drop user and an id that is not an AI camp', () => {
    const v = buildSynthesisView({ camps: BUILTIN_AI_CONTEXT, synthesis: {}, debaters: ['skeptic', 'user', 'grower', 'accelerationist'] });
    expect(v.debaters).toEqual([
      { id: 'skeptic', label: POVER_INFO.skeptic.label },
      { id: 'accelerationist', label: POVER_INFO.accelerationist.label },
    ]);
  });

  it('Strongest arguments lists the AI camps in the fixed order, and never a speaker that is not a debater camp', () => {
    const v = buildSynthesisView({ camps: BUILTIN_AI_CONTEXT, synthesis: {}, debaters: ['skeptic', 'grower', 'accelerationist'], argumentNetwork: net });
    expect(v.strongestArguments.map(c => [c.camp.id, c.items.map(i => i.id)])).toEqual([['accelerationist', ['a1']], ['skeptic', ['k1']]]);
  });

  it('records no WARN when every debater is an AI camp or user', () => {
    const record = vi.fn();
    setGlobalRecorder({ record } as never);
    buildSynthesisView({ camps: BUILTIN_AI_CONTEXT, synthesis: {}, debaters: ['accelerationist', 'safetyist', 'skeptic', 'user'], argumentNetwork: net });
    expect(record.mock.calls.filter(c => c[0].level === 'warn')).toEqual([]);
  });
});
