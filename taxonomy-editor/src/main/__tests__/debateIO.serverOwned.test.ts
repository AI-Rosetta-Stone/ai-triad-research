// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2243 (TL p/32#751, #7492 item 2): main's generic debate save ALWAYS carries the stored server-owned fields over; main's own passes write them
// through saveServerOwnedFields, which no IPC channel can reach. The REAL debateIO runs over a temp debates folder.

import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

const h = vi.hoisted(() => ({ root: '' }));
vi.mock('../fileIO.js', () => ({
  resolveDataPath: (sub: string) => {
    if (!h.root) h.root = fs.mkdtempSync(path.join(os.tmpdir(), 'debateio-owned-'));
    return path.join(h.root, sub);
  },
}));
import { guardedFs } from '../../../../lib/electron-shared/__tests__/tempRootGuard.js';

import { deleteDebateSession, getDebatesDir, loadDebateSession, saveDebateSession, saveServerOwnedFields } from '../debateIO.js';

import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/browser.js';   // t/2778: the topic the desktop save is registered with
const ID = 'owned-1';
const IMG = { source: 'openverse', blob_key: `debate-${ID}.lead.png` };
const ATTEMPT = { at: '2026-12-16T01:00:00Z', outcome: 'stored' };
const TITLES = { model: 'm', generated_at: 'x', items: [{ entry_id: 's1', round: 1, title: 'T' }] };
const base = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({ id: ID, title: 'a debate', transcript: [{ id: 's1', type: 'statement' }], ...extra });

const tfs = guardedFs(h.root); // debateIO read DEBATES_DIR at import, so the temp root exists by now
afterAll(() => { tfs.rmSync(h.root, { recursive: true, force: true }); });
beforeEach(() => { tfs.rmSync(path.join(h.root, 'debates', `debate-${ID}.json`), { force: true }); });

describe('saveDebateSession carries the stored server-owned fields over', () => {
  it('a save of the OLD copy after main wrote the fields keeps them', async () => {
    const old = base();
    await saveDebateSession(old, 'renderer', BUILTIN_AI_CONTEXT);
    expect(await saveServerOwnedFields(ID, { lead_image: IMG, lead_image_attempt: ATTEMPT }, 'pick', BUILTIN_AI_CONTEXT)).toBe(true);
    await saveDebateSession({ ...old, title: 'renamed' }, 'renderer', BUILTIN_AI_CONTEXT); // the renderer's old in-memory copy lands afterwards
    const stored = await loadDebateSession(ID) as Record<string, unknown>;
    expect(stored.title).toBe('renamed');
    expect(stored.lead_image).toEqual(IMG);
    expect(stored.lead_image_attempt).toEqual(ATTEMPT);
  });

  it('a save cannot set the four fields, change them or remove them', async () => {
    await saveDebateSession(base({ lead_image: { forged: true }, round_titles: TITLES }), 'renderer', BUILTIN_AI_CONTEXT); // new debate: whatever it sends is dropped
    let stored = await loadDebateSession(ID) as Record<string, unknown>;
    expect(stored.lead_image).toBeUndefined(); expect(stored.round_titles).toBeUndefined();
    await saveServerOwnedFields(ID, { round_titles: TITLES, round_titles_attempt: ATTEMPT }, 'titles', BUILTIN_AI_CONTEXT);
    await saveDebateSession(base({ round_titles: { forged: true }, round_titles_attempt: undefined, lead_image_attempt: ATTEMPT }), 'renderer', BUILTIN_AI_CONTEXT);
    stored = await loadDebateSession(ID) as Record<string, unknown>;
    expect(stored.round_titles).toEqual(TITLES);
    expect(stored.round_titles_attempt).toEqual(ATTEMPT);
    expect(stored.lead_image_attempt).toBeUndefined();
  });

  it('there is no flag: a third argument or a field on the session cannot switch the carry-over off', async () => {
    await saveDebateSession(base(), 'renderer', BUILTIN_AI_CONTEXT);
    await saveServerOwnedFields(ID, { lead_image: IMG }, 'pick', BUILTIN_AI_CONTEXT);
    await (saveDebateSession as (s: unknown, c: string, o?: unknown) => Promise<void>)(base({ __allowServerOwned: true, allowServerOwned: true }), 'renderer', { allowServerOwned: true });
    expect((await loadDebateSession(ID) as Record<string, unknown>).lead_image).toEqual(IMG);
  });
});

describe('saveServerOwnedFields', () => {
  it('writes only the given fields into the stored debate, leaving the rest as stored', async () => {
    await saveDebateSession(base({ phase: 'done' }), 'renderer', BUILTIN_AI_CONTEXT);
    expect(await saveServerOwnedFields(ID, { lead_image_attempt: ATTEMPT }, 'pick', BUILTIN_AI_CONTEXT)).toBe(true);
    const stored = await loadDebateSession(ID) as Record<string, unknown>;
    expect(stored).toMatchObject({ id: ID, title: 'a debate', phase: 'done', lead_image_attempt: ATTEMPT });
  });

  it('leaves the debate alone (false) when one of the given fields is already stored: once per pass', async () => {
    await saveDebateSession(base(), 'renderer', BUILTIN_AI_CONTEXT);
    await saveServerOwnedFields(ID, { lead_image_attempt: ATTEMPT }, 'pick', BUILTIN_AI_CONTEXT);
    expect(await saveServerOwnedFields(ID, { lead_image: IMG, lead_image_attempt: { ...ATTEMPT, outcome: 'failed' } }, 'pick', BUILTIN_AI_CONTEXT)).toBe(false);
    const stored = await loadDebateSession(ID) as Record<string, unknown>;
    expect(stored.lead_image).toBeUndefined(); expect(stored.lead_image_attempt).toEqual(ATTEMPT);
  });

  describe('t/2365: a failed lead image pick may be retried', () => {
    const FAILED = { at: '2026-12-14T01:00:00Z', outcome: 'fetch-failed', query: 'ai' };

    it('replaces a fetch-failed attempt with the new attempt and image of the retry', async () => {
      await saveDebateSession(base(), 'renderer', BUILTIN_AI_CONTEXT);
      await saveServerOwnedFields(ID, { lead_image_attempt: FAILED }, 'pick', BUILTIN_AI_CONTEXT);
      expect(await saveServerOwnedFields(ID, { lead_image: IMG, lead_image_attempt: ATTEMPT }, 'pick', BUILTIN_AI_CONTEXT)).toBe(true);
      const stored = await loadDebateSession(ID) as Record<string, unknown>;
      expect(stored.lead_image).toEqual(IMG); expect(stored.lead_image_attempt).toEqual(ATTEMPT);
    });

    it('replaces a fetch-failed attempt with another attempt (the retry failed again)', async () => {
      await saveDebateSession(base(), 'renderer', BUILTIN_AI_CONTEXT);
      await saveServerOwnedFields(ID, { lead_image_attempt: FAILED }, 'pick', BUILTIN_AI_CONTEXT);
      const again = { ...FAILED, at: '2026-12-16T01:00:00Z' };
      expect(await saveServerOwnedFields(ID, { lead_image_attempt: again }, 'pick', BUILTIN_AI_CONTEXT)).toBe(true);
      expect((await loadDebateSession(ID) as Record<string, unknown>).lead_image_attempt).toEqual(again);
    });

    it.each(['no-match', 'stored', 'disabled'])('never replaces a %s attempt', async (outcome) => {
      await saveDebateSession(base(), 'renderer', BUILTIN_AI_CONTEXT);
      await saveServerOwnedFields(ID, { lead_image_attempt: { at: 'x', outcome } }, 'pick', BUILTIN_AI_CONTEXT);
      expect(await saveServerOwnedFields(ID, { lead_image: IMG, lead_image_attempt: ATTEMPT }, 'pick', BUILTIN_AI_CONTEXT)).toBe(false);
      const stored = await loadDebateSession(ID) as Record<string, unknown>;
      expect(stored.lead_image).toBeUndefined(); expect(stored.lead_image_attempt).toMatchObject({ outcome });
    });

    it('never replaces a lead_image, even beside a fetch-failed attempt', async () => {
      await saveDebateSession(base(), 'renderer', BUILTIN_AI_CONTEXT);
      await saveServerOwnedFields(ID, { lead_image: IMG, lead_image_attempt: FAILED }, 'pick', BUILTIN_AI_CONTEXT);
      expect(await saveServerOwnedFields(ID, { lead_image: { ...IMG, blob_key: 'other' }, lead_image_attempt: ATTEMPT }, 'pick', BUILTIN_AI_CONTEXT)).toBe(false);
      expect(await saveServerOwnedFields(ID, { lead_image_attempt: ATTEMPT }, 'pick', BUILTIN_AI_CONTEXT)).toBe(false);
      const stored = await loadDebateSession(ID) as Record<string, unknown>;
      expect(stored.lead_image).toEqual(IMG); expect(stored.lead_image_attempt).toEqual(FAILED);
    });

    it('does not let the round titles retry: a failed round_titles_attempt still blocks', async () => {
      await saveDebateSession(base(), 'renderer', BUILTIN_AI_CONTEXT);
      await saveServerOwnedFields(ID, { round_titles_attempt: { at: 'x', outcome: 'failed' } }, 'titles', BUILTIN_AI_CONTEXT);
      expect(await saveServerOwnedFields(ID, { round_titles: TITLES, round_titles_attempt: ATTEMPT }, 'titles', BUILTIN_AI_CONTEXT)).toBe(false);
    });

    it('a generic renderer save still cannot touch the attempt, failed or not', async () => {
      await saveDebateSession(base(), 'renderer', BUILTIN_AI_CONTEXT);
      await saveServerOwnedFields(ID, { lead_image_attempt: FAILED }, 'pick', BUILTIN_AI_CONTEXT);
      await saveDebateSession(base({ lead_image_attempt: ATTEMPT }), 'renderer', BUILTIN_AI_CONTEXT);
      expect((await loadDebateSession(ID) as Record<string, unknown>).lead_image_attempt).toEqual(FAILED);
    });
  });

  it('the other pass does not block it: round titles recorded, the lead image still writes', async () => {
    await saveDebateSession(base(), 'renderer', BUILTIN_AI_CONTEXT);
    await saveServerOwnedFields(ID, { round_titles_attempt: ATTEMPT }, 'titles', BUILTIN_AI_CONTEXT);
    expect(await saveServerOwnedFields(ID, { lead_image: IMG, lead_image_attempt: ATTEMPT }, 'pick', BUILTIN_AI_CONTEXT)).toBe(true);
  });

  it('refuses a key that is not server-owned, and an unknown debate', async () => {
    await saveDebateSession(base(), 'renderer', BUILTIN_AI_CONTEXT);
    await expect(saveServerOwnedFields(ID, { title: 'hijack' }, 'x', BUILTIN_AI_CONTEXT)).rejects.toThrow(/not a server-owned/);
    await expect(saveServerOwnedFields('nope-1', { lead_image_attempt: ATTEMPT }, 'x', BUILTIN_AI_CONTEXT)).rejects.toThrow(/not found/);
    expect((await loadDebateSession(ID) as Record<string, unknown>).title).toBe('a debate');
  });
});

describe('t/2296: the folder, the delete and an unreadable stored file', () => {
  const file = (name: string): string => path.join(h.root, 'debates', name);

  it('getDebatesDir is the folder the debate files are in', async () => {
    await saveDebateSession(base(), 'renderer', BUILTIN_AI_CONTEXT);
    expect(getDebatesDir()).toBe(path.join(h.root, 'debates'));
    expect(fs.existsSync(path.join(getDebatesDir(), `debate-${ID}.json`))).toBe(true);
  });

  it('deleting a debate deletes its stored lead image, whatever the extension, and no other debate image', async () => {
    await saveDebateSession(base(), 'renderer', BUILTIN_AI_CONTEXT);
    for (const ext of ['jpg', 'png', 'webp']) tfs.writeFileSync(file(`debate-${ID}.lead.${ext}`), 'x');
    tfs.writeFileSync(file('debate-other.lead.png'), 'keep');
    deleteDebateSession(ID);
    expect(fs.readdirSync(path.join(h.root, 'debates')).filter(f => f.includes(ID))).toEqual([]);
    expect(fs.existsSync(file('debate-other.lead.png'))).toBe(true);
    tfs.rmSync(file('debate-other.lead.png'), { force: true });
  });

  it('deleting a debate without a stored image still works', async () => {
    await saveDebateSession(base(), 'renderer', BUILTIN_AI_CONTEXT);
    expect(() => deleteDebateSession(ID)).not.toThrow();
  });

  it('an UNREADABLE stored file: the generic save keeps a copy of it aside and saves; saveServerOwnedFields refuses and writes nothing', async () => {
    await saveDebateSession(base(), 'renderer', BUILTIN_AI_CONTEXT);
    tfs.writeFileSync(file(`debate-${ID}.json`), '{ not json');
    await expect(saveServerOwnedFields(ID, { lead_image_attempt: ATTEMPT }, 'pick', BUILTIN_AI_CONTEXT)).rejects.toThrow(/could not be read/);
    expect(fs.readFileSync(file(`debate-${ID}.json`), 'utf-8')).toBe('{ not json'); // untouched
    await saveDebateSession(base({ title: 'saved over a corrupt file' }), 'renderer', BUILTIN_AI_CONTEXT);
    expect((await loadDebateSession(ID) as Record<string, unknown>).title).toBe('saved over a corrupt file');
    const aside = fs.readdirSync(path.join(h.root, 'debates')).filter(f => f.startsWith(`debate-${ID}.json.unreadable-`));
    expect(aside).toHaveLength(1);
    expect(fs.readFileSync(file(aside[0]), 'utf-8')).toBe('{ not json');
    for (const f of aside) tfs.rmSync(file(f), { force: true });
  });
});

describe('no IPC channel reaches saveServerOwnedFields', () => {
  it('only debateIO.ts and the passes\' own handlers mention it', () => {
    const root = path.resolve(__dirname, '..');
    const found: string[] = [];
    const walk = (dir: string): void => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) { if (e.name !== '__tests__' && e.name !== 'node_modules') walk(p); continue; }
        if (/\.(ts|cts)$/.test(e.name) && fs.readFileSync(p, 'utf-8').includes('saveServerOwnedFields')) found.push(path.relative(root, p).split(path.sep).join('/'));
      }
    };
    walk(root);
    expect(found.sort()).toEqual(['debateIO.ts', 'ipc/debateLeadImageHandler.ts', 'ipc/debateRoundTitlesHandler.ts']);
  });

  it('the renderer-facing save channel (debateHandlers) calls only saveDebateSession', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../ipc/debateHandlers.ts'), 'utf-8');
    expect(src).toContain('saveDebateSession(');
    expect(src).not.toContain('saveServerOwnedFields');
  });
});
