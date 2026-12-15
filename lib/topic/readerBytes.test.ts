// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node
// t/2204 (ADR-0004 section 4 condition 2): the readers of lib/topic can read BYTES, through the same containment as text. Every case below runs for both
// `readText` and `readBytes` and must give the same refusal code, so a binary file (the synthetic embeddings) cannot reach outside the pack by a link.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ActionableError } from '../debate/errors.js';
import { createBackendTopicReader, createFsTopicReader } from './index.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });
const tmp = (): string => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'topic-bytes-')); dirs.push(d); return d; };
const linkDir = (target: string, link: string): void => { fs.symlinkSync(target, link, 'junction'); };

/** The bytes of a binary file that is not valid UTF-8 (an .npy header starts 0x93 'NUMPY'). */
const BINARY = new Uint8Array([0x93, 0x4e, 0x55, 0x4d, 0x50, 0x59, 0x00, 0xff, 0xfe, 0x80]);

type Read = 'readText' | 'readBytes';
const READS: Read[] = ['readText', 'readBytes'];

describe('the fs reader reads bytes', () => {
  it('returns the exact bytes of a binary file, which readText would corrupt', async () => {
    const root = tmp();
    fs.mkdirSync(path.join(root, 'synthetic'));
    fs.writeFileSync(path.join(root, 'synthetic', 'embeddings_abc.npy'), BINARY);
    const r = createFsTopicReader(root);
    const bytes = await r.readBytes('synthetic/embeddings_abc.npy');
    expect(bytes).toBeInstanceOf(Uint8Array);
    expect([...(bytes as Uint8Array)]).toEqual([...BINARY]);
    expect(await r.readText('synthetic/embeddings_abc.npy')).not.toBe(Buffer.from(BINARY).toString('latin1'));
  });

  it('returns null for a missing file, text and bytes alike', async () => {
    const r = createFsTopicReader(tmp());
    for (const read of READS) expect(await r[read]('nothing/here.json'), read).toBeNull();
  });

  it('reads text files as bytes too (the bytes of a JSON file are its UTF-8)', async () => {
    const root = tmp();
    fs.writeFileSync(path.join(root, 'a.json'), '{"é":1}');
    expect(Buffer.from(await createFsTopicReader(root).readBytes('a.json') as Uint8Array).toString('utf8')).toBe('{"é":1}');
  });

  it.each(READS)('%s refuses a bad path lexically (.., absolute, backslash, device name) with pack_path_invalid', async (read) => {
    const r = createFsTopicReader(tmp());
    for (const bad of ['../x.json', '/etc/passwd', 'a\\b.json', 'con.json', 'a//b.json', '']) {
      await expect(r[read](bad), `${read} ${bad}`).rejects.toMatchObject({ code: 'pack_path_invalid' });
    }
  });

  it.each(READS)('%s refuses a link inside the pack that leaves it: pack_path_escapes', async (read) => {
    const root = tmp(); const outside = tmp();
    fs.writeFileSync(path.join(outside, 'secret.npy'), BINARY);
    fs.writeFileSync(path.join(outside, 'secret.json'), '{}');
    linkDir(outside, path.join(root, 'out'));
    await expect(createFsTopicReader(root)[read]('out/secret.npy')).rejects.toMatchObject({ code: 'pack_path_escapes' });
    await expect(createFsTopicReader(root)[read]('out/secret.json')).rejects.toMatchObject({ code: 'pack_path_escapes' });
  });

  it.each(READS)('%s refuses a link to a sibling directory whose name starts with the pack root name', async (read) => {
    const parent = tmp();
    const root = path.join(parent, 'pack'); const sibling = path.join(parent, 'pack-evil');
    fs.mkdirSync(root); fs.mkdirSync(sibling);
    fs.writeFileSync(path.join(sibling, 'x.npy'), BINARY);
    linkDir(sibling, path.join(root, 'out'));
    await expect(createFsTopicReader(root)[read]('out/x.npy')).rejects.toMatchObject({ code: 'pack_path_escapes' });
  });

  it.each(READS)('%s refuses a link into a .git directory of the pack root: pack_path_forbidden', async (read) => {
    const root = tmp();
    fs.mkdirSync(path.join(root, '.git'));
    fs.writeFileSync(path.join(root, '.git', 'config'), BINARY);
    linkDir(path.join(root, '.git'), path.join(root, 'repo'));
    await expect(createFsTopicReader(root)[read]('repo/config')).rejects.toMatchObject({ code: 'pack_path_forbidden' });
  });

  it.each(READS)('%s follows a link that stays inside the pack', async (read) => {
    const root = tmp();
    fs.mkdirSync(path.join(root, 'inner'));
    fs.writeFileSync(path.join(root, 'inner', 'a.npy'), BINARY);
    linkDir(path.join(root, 'inner'), path.join(root, 'shortcut'));
    expect(await createFsTopicReader(root)[read]('shortcut/a.npy')).not.toBeNull();
  });

  it('refuses with an ActionableError carrying a goal and next steps, for bytes as for text', async () => {
    const root = tmp(); const outside = tmp();
    fs.writeFileSync(path.join(outside, 's.npy'), BINARY);
    linkDir(outside, path.join(root, 'out'));
    const err = await createFsTopicReader(root).readBytes('out/s.npy').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ActionableError);
    expect((err as ActionableError).nextSteps.length).toBeGreaterThan(0);
    expect((err as ActionableError).location).toBe('lib/topic/reader.ts');
  });
});

describe('the backend reader reads bytes', () => {
  const textRead = async (p: string): Promise<string | null> => `text:${p}`;

  it('passes the base-prefixed path and the ref to the bytes read, and applies the lexical check first', async () => {
    const seen: [string, unknown][] = [];
    const r = createBackendTopicReader(textRead, { base: '/pack-root/', readBytes: async (p, o) => { seen.push([p, o]); return BINARY; } });
    expect(await r.readBytes('synthetic/e.npy', { ref: 'main' })).toBe(BINARY);
    expect(await r.readBytes('a.npy')).toBe(BINARY);
    expect(seen).toEqual([['pack-root/synthetic/e.npy', { ref: 'main' }], ['pack-root/a.npy', {}]]);
    expect(() => r.readBytes('../x.npy')).toThrow(ActionableError);
    expect(() => r.readBytes('con.npy')).toThrow(ActionableError);
    expect(seen).toHaveLength(2);
  });

  it('with no base the path is passed as it is, and a null from the backend is null', async () => {
    const seen: string[] = [];
    const r = createBackendTopicReader(textRead, { readBytes: async (p) => { seen.push(p); return null; } });
    expect(await r.readBytes('a.npy')).toBeNull();
    expect(seen).toEqual(['a.npy']);
  });

  it('without a bytes read it refuses with pack_bytes_unsupported (never reads text as bytes), and readText still works', async () => {
    const r = createBackendTopicReader(textRead, { base: 'b' });
    expect(() => r.readBytes('a.npy')).toThrow(expect.objectContaining({ code: 'pack_bytes_unsupported' }));
    expect(await r.readText('a.json')).toBe('text:b/a.json');
  });

  it('the lexical check comes before the missing-bytes refusal (a bad path is pack_path_invalid, not pack_bytes_unsupported)', () => {
    const r = createBackendTopicReader(textRead);
    expect(() => r.readBytes('../x')).toThrow(expect.objectContaining({ code: 'pack_path_invalid' }));
  });

  it('the text read is unchanged: base prefix, ref, lexical check', async () => {
    const seen: [string, unknown][] = [];
    const r = createBackendTopicReader(async (p, o) => { seen.push([p, o]); return 'x'; }, { base: '/b/' });
    expect(await r.readText('t.json', { ref: 'r' })).toBe('x');
    expect(seen).toEqual([['b/t.json', { ref: 'r' }]]);
    expect(() => r.readText('../x')).toThrow(ActionableError);
  });
});
