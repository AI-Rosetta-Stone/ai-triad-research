import { describe, expect, it } from 'vitest';
import { BUILTIN_AI_CONTEXT } from '../../topic/browser.js';
import { buildRepairBlock } from './microFix.js';

// t/2842: the COMMIT validator's repair hint names "mapping" and "specific"; neither may
// trigger the directive ("I agree that...") or ADD SPECIFICS corrections.
const COMMIT_HINT =
  'Your commitment must include "concessions" (array of specific points you concede), "conditions_for_change" (array of "If X, then I would Y" statements), and "sharpest_disagreements" (object mapping opponent names to one-sentence irreducible disagreements). All three must be non-empty.';

describe('buildRepairBlock: commitment hint (t/2842)', () => {
  it('adds only the commitment-structure correction', () => {
    const block = buildRepairBlock([COMMIT_HINT], BUILTIN_AI_CONTEXT, 'draft text');
    expect(block).toContain('COMMITMENT STRUCTURE');
    expect(block).not.toContain('DIRECTIVE RESPONSE');
    expect(block).not.toContain('ADD SPECIFICS');
    expect(block).not.toContain('ADDITIONAL CORRECTIONS');
  });

  it('still matches real directive hints, and PIN as a word only', () => {
    expect(buildRepairBlock(['Directive not followed: PIN response required'], BUILTIN_AI_CONTEXT, 'x')).toContain('DIRECTIVE RESPONSE');
    expect(buildRepairBlock(['bad mapping of claims'], BUILTIN_AI_CONTEXT, 'x')).not.toContain('DIRECTIVE RESPONSE');
  });
});

describe('buildRepairBlock: directive text follows the named move (t/2842 I1, I2)', () => {
  const hint = (m: string) => `Directive not followed: ${m} - your first paragraph does not address the moderator's ${m} directive.`;
  it('COMMIT hint gets the commitment instruction, not the PIN opener', () => {
    const block = buildRepairBlock([hint('COMMIT')], BUILTIN_AI_CONTEXT, 'x');
    expect(block).toContain('commitment');
    expect(block).not.toContain('I agree that');
  });
  it('other moves get no opener rule', () => {
    const block = buildRepairBlock([hint('CHECK')], BUILTIN_AI_CONTEXT, 'x');
    expect(block).toContain('CHECK directive');
    expect(block).not.toContain('I agree that');
  });
  it('a directive hint naming no move gets a neutral instruction, not the PIN opener', () => {
    const block = buildRepairBlock(["Your first paragraph does not address the moderator's directive."], BUILTIN_AI_CONTEXT, 'x');
    expect(block).toContain('DIRECTIVE RESPONSE');
    expect(block).not.toContain('I agree that');
  });
  it('PIN hint keeps the PIN opener', () => {
    expect(buildRepairBlock([hint('PIN')], BUILTIN_AI_CONTEXT, 'x')).toContain('I agree that');
  });
  it('a directive hint that mentions "concessions" is not taken for the commitment-schema hint', () => {
    const block = buildRepairBlock(["Your first paragraph does not address the moderator's COMMIT directive. The directive asked about: concessions."], BUILTIN_AI_CONTEXT, 'x');
    expect(block).toContain('DIRECTIVE RESPONSE');
    expect(block).not.toContain('COMMITMENT STRUCTURE');
  });
  it('bare "specific" no longer fires ADD SPECIFICS, "abstract" still does', () => {
    expect(buildRepairBlock(['name a specific actor'], BUILTIN_AI_CONTEXT, 'x')).not.toContain('ADD SPECIFICS');
    expect(buildRepairBlock(['my_claims are all abstract — include a number'], BUILTIN_AI_CONTEXT, 'x')).toContain('ADD SPECIFICS');
  });
});

describe('buildRepairBlock: the COMMIT directive hint from the compliance check (t/2849)', () => {
  it('gets the COMMIT instruction, not the PIN opener', () => {
    const hint = `Your first paragraph does not meet the moderator's COMMIT directive: it must state three things in three sentences: "I concede [X]." "I still hold [Y]." "I would change if [Z]." It is missing: "I concede [X]." Then a paragraph break before elaboration.`;
    const block = buildRepairBlock([hint], BUILTIN_AI_CONTEXT, 'x');
    expect(block).toContain('DIRECTIVE RESPONSE');
    expect(block).toContain('commitment');
    expect(block).not.toContain('I agree that');
  });
});
