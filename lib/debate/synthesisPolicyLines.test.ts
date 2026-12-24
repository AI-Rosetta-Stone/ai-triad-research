// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3170: the synthesis is shown the policies ranked against the debate topic, not the first ten of the registry.

import { describe, expect, it } from 'vitest';
import { extractPolicyContext } from './newsReport.js';
import { synthesisPolicyLines } from './policySelect.js';

describe('synthesisPolicyLines (t/3170)', () => {
  const registry = [
    ...Array.from({ length: 12 }, (_, i) => ({ id: `pol-${i}`, action: 'Fund retraining programs' })),
    { id: 'pol-tidal', action: 'License tidal turbines' },
  ];

  it('lists a policy about the topic even when it is past the tenth', () => {
    const lines = synthesisPolicyLines(registry, { final: 'Should the estuary host tidal turbines?' })!;
    expect(lines).toHaveLength(10);
    expect(lines[0]).toBe('pol-tidal: License tidal turbines');
  });

  it('is undefined with no registry', () => {
    expect(synthesisPolicyLines([], { final: 'anything' })).toBeUndefined();
  });
});

describe('the news report policy line (t/3170)', () => {
  const line = (source_povs: string[]) => extractPolicyContext(
    { policy_implications: [{ policy_refs: ['pol-1'] }] },
    [{ id: 'pol-1', action: 'License tidal turbines', source_povs }],
  ).split('\n')[1];

  it('names whose taxonomy mentions it, leaving out situations', () => {
    expect(line(['situations', 'skeptic'])).toBe('- License tidal turbines (pol-1, mentioned in the taxonomy of: skeptic)');
  });

  it('keeps only the id when no camp mentions it', () => {
    expect(line(['situations'])).toBe('- License tidal turbines (pol-1)');
  });
});
