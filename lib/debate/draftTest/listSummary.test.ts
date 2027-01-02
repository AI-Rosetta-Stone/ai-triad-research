// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect } from 'vitest';
import { draftListSummary } from './listSummary';

const part = (id: string, state: string, extra: object = {}) =>
  ({ id, title: 'SECRET TITLE', text: 'SECRET TEXT', debated_text: 'SECRET TEXT', state, ...extra });
const problem = (extra: object = {}) => ({ id: 'L1', statement: 'SECRET PROBLEM', ...extra });

describe('draftListSummary (t/4021)', () => {
  it('counts passages read, and problems and wording notes together', () => {
    const summary = draftListSummary({
      agenda: ['P1', 'P2', 'P3'],
      parts: [
        part('P1', 'done', { text: 'edited', problems: [problem({ answer: { kind: 'changed' } }), problem({ from_wording: true }), problem({ answer: { kind: 'kept' } })] }),
        part('P2', 'running'),
        part('P3', 'done'),
        part('P4', 'done', { problems: [] }),
      ],
    });
    // P3 has no list yet, and P4 is left out of the agenda.
    expect(summary).toEqual({ total: 4, agenda: 3, read: 1, problems: 3, decided: 2, untested: 1 });
    expect(JSON.stringify(summary)).not.toContain('SECRET');
  });

  it('a change that was tested since is not counted as untested', () => {
    const parts = [part('P1', 'done', { problems: [problem({ answer: { kind: 'changed' } })] })];
    expect(draftListSummary({ agenda: ['P1'], parts })?.untested).toBe(0);
  });

  it.each([undefined, null, 'text', {}, { parts: [null], agenda: [] }, { parts: [], agenda: 3 }])('is absent for %j', draft => {
    expect(draftListSummary(draft)).toBeUndefined();
  });
});
