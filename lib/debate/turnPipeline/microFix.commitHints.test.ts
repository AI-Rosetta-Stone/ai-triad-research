import { describe, expect, it } from 'vitest';
import { buildRepairBlock } from './microFix.js';

// t/2842: the COMMIT validator's repair hint names "mapping" and "specific"; neither may
// trigger the directive ("I agree that...") or ADD SPECIFICS corrections.
const COMMIT_HINT =
  'Your commitment must include "concessions" (array of specific points you concede), "conditions_for_change" (array of "If X, then I would Y" statements), and "sharpest_disagreements" (object mapping opponent names to one-sentence irreducible disagreements). All three must be non-empty.';

describe('buildRepairBlock: commitment hint (t/2842)', () => {
  it('adds only the commitment-structure correction', () => {
    const block = buildRepairBlock([COMMIT_HINT], 'draft text');
    expect(block).toContain('COMMITMENT STRUCTURE');
    expect(block).not.toContain('DIRECTIVE RESPONSE');
    expect(block).not.toContain('ADD SPECIFICS');
    expect(block).not.toContain('ADDITIONAL CORRECTIONS');
  });

  it('still matches real directive hints, and PIN as a word only', () => {
    expect(buildRepairBlock(['Directive not followed: PIN response required'], 'x')).toContain('DIRECTIVE RESPONSE');
    expect(buildRepairBlock(['bad mapping of claims'], 'x')).not.toContain('DIRECTIVE RESPONSE');
  });
});
