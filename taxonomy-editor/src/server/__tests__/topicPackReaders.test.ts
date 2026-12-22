// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi } from 'vitest';
import { createTopicContext } from '../../../../lib/topic/context.js';
import { BUILTIN_AI_MANIFEST } from '../../../../lib/topic/builtinAi.js';
import type { TopicManifest } from '../../../../lib/topic/schema.js';
import { readTaxonomyFileFor, readEdgesFileWithVersionFor, readTaxonomyFileRawWithVersionFor, type TopicReadScope } from '../storage/topicPackReaders.js';

const ctxOf = (id: string, root: string, taxonomyDir: string) =>
  createTopicContext({ ...(BUILTIN_AI_MANIFEST as TopicManifest), topic: { ...(BUILTIN_AI_MANIFEST as TopicManifest).topic, id, taxonomyDir } }, { packRoot: root });

function backendOf(files: Record<string, string>) {
  const reads: string[] = [];
  return {
    reads,
    readFile: vi.fn(async (p: string) => { reads.push(p); return p in files ? files[p] as string : null; }),
    readFileWithVersion: vi.fn(async (p: string) => { reads.push(p); return p in files ? { content: files[p] as string, version: `v:${p}` } : null; }),
    fileExists: vi.fn(async (p: string) => p in files),
  };
}

const rootA = '/data/alpha';
const rootB = '/data/beta';
const a = ctxOf('alpha', rootA, 'taxonomy/Origin');
const b = ctxOf('beta', rootB, 'taxonomy/data');

describe('topic pack readers (t/2172 PR4)', () => {
  const ba = backendOf({ [`${rootA}/taxonomy/Origin/skeptic.json`]: '﻿{"who":"alpha"}', [`${rootA}/taxonomy/Origin/edges.json`]: '{"edges":["a"]}' });
  const bb = backendOf({ [`${rootB}/taxonomy/data/skeptic.json`]: '{"who":"beta"}', [`${rootB}/taxonomy/data/edges.json`]: '{"edges":["b"]}', [`${rootB}/taxonomy/data/cross-cutting.json`]: '{"sit":"fallback"}' });
  const sa: TopicReadScope = { backend: ba, ctx: a };
  const sb: TopicReadScope = { backend: bb, ctx: b };

  it('each topic reads its own pack directory through its own backend', async () => {
    expect(await readTaxonomyFileFor(sa, 'skeptic')).toEqual({ who: 'alpha' }); // BOM stripped
    expect(await readTaxonomyFileFor(sb, 'skeptic')).toEqual({ who: 'beta' });
    expect(await readEdgesFileWithVersionFor(sa)).toEqual({ data: { edges: ['a'] }, version: `v:${rootA}/taxonomy/Origin/edges.json` });
    expect(await readEdgesFileWithVersionFor(sb)).toEqual({ data: { edges: ['b'] }, version: `v:${rootB}/taxonomy/data/edges.json` });
    expect(ba.reads.every((p) => p.startsWith(rootA + '/'))).toBe(true);
    expect(bb.reads.every((p) => p.startsWith(rootB + '/'))).toBe(true);
  });

  it('a missing camp file is the 404 error; a missing edges file is null, an unreadable or unparsable one is pack_file_unreadable; a foreign camp is refused', async () => {
    await expect(readTaxonomyFileFor(sa, 'safetyist')).rejects.toMatchObject({ code: 'TAXONOMY_FILE_NOT_FOUND', httpStatus: 404 });
    expect(await readEdgesFileWithVersionFor({ backend: backendOf({}), ctx: a })).toBeNull();
    await expect(readEdgesFileWithVersionFor({ backend: backendOf({ [`${rootA}/taxonomy/Origin/edges.json`]: '{nope' }), ctx: a })).rejects.toMatchObject({ code: 'pack_file_unreadable', httpStatus: 500 });
    const down = { readFile: vi.fn(async () => { throw Object.assign(new Error('rate limited'), { kind: 'transient' }); }) };
    await expect(readEdgesFileWithVersionFor({ backend: down, ctx: a })).rejects.toMatchObject({ code: 'pack_file_unreadable', httpStatus: 503 });
    const eio = { readFile: vi.fn(async () => { throw new Error('EIO'); }) };
    await expect(readEdgesFileWithVersionFor({ backend: eio, ctx: a })).rejects.toMatchObject({ code: 'pack_file_unreadable', httpStatus: 500 });
    await expect(readTaxonomyFileFor(sa, 'not-a-camp')).rejects.toMatchObject({ code: 'camp_unknown' });
  });

  it('situations: the manifest file, else its fallback when only that exists', async () => {
    expect(await readTaxonomyFileFor(sb, 'situations')).toEqual({ sit: 'fallback' });
    await expect(readTaxonomyFileFor(sa, 'situations')).rejects.toMatchObject({ code: 'TAXONOMY_FILE_NOT_FOUND' });
  });

  it('situations fallback: the manifest file wins when it exists, even if the fallback exists too; when neither exists the manifest path is the 404', async () => {
    const both = backendOf({ [`${rootB}/taxonomy/data/situations.json`]: '{"sit":"primary"}', [`${rootB}/taxonomy/data/cross-cutting.json`]: '{"sit":"fallback"}' });
    expect(await readTaxonomyFileFor({ backend: both, ctx: b }, 'situations')).toEqual({ sit: 'primary' });
    const neither = backendOf({});
    await expect(readTaxonomyFileFor({ backend: neither, ctx: b }, 'situations')).rejects.toMatchObject({ code: 'TAXONOMY_FILE_NOT_FOUND', problem: expect.stringContaining('situations.json') });
  });

  it('situations with a backend that cannot answer fileExists reads the manifest path', async () => {
    const reads: string[] = [];
    const bare = { readFile: vi.fn(async (p: string) => { reads.push(p); return '{"sit":"x"}'; }) };
    expect(await readTaxonomyFileFor({ backend: bare, ctx: b }, 'situations')).toEqual({ sit: 'x' });
    expect(reads).toEqual([`${rootB}/taxonomy/data/situations.json`]);
  });

  it('a backend with no readFileWithVersion still reads the edges file, with the empty version (never stale)', async () => {
    const bare = { readFile: vi.fn(async (p: string) => (p === `${rootA}/taxonomy/Origin/edges.json` ? '{"edges":[1]}' : null)) };
    expect(await readEdgesFileWithVersionFor({ backend: bare, ctx: a })).toEqual({ data: { edges: [1] }, version: '' });
    expect(await readEdgesFileWithVersionFor({ backend: { readFile: vi.fn(async () => null) }, ctx: a })).toBeNull();
  });

  it('resolves a camp by its KEY through the manifest, so a key that differs from the file name works (PA t/2172#10)', async () => {
    const m = BUILTIN_AI_MANIFEST as TopicManifest;
    const renamed = createTopicContext({ ...m, topic: { ...m.topic, id: 'gamma', taxonomyDir: 'taxonomy/g' }, camps: m.camps.map((c) => (c.key === 'skeptic' ? { ...c, taxonomyFile: 'doubters.json' } : c)) }, { packRoot: '/data/gamma' });
    const bg = backendOf({ '/data/gamma/taxonomy/g/doubters.json': '{"who":"gamma"}', '/data/gamma/taxonomy/g/skeptic.json': '{"who":"wrong stem"}' });
    expect(await readTaxonomyFileFor({ backend: bg, ctx: renamed }, 'skeptic')).toEqual({ who: 'gamma' });
    expect(bg.reads).toEqual(['/data/gamma/taxonomy/g/doubters.json']);
  });
});

describe('readTaxonomyFileRawWithVersionFor (t/2170 B2)', () => {
  const files = { [`${rootA}/taxonomy/Origin/skeptic.json`]: '﻿{"who":"alpha"}', [`${rootB}/taxonomy/data/cross-cutting.json`]: '{"sit":"fallback"}' };

  it('a camp key: the raw text with the BOM KEPT, the backend version, pinned to the base ref', async () => {
    const be = backendOf(files);
    expect(await readTaxonomyFileRawWithVersionFor({ backend: be, ctx: a }, 'skeptic')).toEqual({ content: '﻿{"who":"alpha"}', version: `v:${rootA}/taxonomy/Origin/skeptic.json` });
    expect(be.readFileWithVersion).toHaveBeenCalledWith(`${rootA}/taxonomy/Origin/skeptic.json`, { ref: expect.any(String) });
  });

  it('situations takes the fallback path when only that exists; neither is the 404 naming the manifest path', async () => {
    expect(await readTaxonomyFileRawWithVersionFor({ backend: backendOf(files), ctx: b }, 'situations')).toEqual({ content: '{"sit":"fallback"}', version: `v:${rootB}/taxonomy/data/cross-cutting.json` });
    await expect(readTaxonomyFileRawWithVersionFor({ backend: backendOf({}), ctx: b }, 'situations')).rejects.toMatchObject({ code: 'TAXONOMY_FILE_NOT_FOUND', httpStatus: 404, problem: expect.stringContaining('situations.json') });
  });

  it('an unknown camp is camp_unknown; an absent camp file is the 404', async () => {
    await expect(readTaxonomyFileRawWithVersionFor({ backend: backendOf(files), ctx: a }, 'not-a-camp')).rejects.toMatchObject({ code: 'camp_unknown' });
    await expect(readTaxonomyFileRawWithVersionFor({ backend: backendOf(files), ctx: a }, 'safetyist')).rejects.toMatchObject({ code: 'TAXONOMY_FILE_NOT_FOUND', httpStatus: 404 });
  });

  it('a backend that cannot version returns an empty version; absent there is the 404 too', async () => {
    const bare = { readFile: vi.fn(async (p: string) => (p in files ? files[p] as string : null)) };
    expect(await readTaxonomyFileRawWithVersionFor({ backend: bare, ctx: a }, 'skeptic')).toEqual({ content: '﻿{"who":"alpha"}', version: '' });
    await expect(readTaxonomyFileRawWithVersionFor({ backend: bare, ctx: a }, 'safetyist')).rejects.toMatchObject({ code: 'TAXONOMY_FILE_NOT_FOUND' });
  });
});
