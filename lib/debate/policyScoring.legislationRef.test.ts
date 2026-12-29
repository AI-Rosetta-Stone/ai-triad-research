import { describe, it, expect } from 'vitest';
import { computeConsensusScores, type LegislationRef, type RawPolicy } from './policyScoring.js';

// t/3672: a row as the D-313 correction writes it, and one that was not checked. Both pass through scoring untouched.
const checked: LegislationRef = {
  jurisdiction: 'US-Federal', instrument: 'An example order', status: 'revoked', status_date: '2025-01-20',
  checked_at: '2026-12-28', match: 'partly', note: 'Example note.', url: 'https://example.org/order',
};
const unchecked: LegislationRef = { jurisdiction: 'EU', instrument: 'An example act', status: 'enacted', url: 'https://example.org/act' };

describe('LegislationRef', () => {
  it('keeps a checked and an unchecked law link as they are', () => {
    const policy: RawPolicy = { id: 'pol-001', action: 'An example policy', real_world_refs: [checked, unchecked] };
    const [scored] = computeConsensusScores([policy]);
    expect(scored.real_world_refs).toEqual([checked, unchecked]);
  });
});
