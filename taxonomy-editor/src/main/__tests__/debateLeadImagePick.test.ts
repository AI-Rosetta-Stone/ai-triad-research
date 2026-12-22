// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2278 (t/2243): the desktop trigger of the lead image pick, and the desktop writer behind it. The real lib pick runs with a fake guarded fetch
// (a canned Openverse reply and a PNG); the stored debate is an in-memory fake; the writer runs over a guarded temp folder.

vi.mock('../ipc/trustedHandle.js', () => import('./trustedPassThrough.js')); // t/995: handler-logic test; the real guard is tested centrally
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

const h = vi.hoisted(() => ({ handlers: new Map<string, (...a: unknown[]) => unknown>(), root: '' }));
vi.mock('electron', () => ({ ipcMain: { handle: (ch: string, fn: (...a: unknown[]) => unknown) => { h.handlers.set(ch, fn); } } }));
vi.mock('../debateIO.js', () => ({ loadDebateSession: async () => null, saveServerOwnedFields: async () => false, getDebatesDir: (): string => '' }));
vi.mock('../fileIO.js', () => ({ getDataRootPath: (): string => h.root }));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: () => undefined }) }));

import { ActionableError } from '../../../../lib/debate/errors.js';
import { guardedFs } from '../../../../lib/electron-shared/__tests__/tempRootGuard.js';
import { pickDebateLeadImage, type PickDeps } from '../ipc/debateLeadImageHandler.js';
import { createDesktopLeadImageWriter } from '../leadImageStore.js';

import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/browser.js';   // t/2778: the topic the handlers are registered with
const ID = '220842bf-1111-2222-3333-444455556666';
const png = (w: number, hh: number): Uint8Array => {
  const b = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.write('IHDR', 12, 'ascii'); b.writeUInt32BE(w, 16); b.writeUInt32BE(hh, 20);
  return new Uint8Array(b);
};
const reply = JSON.stringify({ results: [{
  id: 'ov-1', title: 'AI safety lab', creator: 'Someone', url: 'https://img.example/a.png', foreign_landing_url: 'https://openverse.org/image/ov-1',
  license: 'by', license_version: '4.0', tags: [{ name: 'safety' }], width: 1200, height: 600, mature: false,
}] });

const due = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: ID, title: 'AI safety debate', topic: { title: 'AI safety' }, transcript: [{ metadata: { synthesis: { text: 's' } } }], ...extra,
});

let stored: Record<string, unknown> | null;
let saves: unknown[];
let writes: string[];
let fetched: string[];
let storeError: Error | null;
const deps = (over: Partial<PickDeps> = {}): PickDeps => ({
  load: async () => (stored === null ? Promise.reject(new Error(`Debate session not found: ${ID}`)) : JSON.parse(JSON.stringify(stored))),
  // mirrors debateIO.saveServerOwnedFields: only the given fields, only when none of the four is stored yet
  writeFields: async (_id, fields) => {
    const owned = ['lead_image', 'lead_image_attempt', 'round_titles', 'round_titles_attempt'];
    if (!stored || owned.some(f => stored![f] !== undefined)) return false;
    saves.push(fields); stored = { ...stored, ...JSON.parse(JSON.stringify(fields)) }; return true;
  },
  fetch: async (url) => {
    fetched.push(url);
    return url.startsWith('https://api.openverse.org/') ? { ok: true, bytes: new TextEncoder().encode(reply), finalUrl: url } : { ok: true, bytes: png(1200, 600), finalUrl: url };
  },
  store: { write: async (key) => { if (storeError) throw storeError; writes.push(key); } },
  now: () => new Date('2026-12-15T12:00:00Z'),
  ...over,
});
beforeEach(() => { stored = due(); saves = []; writes = []; fetched = []; storeError = null; });

describe('pickDebateLeadImage', () => {
  it('stores the image and writes lead_image and lead_image_attempt into the stored debate', async () => {
    const answer = await pickDebateLeadImage(ID, deps());
    expect(writes).toEqual([`debate-${ID}.lead.png`]);
    expect(saves).toHaveLength(1);
    expect(stored?.lead_image).toMatchObject({ source: 'openverse', blob_key: `debate-${ID}.lead.png`, width: 1200 });
    expect(stored?.lead_image_attempt).toMatchObject({ outcome: 'stored' });
    expect(answer?.lead_image).toEqual(stored?.lead_image);
    expect(answer?.lead_image_attempt).toEqual(stored?.lead_image_attempt);
    expect(stored?.transcript).toBeDefined(); // the rest of the debate is untouched
  });

  it('does nothing and fetches nothing when no synthesis exists', async () => {
    stored = due({ transcript: [{ metadata: {} }] });
    expect(await pickDebateLeadImage(ID, deps())).toBeNull();
    expect(fetched).toEqual([]); expect(saves).toEqual([]);
  });

  it.each([['lead_image', { source: 'openverse' }], ['lead_image_attempt', { at: 'x', outcome: 'no-match' }]])('does nothing when the debate already has %s (once only)', async (k, v) => {
    stored = due({ [k]: v });
    expect(await pickDebateLeadImage(ID, deps())).toBeNull();
    expect(fetched).toEqual([]); expect(saves).toEqual([]);
  });

  it('uses the STORED title for the search, never anything else (the only input is the id)', async () => {
    stored = due({ topic: { title: 'Quantum gardening' } });
    await pickDebateLeadImage(ID, deps());
    expect(fetched[0]).toContain('q=quantum+gardening');
  });

  it('a second call after the first writes the attempt does not fetch again', async () => {
    await pickDebateLeadImage(ID, deps());
    const n = fetched.length;
    expect(await pickDebateLeadImage(ID, deps())).toBeNull();
    expect(fetched.length).toBe(n); expect(saves).toHaveLength(1);
  });

  it('two concurrent calls run one pick', async () => {
    const [a, b] = await Promise.all([pickDebateLeadImage(ID, deps()), pickDebateLeadImage(ID, deps())]);
    expect([a, b].filter(Boolean)).toHaveLength(1);
    expect(saves).toHaveLength(1);
  });

  it('a failed fetch leaves the debate unchanged apart from the attempt', async () => {
    const before = JSON.parse(JSON.stringify(stored));
    const answer = await pickDebateLeadImage(ID, deps({ fetch: async () => ({ ok: false, reason: 'timeout' }) }));
    expect(answer?.lead_image).toBeUndefined();
    expect(stored).toEqual({ ...before, lead_image_attempt: expect.objectContaining({ outcome: 'fetch-failed' }) });
  });

  it('a throwing store is an attempt outcome, not an exception, and no lead_image is recorded', async () => {
    storeError = new Error('disk full');
    const answer = await pickDebateLeadImage(ID, deps());
    expect(answer?.lead_image).toBeUndefined();
    expect(stored?.lead_image).toBeUndefined();
    expect(stored?.lead_image_attempt).toMatchObject({ outcome: 'fetch-failed' });
  });

  it('writes ONLY its two fields (writeFields gets nothing else)', async () => {
    await pickDebateLeadImage(ID, deps());
    expect(Object.keys(saves[0] as object).sort()).toEqual(['lead_image', 'lead_image_attempt']);
  });

  it('answers null when the debate got a record while the pick ran (writeFields refuses)', async () => {
    expect(await pickDebateLeadImage(ID, deps({ writeFields: async () => false }))).toBeNull();
  });

  it('rejects a non-string id and an unknown debate', async () => {
    await expect(pickDebateLeadImage(42, deps())).rejects.toThrow(TypeError);
    stored = null;
    await expect(pickDebateLeadImage(ID, deps())).rejects.toThrow(/not found/);
    expect(fetched).toEqual([]);
  });

  it('releases the in-flight guard after a rejection', async () => {
    stored = null;
    await expect(pickDebateLeadImage(ID, deps())).rejects.toThrow();
    stored = due();
    expect(await pickDebateLeadImage(ID, deps())).not.toBeNull();
  });
});

describe('createDesktopLeadImageWriter', () => {
  let base: string; let tfs: ReturnType<typeof guardedFs>; let debates: string;
  beforeAll(() => { base = fs.mkdtempSync(path.join(os.tmpdir(), 'leadwriter-')); tfs = guardedFs(base); });
  afterAll(() => { tfs.rmSync(base, { recursive: true, force: true }); });
  beforeEach(() => { debates = path.join(base, 'debates'); tfs.rmSync(debates, { recursive: true, force: true }); });
  const meta = { contentType: 'image/png', width: 1, height: 1 };

  const PNG_A = png(1200, 600);

  it('writes the bytes under the key, creating the folder, with no temp file left', async () => {
    await createDesktopLeadImageWriter(debates).write(`debate-${ID}.lead.png`, PNG_A, meta);
    expect([...fs.readFileSync(path.join(debates, `debate-${ID}.lead.png`))]).toEqual([...PNG_A]);
    expect(fs.readdirSync(debates)).toEqual([`debate-${ID}.lead.png`]);
  });

  it('replaces an existing plain file', async () => {
    const w = createDesktopLeadImageWriter(debates);
    await w.write(`debate-${ID}.lead.png`, PNG_A, meta);
    await w.write(`debate-${ID}.lead.png`, png(1300, 700), meta);
    expect(fs.readFileSync(path.join(debates, `debate-${ID}.lead.png`)).readUInt32BE(16)).toBe(1300);
  });

  it.each(['../x.lead.png', 'debate-a.lead.gif', 'debate-a/b.lead.png', 'notes.txt', ''])('refuses the key %j with the shared lead_image_key refusal and writes nothing', async (key) => {
    await expect(createDesktopLeadImageWriter(debates).write(key, PNG_A, meta)).rejects.toMatchObject({ code: 'lead_image_key' });
    expect(fs.existsSync(debates) ? fs.readdirSync(debates) : []).toEqual([]);
  });

  it('applies the shared check: empty, non-image, over 2 MB, over 2400 px and a type that is not the extension are all refused and nothing is written', async () => {
    const w = createDesktopLeadImageWriter(debates);
    const key = `debate-${ID}.lead.png`;
    const big = Buffer.concat([png(1200, 600), Buffer.alloc(2 * 1024 * 1024)]); // header + 2 MB: over the cap
    for (const [bytes, k] of [[new Uint8Array(0), key], [new Uint8Array([1, 2, 3]), key], [new Uint8Array(big), key], [png(2500, 600), key], [PNG_A, `debate-${ID}.lead.jpg`]] as const) {
      await expect(w.write(k, bytes, meta)).rejects.toMatchObject({ code: expect.stringMatching(/^lead_image_(type|size)$/) });
    }
    expect(fs.existsSync(debates) ? fs.readdirSync(debates) : []).toEqual([]);
  });

  it('refuses a folder at the target', async () => {
    tfs.mkdirSync(path.join(debates, `debate-${ID}.lead.png`), { recursive: true });
    await expect(createDesktopLeadImageWriter(debates).write(`debate-${ID}.lead.png`, PNG_A, meta)).rejects.toMatchObject({ code: 'lead_image_store' });
  });
});

describe('registration', () => {
  it('registers pick-debate-lead-image beside get-debate-lead-image', async () => {
    const { registerDebateLeadImageHandler } = await import('../ipc/debateLeadImageHandler.js');
    h.handlers.clear(); registerDebateLeadImageHandler(BUILTIN_AI_CONTEXT);
    expect([...h.handlers.keys()].sort()).toEqual(['get-debate-lead-image', 'pick-debate-lead-image']);
    await expect(h.handlers.get('pick-debate-lead-image')!({}, 42)).rejects.toThrow(TypeError);
  });
});
