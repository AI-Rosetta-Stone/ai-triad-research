import { describe, it, expect } from 'vitest';
import { listedPolicies, keptPolicy, keptPolicyMap, idsMeaning } from './policyRegistry';

const registry = [
  { id: 'pol-1', action: 'kept' },
  { id: 'pol-2', action: 'copy', status: 'merged', merged_into: 'pol-1' },
  { id: 'pol-3', action: 'gone', status: 'archived' },
  { id: 'pol-4', action: 'copy of a copy', status: 'merged', merged_into: 'pol-2' },
];

describe('policy registry reads (t/3255)', () => {
  it('lists neither merged nor archived policies', () => {
    expect(listedPolicies(registry).map(p => p.id)).toEqual(['pol-1']);
  });

  it('opens the kept policy for an old id, through a chain', () => {
    expect(keptPolicy(registry, 'pol-4')?.action).toBe('kept');
    expect(keptPolicyMap(registry).get('pol-2')?.id).toBe('pol-1');
    expect(keptPolicy(registry, 'pol-3')?.action).toBe('gone');
    expect(keptPolicy(registry, 'pol-9')).toBeUndefined();
  });

  it('names every id that means a kept policy', () => {
    expect(idsMeaning(registry, 'pol-1')).toEqual(['pol-1', 'pol-2', 'pol-4']);
  });
});
