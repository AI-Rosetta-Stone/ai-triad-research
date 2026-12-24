// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node
// The safe path for a topic's files (t/3187), with real links: junctions on Windows, directory symlinks elsewhere (neither needs
// elevation). A FILE symlink does need it on Windows, so those cases run where the system lets the test make one.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import { ActionableError } from '../debate/errors.js';
import * as files from './packFiles.js';

let base: string;
let pack: string;
let outside: string;
let canLinkFiles = true;

const linkDir = (target: string, at: string): void => fs.symlinkSync(target, at, 'junction');

beforeAll(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'packfiles-'));
  pack = path.join(base, 'pack');
  outside = path.join(base, 'outside');
  for (const d of [path.join(pack, 'taxonomy'), path.join(pack, '.git'), outside]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(pack, 'taxonomy', 'a.json'), 'inside');
  fs.writeFileSync(path.join(pack, '.git', 'config'), 'remote');
  fs.writeFileSync(path.join(outside, 'secret.json'), 'outside');
  linkDir(outside, path.join(pack, 'escape'));
  linkDir(path.join(pack, '.git'), path.join(pack, 'repo'));
  linkDir(path.join(pack, 'taxonomy'), path.join(pack, 'inner'));
  try { fs.symlinkSync(path.join(outside, 'secret.json'), path.join(pack, 'linked.json'), 'file'); } catch { canLinkFiles = false; }
});
afterAll(() => { fs.rmSync(base, { recursive: true, force: true }); });

const codeOf = async (run: () => unknown): Promise<string | undefined> => {
  try { await run(); } catch (e) { return (e as ActionableError).code; }
  return undefined;
};

const BAD_PATHS = ['', '../x', 'a/../../x', './a', 'a//b', '/a', 'C:/a', 'a\\b', '.git/config', 'a/.GIT/x', 'git~1/config', 'a./b', 'a /b', 'con.json', 'a/nul', 'a.json:stream', 'a\u0000b'];

const READERS = [
  ['sync', (p: string) => files.readPackFileSync(pack, p)],
  ['async', (p: string) => files.readPackFile(pack, p)],
] as const;
const WRITERS = [
  ['sync', (p: string, d: string) => files.writePackFileSync(pack, p, d), (p: string) => files.removePackFileSync(pack, p)],
  ['async', (p: string, d: string) => files.writePackFile(pack, p, d), (p: string) => files.removePackFile(pack, p)],
] as const;

describe('the lexical rule', () => {
  it.each(BAD_PATHS)('refuses %j', async (p) => {
    expect(await codeOf(() => files.assertSafeRelativePath(p))).toBe(files.PACK_PATH_FORBIDDEN);
  });
  it.each(['taxonomy/a.json', '.gitattributes', `claims/v2/${'n'.repeat(90)}-2026/enrich/entities.00e27990e71e.jsonl`, 'sources/A Name (v2)/raw.pdf'])('allows %j', (p) => {
    expect(files.assertSafeRelativePath(p).join('/')).toBe(p);
  });
});

describe.each(READERS)('reads (%s)', (_name, read) => {
  it('reads a file, through a link that stays inside too, and gives null for none', async () => {
    expect(String(await read('taxonomy/a.json'))).toBe('inside');
    expect(String(await read('inner/a.json'))).toBe('inside');
    expect(await read('taxonomy/missing.json')).toBeNull();
    expect(await read('taxonomy/a.json/under-a-file')).toBeNull();
  });
  it('refuses a junction that leaves the folder or reaches .git', async () => {
    expect(await codeOf(() => read('escape/secret.json'))).toBe(files.PACK_PATH_ESCAPES);
    expect(await codeOf(() => read('repo/config'))).toBe(files.PACK_PATH_FORBIDDEN);
  });
  it('refuses a file link that leaves the folder', async (ctx) => {
    if (!canLinkFiles) ctx.skip();
    expect(await codeOf(() => read('linked.json'))).toBe(files.PACK_PATH_ESCAPES);
  });
});

describe.each(WRITERS)('writes and deletes (%s)', (name, write, remove) => {
  it('writes, overwrites and deletes a file, making its folders and leaving no temporary file', async () => {
    const p = `new-${name}/deep/b.json`;
    await write(p, 'one');
    await write(p, 'two');
    expect(fs.readFileSync(path.join(pack, p), 'utf8')).toBe('two');
    expect(fs.readdirSync(path.join(pack, `new-${name}`, 'deep'))).toEqual(['b.json']);
    await remove(p);
    await remove(p);
    expect(fs.existsSync(path.join(pack, p))).toBe(false);
  });
  it('writes several files at once into folders none of them finds', async () => {
    const names = ['1', '2', '3', '4', '5', '6'];
    await Promise.all(names.map(async (n) => write(`parallel-${name}/x/y/${n}.json`, n)));
    expect(fs.readdirSync(path.join(pack, `parallel-${name}`, 'x', 'y')).sort()).toEqual(names.map((n) => `${n}.json`));
  });
  it.each(['escape/secret.json', 'repo/config', 'inner/a.json', 'escape/new/file.json'])('refuses to write or delete through the link in %s', async (p) => {
    expect(await codeOf(() => write(p, 'changed'))).toBe(files.PACK_PATH_ESCAPES);
    expect(await codeOf(() => remove(p.replace('/new/file.json', '/secret.json')))).toBe(files.PACK_PATH_ESCAPES);
    expect(fs.readdirSync(outside)).toEqual(['secret.json']);
    expect(fs.readFileSync(path.join(outside, 'secret.json'), 'utf8')).toBe('outside');
    expect(fs.readFileSync(path.join(pack, '.git', 'config'), 'utf8')).toBe('remote');
    expect(fs.readFileSync(path.join(pack, 'taxonomy', 'a.json'), 'utf8')).toBe('inside');
  });
  it('refuses a target that is itself a file link', async (ctx) => {
    if (!canLinkFiles) ctx.skip();
    expect(await codeOf(() => write('linked.json', 'changed'))).toBe(files.PACK_PATH_ESCAPES);
    expect(fs.readFileSync(path.join(outside, 'secret.json'), 'utf8')).toBe('outside');
  });
});

it('escapes a refused path in the message', () => {
  let message = '';
  try { files.assertSafeRelativePath('a\nforged line'); } catch (e) { message = (e as ActionableError).problem; }
  expect(message).toContain('"a\\nforged line"');
});

describe('the pack folder itself', () => {
  it('may be reached through a link', () => {
    const alias = path.join(base, 'alias');
    linkDir(pack, alias);
    expect(String(files.readPackFileSync(alias, 'taxonomy/a.json'))).toBe('inside');
    files.writePackFileSync(alias, 'alias.json', 'x');
    expect(fs.readFileSync(path.join(pack, 'alias.json'), 'utf8')).toBe('x');
    expect(files.listPackDirSync(alias, 'taxonomy')).toEqual(['a.json']);
  });
});

describe.each(WRITERS)('a host\'s rename (%s)', (name) => {
  const writeWith = (p: string, rename: (from: string, to: string) => void) =>
    name === 'sync' ? files.writePackFileSync(pack, p, 'by host', rename) : files.writePackFile(pack, p, 'by host', rename);

  it('moves the temporary file onto the target', async () => {
    const seen: string[][] = [];
    await writeWith(`host-${name}.json`, (from, to) => { seen.push([from, to]); fs.renameSync(from, to); });
    expect(seen).toHaveLength(1);
    expect(path.basename(seen[0][1])).toBe(`host-${name}.json`);
    expect(fs.readFileSync(path.join(pack, `host-${name}.json`), 'utf8')).toBe('by host');
  });
  it('leaves no temporary file when it throws', async () => {
    await expect(async () => writeWith(`held-${name}.json`, () => { throw new Error('held'); })).rejects.toThrow('held');
    expect(fs.readdirSync(pack).filter((f) => f.startsWith(`held-${name}`))).toEqual([]);
  });
  it('is not called for a refused path', async () => {
    let called = false;
    expect(await codeOf(() => writeWith('escape/x.json', () => { called = true; }))).toBe(files.PACK_PATH_ESCAPES);
    expect(called).toBe(false);
  });
});

it('refuses an asynchronous rename in the synchronous writer', () => {
  expect(() => files.writePackFileSync(pack, 'async-rename.json', 'x', async () => {})).toThrow(/asynchronous rename/);
  expect(fs.readdirSync(pack).filter((f) => f.startsWith('async-rename'))).toEqual([]);
});
