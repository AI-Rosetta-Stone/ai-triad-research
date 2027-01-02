// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect } from 'vitest';
import { draftListStatus } from './draftListStatus';

const draft = (extra: object = {}) => ({ total: 5, agenda: 5, read: 5, started: true, clear: true, problems: 29, decided: 3, untested: 0, ...extra });

describe('draftListStatus (t/4021, Design’s words)', () => {
  it.each([
    ['being read', draft({ read: 2 }), true, 'live', 'Reading', 'Passage 3 of 5'],
    ['stopped partway', draft({ read: 3 }), false, 'neutral', 'Stopped', '3 of 5 passages read'],
    ['some to decide', draft(), false, 'neutral', 'To decide', '3 of 29 decided'],
    ['all decided', draft({ decided: 29 }), false, 'finished', 'All decided', '29 of 29 decided'],
    ['a change not tested', draft({ untested: 1 }), false, 'neutral', 'To decide', '3 of 29 decided · 1 change not tested'],
    ['nothing found, passages left out', draft({ total: 47, problems: 0, decided: 0 }), false, 'finished', 'No objections', '5 of 47 passages tested'],
    ['nothing found, nothing left out', draft({ problems: 0, decided: 0 }), false, 'finished', 'No objections', '5 passages tested'],
    ['nothing read yet', draft({ read: 0, started: false }), false, 'neutral', 'Not started', null],
    ['stopped in the first passage', draft({ read: 0 }), false, 'neutral', 'Stopped', '0 of 5 passages read'],
    ['nothing listed, not every critic heard', draft({ clear: false, problems: 0, decided: 0 }), false, 'neutral', 'Check result', 'Nothing listed. Open it to see why.'],
  ])('%s', (_name, summary, live, tone, label, detail) => {
    expect(draftListStatus(summary, live)).toEqual({ tone, label, detail });
  });

  it('never counts past the last passage while a run finishes', () => {
    expect(draftListStatus(draft(), true).detail).toBe('Passage 5 of 5');
  });
});
