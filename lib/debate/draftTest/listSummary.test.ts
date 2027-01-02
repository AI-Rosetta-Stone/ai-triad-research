// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi } from 'vitest';

const record = vi.hoisted(() => vi.fn());
vi.mock('../../flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record }) }));

import { draftListSummary } from './listSummary';

const part = (id: string, state: string, extra: object = {}) =>
  ({ id, title: 'SECRET TITLE', text: 'SECRET TEXT', debated_text: 'SECRET TEXT', state, entry_ids: [], ...extra });
const problem = (extra: object = {}) => ({ id: 'L1', statement: 'SECRET PROBLEM', raised_by: [], ...extra });
const CAMPS = ['accelerationist', 'safetyist'];
const said = (camp: string, position: string) => ({ id: `E-${camp}`, metadata: { draft: { camp, round: 1, reply: { position } } } });
const summed = (draft: unknown, transcript: unknown[] = []) => draftListSummary({ draft_test: draft, active_povers: [...CAMPS, 'user'], transcript });

describe('draftListSummary (t/4021)', () => {
  it('counts passages read, and problems and wording notes together', () => {
    const summary = summed({
      agenda: ['P1', 'P2', 'P3'],
      parts: [
        part('P1', 'done', { text: 'edited', problems: [problem({ answer: { kind: 'changed' } }), problem({ from_wording: true }), problem({ answer: { kind: 'kept' } })] }),
        part('P2', 'running'),
        part('P3', 'done'),
        part('P4', 'done', { problems: [] }),
      ],
    });
    // P3 has no list yet, and P4 is left out of the agenda.
    expect(summary).toEqual({ total: 4, agenda: 3, read: 1, started: true, clear: false, problems: 3, decided: 2, untested: 1 });
    expect(JSON.stringify(summary)).not.toContain('SECRET');
  });

  it('a change that was tested since is not counted as untested', () => {
    const parts = [part('P1', 'done', { problems: [problem({ answer: { kind: 'changed' } })] })];
    expect(summed({ agenda: ['P1'], parts })?.untested).toBe(0);
  });

  it('is clear only when every critic was heard and none objected', () => {
    const draft = (extra: object = {}) => ({ agenda: ['P1'], parts: [part('P1', 'done', { problems: [], entry_ids: CAMPS.map(c => `E-${c}`), ...extra })] });
    const all = CAMPS.map(c => said(c, 'none'));
    expect(summed(draft(), all)?.clear).toBe(true);
    // One answer lost, one opposition left off the list, the text changed since, an earlier result.
    expect(summed(draft(), all.slice(1))?.clear).toBe(false);
    expect(summed(draft({ unlisted_opposition: ['safetyist'] }), all)?.clear).toBe(false);
    expect(summed(draft({ text: 'edited' }), all)?.clear).toBe(false);
    expect(summed(draft({ earlier: [{ result: {} }] }), all)?.clear).toBe(false);
  });

  it('knows a run began even when no passage was finished', () => {
    const at = (state: string) => summed({ agenda: ['P1'], parts: [part('P1', state)] });
    expect(at('stopped')).toMatchObject({ read: 0, started: true });
    expect(at('not_started')).toMatchObject({ read: 0, started: false });
  });

  it('says so when a saved draft can’t be counted', () => {
    expect(summed({ parts: 'x' })).toBeUndefined();
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ level: 'warn' }));
  });

  it.each([undefined, null, 'text', {}, { parts: [null], agenda: [] }, { parts: [], agenda: 3 }])('is absent for %j', draft => {
    expect(summed(draft)).toBeUndefined();
  });
});
