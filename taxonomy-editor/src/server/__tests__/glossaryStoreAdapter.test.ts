// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1529: the production GlossaryStore over ServerStorage's debate store (t/1528): version mapping, forAdmin, conflict mapping.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const load = vi.fn();
const save = vi.fn();
vi.mock('../storage/debateStore.js', () => ({ loadDebateGlossary: (...a: unknown[]) => load(...a), saveDebateGlossary: (...a: unknown[]) => save(...a) }));
let stableId: string | undefined = 'admin-1';
vi.mock('../security/userContext.js', () => ({ getStableId: () => stableId }));

import { debateStoreGlossary } from '../routes/glossaryStoreAdapter.js';

const g = { schema_version: 1 as const, debate_id: 'd1', entries: [] };
beforeEach(() => { load.mockReset(); save.mockReset(); stableId = 'admin-1'; });

describe('debateStoreGlossary', () => {
  it('reads an absent file as null and passes forAdmin through', async () => {
    load.mockResolvedValue({ ...g, _saveVersion: 0 });
    expect(await debateStoreGlossary.read('d1', false)).toBeNull();
    expect(load).toHaveBeenCalledWith('d1', { forAdmin: false });
  });

  it('reads a stored file with its version as a string', async () => {
    load.mockResolvedValue({ ...g, entries: [{ id: 'g-a' }], _saveVersion: 3 });
    const r = await debateStoreGlossary.read('d1', true);
    expect(r?.version).toBe('3');
  });

  it('writes with the numeric expected version, the admin actor and the turn count', async () => {
    save.mockResolvedValue({ newVersion: 4 });
    const stamped = { ...g, entries: [{ id: 'g-a', approved_by: 'admin-1' }], _saveVersion: 4 };
    save.mockResolvedValue({ newVersion: 4, glossary: stamped });
    expect(await debateStoreGlossary.write('d1', g, '3', 9)).toEqual({ ok: true, version: '4', glossary: stamped }); // the file the store wrote, not a re-read
    expect(load).not.toHaveBeenCalled(); // t/1606: no read-back, so a failing or later read cannot turn a saved edit into a 500
    expect(save).toHaveBeenCalledWith('d1', g, { expectedVersion: 3, actor: 'admin-1', turnCount: 9, allowNonEntityLinks: false });
  });

  it('treats a null base as version 0, and a non-numeric base as a conflict without writing', async () => {
    save.mockResolvedValue({ newVersion: 1 });
    await debateStoreGlossary.write('d1', g, null);
    expect(save.mock.calls[0][2].expectedVersion).toBe(0);
    expect(await debateStoreGlossary.write('d1', g, 'abc')).toEqual({ ok: false, reason: 'conflict' });
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('maps the store 409 version_conflict to a conflict and rethrows anything else', async () => {
    save.mockRejectedValueOnce(Object.assign(new Error('Delta baseVersion stale'), { code: 'version_conflict', statusCode: 409 }));
    expect(await debateStoreGlossary.write('d1', g, '1')).toEqual({ ok: false, reason: 'conflict' });
    save.mockRejectedValueOnce(Object.assign(new Error('bad'), { code: 'invalid_glossary' }));
    await expect(debateStoreGlossary.write('d1', g, '1')).rejects.toThrow('bad');
  });

  it('forwards the live flag to the store as allowNonEntityLinks: true only when it is exactly true (t/1641)', async () => {
    save.mockResolvedValue({ newVersion: 1, glossary: g });
    await debateStoreGlossary.write('d1', g, null, undefined, true);
    await debateStoreGlossary.write('d1', g, null, undefined, false);
    await debateStoreGlossary.write('d1', g, null);
    expect(save.mock.calls.map((c) => c[2].allowNonEntityLinks)).toEqual([true, false, false]);
  });

  it('operator mode (auth disabled, no stable id): the actor is "operator", never the empty string the store refuses (t/1562)', async () => {
    stableId = undefined;
    save.mockResolvedValue({ newVersion: 1, glossary: g });
    expect(await debateStoreGlossary.write('d1', g, null)).toMatchObject({ ok: true, version: '1' });
    expect(save.mock.calls[0][2].actor).toBe('operator');
  });
});
