import { describe, it, expect } from 'vitest';
import { moveExplanation } from './moveGlossary';

describe('moveExplanation', () => {
  it('explains each of the ten canonical moves, however the name is spelled', () => {
    for (const name of ['DISTINGUISH', 'COUNTEREXAMPLE', 'CONCEDE-AND-PIVOT', 'REFRAME', 'EMPIRICAL CHALLENGE', 'EXTEND', 'UNDERCUT', 'SPECIFY', 'INTEGRATE', 'BURDEN-SHIFT']) {
      expect(moveExplanation(name)).toBeTruthy();
    }
    expect(moveExplanation('Burden shift')).toBe(moveExplanation('BURDEN-SHIFT'));
    expect(moveExplanation('burden_shift')).toBe(moveExplanation('BURDEN-SHIFT'));
    expect(moveExplanation('empirical-challenge')).toBe(moveExplanation('EMPIRICAL CHALLENGE'));
    expect(moveExplanation('concede and pivot')).toBe(moveExplanation('CONCEDE-AND-PIVOT'));
  });
  it('has nothing for a name it does not know', () => {
    expect(moveExplanation('MAKE-IT-UP')).toBeUndefined();
  });
});

describe('Comp-Linguist wording (t/1362#2)', () => {
  it('EXTEND says the point is from your own side; SPECIFY names the crux', () => {
    expect(moveExplanation('EXTEND')).toMatch(/your own side/);
    expect(moveExplanation('SPECIFY')).toMatch(/name the crux/);
  });
});
