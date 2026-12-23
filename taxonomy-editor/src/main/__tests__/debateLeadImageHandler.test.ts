// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2249 (t/2243): the desktop read of a debate's stored lead image. The real lib helpers (validateLeadImage, readLeadImage) and the real
// desktop store run over a guarded temp folder; only the session loader and the recorder are faked. The data root is a stub.

vi.mock('../ipc/trustedHandle.js', () => import('./trustedPassThrough.js')); // t/995: handler-logic test; the real guard is tested centrally
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createHash } from 'crypto';

const h = vi.hoisted(() => ({
  handlers: new Map<string, (...a: unknown[]) => unknown>(),
  session: null as unknown,
  loaded: [] as unknown[],
  recorded: [] as { level?: string; message?: string }[],
  root: '',
}));

vi.mock('electron', () => ({ ipcMain: { handle: (ch: string, fn: (...a: unknown[]) => unknown) => { h.handlers.set(ch, fn); } } }));
vi.mock('../debateIO.js', () => ({ loadDebateSession: async (id: unknown) => { h.loaded.push(id); return h.session; }, getDebatesDir: (): string => path.join(h.root, 'debates') }));
vi.mock('../fileIO.js', () => ({ getDataRootPath: (): string => h.root }));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: (e: { level?: string; message?: string }) => { h.recorded.push(e); } }) }));

import { ActionableError } from '../../../../lib/debate/errors.js';
import { leadImageBlobKey } from '../../../../lib/debate/leadImageCredit.js';
import { guardedFs } from '../../../../lib/electron-shared/__tests__/tempRootGuard.js';
import { getDebateLeadImage, registerDebateLeadImageHandler } from '../ipc/debateLeadImageHandler.js';

import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/browser.js';   // t/2778: the topic the handlers are registered with
const ID = '220842bf-1111-2222-3333-444455556666';
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('jfif-bytes')]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('png')]);
let base: string;
let debates: string;
let tfs: ReturnType<typeof guardedFs>;

const record = (bytes: Buffer, over: Record<string, unknown> = {}, contentType = 'image/jpeg'): Record<string, unknown> => ({
  source: 'openverse', openverse_id: 'ov-1', title: 'A photo', creator: 'Someone', license: 'by', license_version: '4.0',
  license_url: 'https://creativecommons.org/licenses/by/4.0/', landing_url: 'https://openverse.org/image/ov-1', query: 'ai safety',
  matched_terms: ['ai', 'safety'], alt: 'AI safety', content_type: contentType, bytes: bytes.length, width: 1200, height: 600,
  sha256: createHash('sha256').update(bytes).digest('hex'), blob_key: leadImageBlobKey(ID, contentType as 'image/jpeg'), stored_at: '2026-12-15T10:00:00Z', ...over,
});

beforeAll(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'leadhandler-'));
  tfs = guardedFs(base);
  h.root = base;
});
afterAll(() => { tfs.rmSync(base, { recursive: true, force: true }); });
beforeEach(() => {
  debates = path.join(base, 'debates');
  tfs.rmSync(debates, { recursive: true, force: true });
  tfs.mkdirSync(debates, { recursive: true });
  h.session = null; h.loaded = []; h.recorded = []; h.handlers.clear();
});
const put = (name: string, body: Buffer): void => tfs.writeFileSync(path.join(debates, name), body);

describe('getDebateLeadImage', () => {
  it('returns the stored copy as a data URI', async () => {
    put(`debate-${ID}.lead.jpg`, JPEG);
    h.session = { lead_image: record(JPEG) };
    expect(await getDebateLeadImage(ID, debates)).toEqual({ image: `data:image/jpeg;base64,${JPEG.toString('base64')}` });
    expect(h.loaded).toEqual([ID]);
    expect(h.recorded).toEqual([]);
  });

  it('serves a PNG under its own type', async () => {
    put(`debate-${ID}.lead.png`, PNG);
    h.session = { lead_image: record(PNG, {}, 'image/png') };
    expect((await getDebateLeadImage(ID, debates))?.image).toMatch(/^data:image\/png;base64,/);
  });

  it.each([[undefined], [null]])('a debate with lead_image %j shows nothing and records nothing', async (li) => {
    h.session = { lead_image: li, topic: { title: 't' } };
    expect(await getDebateLeadImage(ID, debates)).toBeNull();
    expect(h.recorded).toEqual([]);
  });

  it('a debate session that is itself null shows nothing', async () => {
    h.session = null;
    expect(await getDebateLeadImage(ID, debates)).toBeNull();
  });

  it('an invalid record shows nothing and records a warning naming the problem', async () => {
    put(`debate-${ID}.lead.jpg`, JPEG);
    h.session = { lead_image: record(JPEG, { license: 'by-nc' }) };
    expect(await getDebateLeadImage(ID, debates)).toBeNull();
    expect(h.recorded).toHaveLength(1);
    expect(h.recorded[0].level).toBe('warn');
    expect(h.recorded[0].message).toMatch(/invalid.*license/);
  });

  it("a record that names another debate's file is invalid, so that file is never read", async () => {
    put('debate-other.lead.jpg', JPEG);
    h.session = { lead_image: record(JPEG, { blob_key: 'debate-other.lead.jpg' }) };
    expect(await getDebateLeadImage(ID, debates)).toBeNull();
    expect(h.recorded[0].message).toMatch(/invalid.*blob_key/);
  });

  it('a missing stored copy shows nothing and records a warning', async () => {
    h.session = { lead_image: record(JPEG) };
    expect(await getDebateLeadImage(ID, debates)).toBeNull();
    // the store records its own warn (the open failed with ENOENT) and the handler records the one the view's owner reads
    expect(h.recorded).toHaveLength(2);
    expect(h.recorded.map(r => r.level)).toEqual(['warn', 'warn']);
    expect(h.recorded.some(r => /is missing/.test(r.message ?? ''))).toBe(true);
  });

  it.each([
    ['a different size', (b: Buffer) => record(b, { bytes: b.length + 1 }), 'lead_image_size'],
    ['a different content', (b: Buffer) => record(b, { sha256: 'a'.repeat(64) }), 'lead_image_sha'],
  ])('%s rejects with the lib refusal', async (_n, mk, code) => {
    put(`debate-${ID}.lead.jpg`, JPEG);
    h.session = { lead_image: mk(JPEG) };
    await expect(getDebateLeadImage(ID, debates)).rejects.toMatchObject({ code });
  });

  it('bytes that are not the recorded type reject with lead_image_type', async () => {
    const html = Buffer.from('<html>not an image</html>');
    put(`debate-${ID}.lead.jpg`, html);
    h.session = { lead_image: record(html) };
    await expect(getDebateLeadImage(ID, debates)).rejects.toMatchObject({ code: 'lead_image_type' });
  });

  it('refuses a debate id that is not a string', async () => {
    for (const bad of [undefined, null, 42, {}, ['a']]) await expect(getDebateLeadImage(bad, debates)).rejects.toThrow(/must be a string/);
    expect(h.loaded).toEqual([]);
  });

  it('does not write anything: the debates folder holds exactly what the test put there', async () => {
    put(`debate-${ID}.lead.jpg`, JPEG);
    h.session = { lead_image: record(JPEG) };
    await getDebateLeadImage(ID, debates);
    expect(fs.readdirSync(debates)).toEqual([`debate-${ID}.lead.jpg`]);
  });

  it('a store refusal (a link where the file should be) rejects with an ActionableError', async (ctx) => {
    const secret = path.join(base, 'secret.jpg');
    tfs.writeFileSync(secret, JPEG);
    try { fs.symlinkSync(secret, path.join(debates, `debate-${ID}.lead.jpg`), 'file'); } catch { ctx.skip(); return; }
    h.session = { lead_image: record(JPEG) };
    await expect(getDebateLeadImage(ID, debates)).rejects.toThrow(ActionableError);
  });
});

describe('registerDebateLeadImageHandler', () => {
  it('registers get-debate-lead-image always (no flag) and reads <data root>/debates', async () => {
    registerDebateLeadImageHandler(BUILTIN_AI_CONTEXT);
    expect([...h.handlers.keys()].sort()).toEqual(['get-debate-lead-image', 'pick-debate-lead-image']); // t/2278 adds the pick channel
    put(`debate-${ID}.lead.jpg`, JPEG);
    h.session = { lead_image: record(JPEG) };
    expect(await h.handlers.get('get-debate-lead-image')!({ sender: {} }, ID)).toMatchObject({ image: expect.stringMatching(/^data:image\/jpeg;base64,/) });
  });

  it('reads the debates folder of the data root, not the data root itself', async () => {
    registerDebateLeadImageHandler(BUILTIN_AI_CONTEXT);
    put(`debate-${ID}.lead.jpg`, JPEG);
    tfs.writeFileSync(path.join(base, `debate-${ID}.lead.jpg`), JPEG);
    tfs.rmSync(path.join(debates, `debate-${ID}.lead.jpg`));
    h.session = { lead_image: record(JPEG) };
    expect(await h.handlers.get('get-debate-lead-image')!({ sender: {} }, ID)).toBeNull(); // the copy in the data root is not the one
  });
});
