// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2249: the desktop store behind readLeadImage. Own temp folder, guarded writes (t/2240).

import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { ActionableError } from '../../../../lib/debate/errors.js';
import { guardedFs } from '../../../../lib/electron-shared/__tests__/tempRootGuard.js';
import { createDesktopLeadImageStore, LEAD_IMAGE_BLOB_KEY } from '../leadImageStore.js';

const ID = '220842bf-1111-2222-3333-444455556666';
const KEY = `debate-${ID}.lead.jpg`;
const CAP = 2 * 1024 * 1024;
let base: string;
let debates: string;
let tfs: ReturnType<typeof guardedFs>;

beforeAll(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'leadstore-'));
  tfs = guardedFs(base);
});
afterAll(() => { tfs.rmSync(base, { recursive: true, force: true }); });
beforeEach(() => {
  debates = path.join(base, 'debates');
  tfs.rmSync(debates, { recursive: true, force: true });
  tfs.mkdirSync(debates, { recursive: true });
});
const put = (name: string, body: Buffer | string): void => tfs.writeFileSync(path.join(debates, name), body);

describe('createDesktopLeadImageStore().read', () => {
  it('returns the bytes of the stored copy', async () => {
    const bytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
    put(KEY, bytes);
    const out = await createDesktopLeadImageStore(debates).read(KEY, CAP);
    expect(Buffer.from(out as Uint8Array)).toEqual(bytes);
  });

  it('answers null when the file is absent, or the debates folder is', async () => {
    expect(await createDesktopLeadImageStore(debates).read(KEY, CAP)).toBeNull();
    expect(await createDesktopLeadImageStore(path.join(base, 'nope')).read(KEY, CAP)).toBeNull();
  });

  it.each(['../x.lead.jpg', 'debate-a/b.lead.jpg', 'debate-a\\b.lead.jpg', 'debate-.lead.jpg', 'debate-a.lead.gif', 'debate-a.lead.jpg.exe',
    'DEBATE-a.lead.jpg', 'debate-a.lead.JPG', '', 'debate-a.lead.jpg\n', 'other-a.lead.jpg', '/etc/passwd', 'C:\\Windows\\win.ini'])(
    'refuses the key %j before touching the disk', async (bad) => {
      await expect(createDesktopLeadImageStore(debates).read(bad, CAP)).rejects.toThrow(ActionableError);
    });

  it('refuses a non-string key', async () => {
    await expect(createDesktopLeadImageStore(debates).read(undefined as unknown as string, CAP)).rejects.toThrow(/is not debate-/);
  });

  it('accepts all three extensions (the pattern, not the content, decides)', async () => {
    for (const ext of ['jpg', 'png', 'webp']) {
      put(`debate-x1.lead.${ext}`, 'abc');
      expect(await createDesktopLeadImageStore(debates).read(`debate-x1.lead.${ext}`, CAP)).not.toBeNull();
    }
  });

  it('refuses a file over the cap by its size, and reads one exactly at the cap', async () => {
    put(KEY, Buffer.alloc(11));
    // the size check comes from the open handle BEFORE the file is read: the message names the size, not a read that grew
    await expect(createDesktopLeadImageStore(debates).read(KEY, 10)).rejects.toThrow(/ is 11 bytes, over the 10-byte cap/);
    put(KEY, Buffer.alloc(10));
    expect((await createDesktopLeadImageStore(debates).read(KEY, 10))?.byteLength).toBe(10);
  });

  it('refuses a file that grew while it was read (the size the OPEN handle reported is the limit)', async () => {
    put(KEY, Buffer.alloc(8)); // really 8 bytes on disk ...
    const real = fs.fstatSync;
    const spy = vi.spyOn(fs, 'fstatSync').mockImplementation(((fd: number, o?: unknown) => { const st = real(fd, o as never) as fs.Stats; return Object.assign(Object.create(Object.getPrototypeOf(st)), st, { size: 5 }); }) as typeof fs.fstatSync); // ... but the handle said 5
    try { await expect(createDesktopLeadImageStore(debates).read(KEY, 10)).rejects.toThrow(/grew past the 5 bytes/); } finally { spy.mockRestore(); }
  });

  it('opens the file once: the read goes through the descriptor, not a second open of the path', async () => {
    put(KEY, 'abc');
    const read = vi.spyOn(fs, 'readFileSync');
    const open = vi.spyOn(fs, 'openSync');
    try {
      expect(Buffer.from((await createDesktopLeadImageStore(debates).read(KEY, 10))!).toString()).toBe('abc');
      expect(open.mock.calls.filter(c => String(c[0]).endsWith(KEY))).toHaveLength(1);
      expect(read.mock.calls.filter(c => String(c[0]).endsWith(KEY))).toHaveLength(0);
    } finally { read.mockRestore(); open.mockRestore(); }
  });

  it.each(['ELOOP', 'EMLINK'])('maps the %s that O_NOFOLLOW raises on a link to the plain-file refusal (every platform, no link permission needed)', async (code) => {
    put(KEY, 'abc');
    const real = fs.openSync;
    const spy = vi.spyOn(fs, 'openSync').mockImplementation(((f: fs.PathLike, ...rest: unknown[]) => {
      if (String(f).endsWith(KEY)) throw Object.assign(new Error(`${code}: too many symbolic links`), { code });
      return (real as (...a: unknown[]) => number)(f, ...rest);
    }) as typeof fs.openSync);
    try { await expect(createDesktopLeadImageStore(debates).read(KEY, 10)).rejects.toMatchObject({ code: 'lead_image_store', problem: expect.stringMatching(/not a plain file/) }); } finally { spy.mockRestore(); }
  });

  it('closes the handle exactly once per read: after a success and after each refusal (Quality, t/2296)', async () => {
    put(KEY, 'abc');
    const close = vi.spyOn(fs, 'closeSync'); // after the fixture write, whose own handle closes would count
    try {
      await createDesktopLeadImageStore(debates).read(KEY, 10);
      expect(close).toHaveBeenCalledTimes(1);
      put(KEY, Buffer.alloc(11));
      close.mockClear();
      await expect(createDesktopLeadImageStore(debates).read(KEY, 10)).rejects.toThrow(/over the 10-byte cap/); // refused after the open
      expect(close).toHaveBeenCalledTimes(1);
      close.mockClear();
      await expect(createDesktopLeadImageStore(debates).read('debate-nope.lead.jpg', 10)).resolves.toBeNull(); // never opened: nothing to close
      expect(close).toHaveBeenCalledTimes(0);
    } finally { close.mockRestore(); }
  });

  it('lets an error that is not a missing file or a link through (EACCES)', async () => {
    put(KEY, 'abc');
    const spy = vi.spyOn(fs, 'openSync').mockImplementation((() => { throw Object.assign(new Error('EACCES'), { code: 'EACCES' }); }) as typeof fs.openSync);
    try { await expect(createDesktopLeadImageStore(debates).read(KEY, 10)).rejects.toThrow(/EACCES/); } finally { spy.mockRestore(); }
  });

  it('refuses a folder with the file name', async () => {
    tfs.mkdirSync(path.join(debates, KEY));
    await expect(createDesktopLeadImageStore(debates).read(KEY, CAP)).rejects.toThrow(/not a plain file/);
  });

  it('refuses a link to a file outside the debates folder', async (ctx) => {
    const secret = path.join(base, 'secret.jpg');
    tfs.writeFileSync(secret, Buffer.from([0xff, 0xd8, 0xff]));
    try { fs.symlinkSync(secret, path.join(debates, KEY), 'file'); } catch { ctx.skip(); return; } // no permission to create links here
    await expect(createDesktopLeadImageStore(debates).read(KEY, CAP)).rejects.toThrow(/not a plain file/);
  });

  it('refuses a debates folder that is itself a link out of the data root only when the file resolves outside it', async (ctx) => {
    const real = path.join(base, 'real-debates');
    tfs.mkdirSync(real);
    tfs.writeFileSync(path.join(real, KEY), 'abc');
    const linked = path.join(base, 'linked-debates');
    try { fs.symlinkSync(real, linked, 'junction'); } catch { ctx.skip(); return; }
    try {
      // The folder the app configured is a junction; the file inside it really lives under that folder's target: that is inside.
      expect(await createDesktopLeadImageStore(linked).read(KEY, CAP)).not.toBeNull();
    } finally { tfs.rmSync(linked, { force: true }); }
  });

  it('writes nothing: the debates folder holds exactly what the test put there', async () => {
    put(KEY, 'abc');
    await createDesktopLeadImageStore(debates).read(KEY, CAP);
    await createDesktopLeadImageStore(debates).read(`debate-other.lead.png`, CAP);
    expect(fs.readdirSync(debates)).toEqual([KEY]);
  });

  it('carries the code lead_image_store on its refusals', async () => {
    try { await createDesktopLeadImageStore(debates).read('nope', CAP); expect.unreachable(); } catch (e) { expect((e as ActionableError).code).toBe('lead_image_store'); }
  });
});

describe('LEAD_IMAGE_BLOB_KEY', () => {
  it('is the pattern the lib helper enforces', () => {
    expect(LEAD_IMAGE_BLOB_KEY.source).toBe('^debate-[A-Za-z0-9_-]+\\.lead\\.(jpg|png|webp)$');
  });
});
