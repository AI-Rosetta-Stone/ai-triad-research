import { describe, it, expect } from 'vitest';
import { toActionable } from './opedErrorText';

const DUMP = "Error invoking remote method 'create-oped-set': ActionableError: \n  Goal:     Write an opinion piece from a web link\n  Error:    This installed copy of the app can't read web links\n  Location: opedHandlers\n  Resolve:\n  1. Save the page as a PDF, then add it under Document.\n  2. Or write the op-ed from a topic.";

describe('op-ed error text (t/3228)', () => {
  it('shows the problem and the steps, not the wrapper', () => {
    expect(toActionable(new Error(DUMP))).toEqual({
      problem: "This installed copy of the app can't read web links",
      nextSteps: ['Save the page as a PDF, then add it under Document.', 'Or write the op-ed from a topic.'],
    });
  });

  it('keeps the lines of a problem and drops the inner error', () => {
    const r = toActionable(new Error('ActionableError: Goal: g\n  Error: first line\n  second line\n  Inner error: stack\n  Location: x'));
    expect(r.problem).toBe('first line\nsecond line');
  });

  it('leaves a plain message as it is', () => {
    expect(toActionable(new Error("Error invoking remote method 'x': Server said no"))).toEqual({ problem: 'Server said no', nextSteps: [] });
  });

  it('keeps an error that already has its parts', () => {
    expect(toActionable({ problem: 'p', nextSteps: ['s'] })).toMatchObject({ problem: 'p', nextSteps: ['s'] });
  });
});
