// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect } from 'vitest';
import { NODE_SOURCE_LINK_KINDS, indexDistinguishesCited, isEvidenceLink, nodeSourceState } from './nodeSourceLinks.js';
import CASES from './nodeSourceState.cases.json' with { type: 'json' };

describe('node source link kinds (t/3148)', () => {
  it('counts passages as evidence, and a citation or an unknown kind not', () => {
    expect(NODE_SOURCE_LINK_KINDS.filter(isEvidenceLink)).toEqual(['key_point', 'factual_claim']);
    expect(isEvidenceLink('citation')).toBe(false);
    expect(isEvidenceLink('something-new')).toBe(false);
  });
});

describe('node source state (t/3206, shared cases)', () => {
  it.each(CASES.states)('$name -> $state', (c) => {
    expect(nodeSourceState(c.links)).toBe(c.state);
  });
  it.each(CASES.indexes)('$name: tells cited from none = $distinguishesCited', (c) => {
    expect(indexDistinguishesCited(c.index)).toBe(c.distinguishesCited);
  });
});
