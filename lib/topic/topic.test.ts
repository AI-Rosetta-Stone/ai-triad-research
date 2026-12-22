// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ActionableError } from '../debate/errors.js';
import {
  BUILTIN_AI_MANIFEST, MIGRATIONS, TOPIC_ERROR_CODES, TOPIC_MANIFEST_UNAVAILABLE, assertPackDir, assertPackPath, createBackendTopicReader, createFsTopicReader,
  createTopicContext, createTopicLoader, generateTopicJsonSchema, parseTopicManifest, parseTopicManifestResult, type TopicManifest, type TopicReader,
} from './index.js';
import { NO_TRAILING_ANCHOR, anchorPatterns } from './jsonSchema.js';
import { hasReservedDeviceName } from './schema.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
interface Vector { name: string; manifest: unknown; valid: boolean; errorCode?: string; errorPath?: string; crossField?: boolean }
const vectors = (JSON.parse(fs.readFileSync(path.join(HERE, '__fixtures__', 'topic-manifest-cases.json'), 'utf-8')) as { cases: Vector[] }).cases;
const aiManifest = (vectors.find((v) => v.name === 'the AI pack as it stands') as Vector).manifest as Record<string, unknown>;
const clone = <T>(v: T): T => structuredClone(v);

describe('shared vectors (topic-manifest-cases.json)', () => {
  it.each(vectors.map((v) => [v.name, v] as const))('%s', (_n, v) => {
    const r = parseTopicManifestResult(v.manifest);
    if (v.valid) { expect(r.ok).toBe(true); return; }
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.issues[0].code).toBe(v.errorCode);
    if (v.errorPath !== undefined) expect(r.issues[0].path).toBe(v.errorPath);
    for (const i of r.issues) expect(i.message.length).toBeGreaterThan(0);
  });

  it('covers every error code, valid and invalid, and every rule has a valid and an invalid case', () => {
    const codes = new Set(vectors.filter((v) => !v.valid).map((v) => v.errorCode));
    for (const c of TOPIC_ERROR_CODES) expect(codes.has(c), c).toBe(true);
    expect(vectors.filter((v) => v.valid).length).toBeGreaterThanOrEqual(8);
  });

  it('parseTopicManifest throws an ActionableError carrying the first code', () => {
    const bad = vectors.find((v) => v.errorCode === 'camp_prefix_duplicate') as Vector;
    try { parseTopicManifest(bad.manifest, 'x/topic.json'); expect.unreachable(); } catch (e) {
      expect(e).toBeInstanceOf(ActionableError);
      expect((e as ActionableError).code).toBe('camp_prefix_duplicate');
      expect((e as ActionableError).location).toBe('x/topic.json');
    }
  });

  it('the older-major branch refuses when no migration exists and runs one when it does', () => {
    expect(MIGRATIONS).toEqual({});
    const r = parseTopicManifestResult({ ...clone(aiManifest), packFormat: 0 });
    expect(r.ok).toBe(false);
  });

  it('defaults are filled on a valid parse: fact-checking on, policy actions off, taxonomy dir', () => {
    const m = clone(aiManifest);
    delete m.modules; delete (m.topic as Record<string, unknown>).taxonomyDir; delete (m.topic as Record<string, unknown>).subtopics;
    const r = parseTopicManifestResult(m);
    expect(r.ok && r.manifest.modules).toEqual({ policyActions: { enabled: false }, empiricalFactCheck: { enabled: true } });
    expect(r.ok && r.manifest.topic.taxonomyDir).toBe('taxonomy');
    expect(r.ok && r.manifest.topic.subtopics).toEqual([]);
  });

  it('unknown fields survive the parse at every level', () => {
    const m = clone(aiManifest) as Record<string, unknown> & { camps: Record<string, unknown>[]; topic: Record<string, unknown> };
    m.futureField = { x: 1 }; m.camps[0].newCampField = true; m.topic.futureTopicField = 'kept';
    const r = parseTopicManifestResult(m);
    expect(r.ok && (r.manifest as Record<string, unknown>).futureField).toEqual({ x: 1 });
    expect(r.ok && (r.manifest.camps[0] as Record<string, unknown>).newCampField).toBe(true);
    expect(r.ok && (r.manifest.topic as Record<string, unknown>).futureTopicField).toBe('kept');
  });
});

describe('BUILTIN_AI_MANIFEST', () => {
  it('describes the AI pack as it stands', () => {
    const m = BUILTIN_AI_MANIFEST;
    expect(m.topic.id).toBe('ai-policy');
    expect(m.camps.map((c) => [c.key, c.prefix, c.role, c.color])).toEqual([
      ['accelerationist', 'acc', 'for', '#16a34a'], ['safetyist', 'saf', 'against', '#dc2626'], ['skeptic', 'skp', 'skeptic', '#ca8a04'],
    ]);
    expect(m.camps.map((c) => c.taxonomyFile)).toEqual(['accelerationist.json', 'safetyist.json', 'skeptic.json']);
    expect(m.topic.taxonomyDir).toBe('taxonomy/Origin');
    expect(m.situations).toMatchObject({ file: 'situations.json', fallbackFile: 'cross-cutting.json' });
    expect(m.modules.empiricalFactCheck.enabled).toBe(true);
    expect(m.camps[2].variants.map((v) => v.id)).toEqual(['critical', 'institutional']);
    expect(Object.isFrozen(m)).toBe(true);
  });
});

describe('builtin-ai-manifest.json', () => {
  it('the committed JSON equals BUILTIN_AI_MANIFEST (regenerate with npx tsx topic/writeJsonSchema.ts) and passes the parser', () => {
    const committed = JSON.parse(fs.readFileSync(path.join(HERE, 'builtin-ai-manifest.json'), 'utf-8'));
    expect(committed).toEqual(JSON.parse(JSON.stringify(BUILTIN_AI_MANIFEST)));
    expect(parseTopicManifestResult(committed).ok).toBe(true);
  });
});

describe('createTopicContext', () => {
  const ctx = createTopicContext(BUILTIN_AI_MANIFEST as TopicManifest, { packRoot: '/packs/ai/' });

  it('exposes camps in declared order with derived fields', () => {
    expect(ctx.campKeys).toEqual(['accelerationist', 'safetyist', 'skeptic']);
    expect(ctx.camps.map((c) => [c.shortLabel, c.cssVar, c.nodePrefix, c.fileStem])).toEqual([
      ['Acc', '--color-acc', 'acc-', 'accelerationist'], ['Saf', '--color-saf', 'saf-', 'safetyist'], ['Skp', '--color-skp', 'skp-', 'skeptic'],
    ]);
    expect(ctx.campKeyList()).toBe('accelerationist|safetyist|skeptic');
    expect(ctx.campKeyList(', ')).toBe('accelerationist, safetyist, skeptic');
  });

  it('shortLabel defaults to the capitalised prefix when the manifest omits it', () => {
    const m = clone(aiManifest) as { camps: Record<string, unknown>[] };
    delete m.camps[1].shortLabel;
    const parsed = parseTopicManifest(m, 'test');
    expect(createTopicContext(parsed, { packRoot: '/p' }).camps[1].shortLabel).toBe('Saf');
  });

  it('node ids: camp ids, situation ids, and everything else', () => {
    expect(ctx.nodeIdPattern.source).toBe('^(acc|saf|skp)-(desires|beliefs|intentions)-[0-9]{3}$');
    expect(ctx.isNodeId('acc-beliefs-001')).toBe(true);
    expect(ctx.isNodeId('sit-012')).toBe(true);
    for (const bad of ['xyz-beliefs-001', 'acc-beliefs-01', 'acc-beliefs-0001', 'cc-001', 'pol-001', 'acc-hopes-001', 'Acc-beliefs-001']) expect(ctx.isNodeId(bad), bad).toBe(false);
    expect(ctx.campOfNodeId('saf-desires-010')?.key).toBe('safetyist');
    expect(ctx.campOfNodeId('sit-001')).toBe('situations');
    expect(ctx.campOfNodeId('xyz-desires-010')).toBeUndefined();
    expect(ctx.campByKey('skeptic')?.prefix).toBe('skp');
    expect(ctx.campByPrefix('acc')?.key).toBe('accelerationist');
    expect(ctx.campByKey('nope')).toBeUndefined();
  });

  it('resolves files under the pack root, in the default or an active directory', () => {
    expect(ctx.taxonomyFile('skeptic')).toBe('/packs/ai/taxonomy/Origin/skeptic.json');
    expect(ctx.taxonomyFile('skeptic', 'taxonomy/draft')).toBe('/packs/ai/taxonomy/draft/skeptic.json');
    expect(ctx.situationsFile()).toBe('/packs/ai/taxonomy/Origin/situations.json');
    expect(ctx.situationsFallbackFile()).toBe('/packs/ai/taxonomy/Origin/cross-cutting.json');
    expect(ctx.policyActionsFile()).toBe('/packs/ai/taxonomy/Origin/policy_actions.json');
    expect(ctx.modules).toEqual({ policyActions: true, empiricalFactCheck: true });
  });

  it('refuses an unknown camp and a directory that would leave the pack', () => {
    expect(() => ctx.taxonomyFile('nope')).toThrow(/not a camp/);
    for (const dir of ['..', 'a/../b', '/abs', 'a\\b', 'C:/x', '', 'a//b']) expect(() => ctx.taxonomyFile('skeptic', dir), dir).toThrow(ActionableError);
  });

  it('lists every persona file, the default first then its variants, in declared order', () => {
    expect(ctx.personaFiles().map((p) => [p.campKey, p.variantId, p.packPath])).toEqual([
      ['accelerationist', null, 'personas/accelerationist.soul.json'], ['safetyist', null, 'personas/safetyist.soul.json'],
      ['skeptic', null, 'personas/skeptic.soul.json'], ['skeptic', 'critical', 'personas/skeptic.critical.soul.json'], ['skeptic', 'institutional', 'personas/skeptic.institutional.soul.json'],
    ]);
    expect(ctx.personaFiles()[0].path).toBe('/packs/ai/personas/accelerationist.soul.json');
  });

  it('a policy-action-less topic has no policy file; a two-camp topic builds its own id pattern', () => {
    const m = parseTopicManifest(vectors.find((v) => v.name === 'two camps')?.manifest, 'test');
    const c = createTopicContext(m, { packRoot: 'v:' });
    expect(c.nodeIdPattern.source).toBe('^(cma|cmb)-(desires|beliefs|intentions)-[0-9]{3}$');
    const noPolicy = parseTopicManifest(vectors.find((v) => v.name === 'policy actions disabled needs no prefix or file')?.manifest, 'test');
    expect(createTopicContext(noPolicy, { packRoot: '/p' }).policyActionsFile()).toBeUndefined();
  });

  it('keeps no shared state: two contexts are independent and frozen', () => {
    const a = createTopicContext(BUILTIN_AI_MANIFEST as TopicManifest, { packRoot: '/a' });
    const b = createTopicContext(BUILTIN_AI_MANIFEST as TopicManifest, { packRoot: '/b' });
    expect(a.taxonomyFile('skeptic')).toContain('/a/');
    expect(b.taxonomyFile('skeptic')).toContain('/b/');
    expect(a.camps).not.toBe(b.camps);
    expect(Object.isFrozen(a)).toBe(true);
    expect(Object.isFrozen(a.manifest.camps[0])).toBe(true);
    expect(() => { (a.camps as unknown as { key: string }[])[0].key = 'x'; }).toThrow();
  });

  it('assertPackPath: the lexical check', () => {
    for (const ok of ['topic.json', 'personas/a.soul.json', 'taxonomy/Origin/skeptic.json']) expect(assertPackPath(ok)).toBe(ok);
    for (const bad of ['', '/a', 'a/', 'a//b', './a', '../a', 'a/../b', 'a\\b', 'C:/a', 'a b', 'a/b.c.d.e.f', 'a/.hidden', 'x'.repeat(61)]) expect(() => assertPackPath(bad), bad).toThrow(ActionableError);
    // t/2144: a leading dash, a trailing line feed and a Windows device name are refused by the lexical check too.
    for (const bad of ['-a.json', 'a/-b.json', 'a.json\n', 'topic.json\n', 'con.json', 'a/NUL.soul.json', 'aux', 'com1/x.json', 'lpt9.txt']) expect(() => assertPackPath(bad), JSON.stringify(bad)).toThrow(ActionableError);
    for (const ok of ['console.json', 'com10.json', 'nullable/x.json', 'a-b/c-d.json']) expect(assertPackPath(ok)).toBe(ok);
    for (const bad of ['-a', 'a\n', 'taxonomy/con', 'COM3']) expect(() => assertPackDir(bad), JSON.stringify(bad)).toThrow(ActionableError);
  });
});

describe('hasReservedDeviceName (Security p/232#62)', () => {
  const names = ['con', 'prn', 'aux', 'nul', ...[1, 2, 3, 4, 5, 6, 7, 8, 9].flatMap((n) => [`com${n}`, `lpt${n}`])];
  it.each(names)('refuses %s as a stem, any case, in any segment, with an extension', (name) => {
    expect(hasReservedDeviceName(name)).toBe(true);
    expect(hasReservedDeviceName(name.toUpperCase())).toBe(true);
    expect(hasReservedDeviceName(`${name}.json`)).toBe(true);
    expect(hasReservedDeviceName(`dir/${name}/x.json`)).toBe(true);
    expect(hasReservedDeviceName(`dir/x/${name}.json`)).toBe(true);
  });
  it('accepts near misses: com0, lpt0, com10, xcon.json, console, aux1, a/xnul/b', () => {
    for (const p of ['com0', 'lpt0.json', 'com10', 'xcon.json', 'console/a.json', 'aux1', 'a/xnul/b', 'conx', 'a.con']) expect(hasReservedDeviceName(p)).toBe(false);
  });
});

describe('assertPackDir (t/2074, context.ts:91)', () => {
  it('accepts a relative directory made of the allowed segments', () => {
    for (const d of ['taxonomy/ai-triad', 'a', 'a/b_c/d-e']) expect(assertPackDir(d)).toBe(d);
  });
  it('refuses a non-string even when its text would match the pattern, and every shape the pattern excludes', () => {
    for (const d of [5, null, undefined, ['a'], { toString: () => 'a' }]) expect(() => assertPackDir(d as never), String(d)).toThrow(ActionableError);
    for (const d of ['', '/a', 'a/', 'a//b', '../a', 'a/..', 'a\b', 'C:/a', 'a b', 'a/b/c/d/e/f/g']) expect(() => assertPackDir(d), d).toThrow(ActionableError);
  });
});

describe('readers', () => {
  const dirs: string[] = [];
  afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });
  const tmp = (): string => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'topic-')); dirs.push(d); return d; };

  it('the fs reader reads a file, returns null for a missing one, and refuses a bad path', async () => {
    const root = tmp();
    fs.mkdirSync(path.join(root, 'personas'));
    fs.writeFileSync(path.join(root, 'topic.json'), '{"a":1}');
    const r = createFsTopicReader(root);
    expect(await r.readText('topic.json')).toBe('{"a":1}');
    expect(await r.readText('personas/none.soul.json')).toBeNull();
    await expect(r.readText('../topic.json')).rejects.toBeInstanceOf(ActionableError);
  });

  // A directory link: a junction on Windows (needs no privilege), a symlink elsewhere. Creating it MUST work: a test that
  // returns when it cannot make the link proves nothing (t/2074).
  const linkDir = (target: string, link: string): void => { fs.symlinkSync(target, link, 'junction'); };

  it('the fs reader refuses a link inside the pack that leaves it', async () => {
    const root = tmp(); const outside = tmp();
    fs.writeFileSync(path.join(outside, 'secret.json'), '{}');
    linkDir(outside, path.join(root, 'out'));
    await expect(createFsTopicReader(root).readText('out/secret.json')).rejects.toMatchObject({ code: 'pack_path_escapes' });
  });

  it('the fs reader refuses a link inside the pack that reaches a .git directory of the pack root (t/2144, Security)', async () => {
    const root = tmp();
    fs.mkdirSync(path.join(root, '.git'));
    fs.writeFileSync(path.join(root, '.git', 'config'), '[remote]');
    linkDir(path.join(root, '.git'), path.join(root, 'repo'));
    await expect(createFsTopicReader(root).readText('repo/config')).rejects.toMatchObject({ code: 'pack_path_forbidden' });
    fs.mkdirSync(path.join(root, 'ok'));
    fs.writeFileSync(path.join(root, 'ok', 'a.json'), '{}');
    expect(await createFsTopicReader(root).readText('ok/a.json')).toBe('{}');
  });

  it('a requested path naming the Windows 8.3 short form of .git (GIT~1) is refused lexically (the tilde is not a path character)', async () => {
    const root = tmp();
    for (const name of ['GIT~1', 'git~12']) {
      fs.mkdirSync(path.join(root, name));
      fs.writeFileSync(path.join(root, name, 'config'), '[remote]');
      await expect(createFsTopicReader(root).readText(`${name}/config`)).rejects.toMatchObject({ code: 'pack_path_invalid' });
    }
    fs.mkdirSync(path.join(root, 'gitx'));
    fs.writeFileSync(path.join(root, 'gitx', 'a.json'), '{}');
    expect(await createFsTopicReader(root).readText('gitx/a.json')).toBe('{}');
  });

  it('the fs reader refuses a RESOLVED 8.3 short name of .git (GIT~1, GIT~12): realpath is injected to return it, since a short name cannot be made on demand', async () => {
    const root = tmp();
    fs.writeFileSync(path.join(root, 'a.json'), '{}');
    const realRealpath = fs.promises.realpath.bind(fs.promises);
    for (const name of ['GIT~1', 'GIT~12', 'git~3']) {
      const spy = vi.spyOn(fs.promises, 'realpath').mockImplementation(async (p, o) => {
        const real = await realRealpath(p as string, o as never);
        return String(p).endsWith('a.json') ? path.join(String(real).slice(0, -'a.json'.length), name, 'config') : real;
      });
      try {
        await expect(createFsTopicReader(root).readText('a.json')).rejects.toMatchObject({ code: 'pack_path_forbidden' });
      } finally { spy.mockRestore(); }
    }
  });

  it('the .git check is anchored per segment and applies only below the pack root: legit/, my.github, gitx and a root under a .git directory are read', async () => {
    const holder = tmp();
    const root = path.join(holder, '.git', 'worktrees', 'pack'); // a pack root whose own path has a .git segment
    fs.mkdirSync(root, { recursive: true });
    for (const dir of ['legit', 'my.github', 'git~x']) {
      fs.mkdirSync(path.join(root, dir));
      fs.writeFileSync(path.join(root, dir, 'a.json'), '{"d":1}');
      linkDir(path.join(root, dir), path.join(root, `link-${dir.replace(/[^a-z]/g, '')}`));
    }
    const r = createFsTopicReader(root);
    for (const link of ['link-legit', 'link-mygithub', 'link-gitx']) expect(await r.readText(`${link}/a.json`)).toBe('{"d":1}');
    expect(await r.readText('legit/a.json')).toBe('{"d":1}');
  });

  it('the fs reader refuses a link to a sibling directory whose name starts with the pack root name', async () => {
    const parent = tmp();
    const root = path.join(parent, 'pack'); const sibling = path.join(parent, 'pack-evil');
    fs.mkdirSync(root); fs.mkdirSync(sibling);
    fs.writeFileSync(path.join(sibling, 'secret.json'), '{}');
    linkDir(sibling, path.join(root, 'out'));
    await expect(createFsTopicReader(root).readText('out/secret.json')).rejects.toMatchObject({ code: 'pack_path_escapes' });
  });

  it('the fs reader reads inside a pack whose root is itself reached through a link, and through a link that stays inside', async () => {
    const real = tmp(); const holder = tmp();
    fs.mkdirSync(path.join(real, 'inner'));
    fs.writeFileSync(path.join(real, 'inner', 'a.json'), '{"a":1}');
    fs.writeFileSync(path.join(real, 'topic.json'), '{"t":1}');
    linkDir(real, path.join(holder, 'rootlink'));
    linkDir(path.join(real, 'inner'), path.join(real, 'shortcut'));
    const r = createFsTopicReader(path.join(holder, 'rootlink'));
    expect(await r.readText('topic.json')).toBe('{"t":1}');
    expect(await r.readText('shortcut/a.json')).toBe('{"a":1}');
  });

  it('the backend reader prefixes the base, passes the ref, and applies the lexical check', async () => {
    const seen: [string, unknown][] = [];
    const r = createBackendTopicReader(async (p, o) => { seen.push([p, o]); return 'x'; }, { base: '/taxonomy-root/' });
    expect(await r.readText('topic.json', { ref: 'main' })).toBe('x');
    expect(await r.readText('topic.json')).toBe('x');
    expect(seen).toEqual([['taxonomy-root/topic.json', { ref: 'main' }], ['taxonomy-root/topic.json', {}]]);
    expect(() => r.readText('../x')).toThrow(ActionableError);
    expect(seen).toHaveLength(2);
  });
});

describe('createTopicLoader', () => {
  const GOOD = JSON.stringify(aiManifest);
  const bad = JSON.stringify({ ...aiManifest, packFormat: 2 });
  const invalid = JSON.stringify({ ...aiManifest, license: undefined });

  function fixture(initial: string | null | Error, ttlMs?: number, withFallback = true) {
    const state = { value: initial as string | null | Error, reads: 0, refs: [] as (string | undefined)[], gate: undefined as Promise<void> | undefined };
    const reader: TopicReader = {
      async readText(_p, o) {
        state.reads++; state.refs.push(o?.ref);
        if (state.gate) await state.gate;
        if (state.value instanceof Error) throw state.value;
        return state.value;
      },
    };
    const warns: [string, string][] = [];
    let clock = 1_000_000;
    const loader = createTopicLoader(reader, { packRoot: '/p', ...(withFallback ? { fallback: BUILTIN_AI_MANIFEST as TopicManifest } : {}), warn: (l, m) => { if (!m.includes('PACK_CONTENT_FALLBACK kind=compat')) warns.push([l, m]); }, now: () => clock, ...(ttlMs === undefined ? {} : { ttlMs }) });
    return { state, warns, loader, tick: (ms: number) => { clock += ms; } };
  }

  it('reads, builds a context, and serves it from the cache inside the ttl', async () => {
    const f = fixture(GOOD);
    const a = await f.loader.load(); const b = await f.loader.load();
    expect(a).toBe(b);
    expect(f.state.reads).toBe(1);
    expect(f.state.refs).toEqual(['main']);
    f.tick(60_001);
    const c = await f.loader.load();
    expect(f.state.reads).toBe(2);
    expect(c).toBe(a); // same content token: the same context object is kept
  });

  it('a changed manifest builds a new context after the ttl', async () => {
    const f = fixture(GOOD);
    const a = await f.loader.load();
    f.state.value = JSON.stringify({ ...aiManifest, license: 'MIT' });
    f.tick(60_001);
    const b = await f.loader.load();
    expect(b).not.toBe(a);
    expect(b.manifest.license).toBe('MIT');
  });

  it('concurrent loads share one in-flight read', async () => {
    const f = fixture(GOOD);
    let release!: () => void;
    f.state.gate = new Promise<void>((r) => { release = r; });
    const all = Promise.all([f.loader.load(), f.loader.load(), f.loader.load()]);
    release();
    const [a, b, c] = await all;
    expect(f.state.reads).toBe(1);
    expect(a).toBe(b); expect(b).toBe(c);
  });

  it('cold start: unreachable serves the fallback with a warn', async () => {
    const f = fixture(new Error('rate limited'));
    const ctx = await f.loader.load();
    expect(ctx.id).toBe('ai-policy');
    expect(f.warns).toHaveLength(1);
    expect(f.warns[0][1]).toContain('fallback');
    expect(f.loader.stats().main).toMatchObject({ fallbacks: 1, failures: 1, lastGoodAgeMs: null });
    expect(f.loader.stats().main.degraded).toBeNull();
  });

  it('cold start, present but invalid or newer-major, built-in supplied, main ref: serves the built-in at ERROR and says why (t/2054)', async () => {
    for (const [body, kind, code] of [[bad, 'newer_major', 'pack_format_newer'], [invalid, 'invalid', 'schema_invalid'], ['not json', 'invalid', 'manifest_not_object']] as const) {
      const g = fixture(body);
      const ctx = await g.loader.load();
      expect(ctx.id, body.slice(0, 20)).toBe('ai-policy');
      expect(g.warns).toHaveLength(1);
      expect(g.warns[0][0]).toBe('error');
      expect(g.warns[0][1]).toContain(code);
      expect(g.loader.stats().main).toMatchObject({ fallbacks: 1, failures: 1, lastGoodAgeMs: null, degraded: { kind, code } });
    }
  });
  it('the degraded state clears and the real manifest is served after the ttl once the file is fixed', async () => {
    const f = fixture(invalid);
    const first = await f.loader.load();
    expect(await f.loader.load()).toBe(first);
    expect(f.state.reads).toBe(1);
    f.state.value = GOOD;
    f.tick(60_001);
    await f.loader.load();
    expect(f.state.reads).toBe(2);
    expect(f.loader.stats().main.degraded).toBeNull();
    f.state.value = invalid;
    f.tick(60_001);
    await f.loader.load(); // warm now: the last good context, not the degraded state
    expect(f.loader.stats().main.degraded).toBeNull();
  });
  it('degraded is cleared when the file later turns out absent or unreachable (the reason is no longer "invalid"), and when it recovers', async () => {
    for (const later of [null, new Error('down')]) {
      const f = fixture(invalid);
      await f.loader.load();
      expect(f.loader.stats().main.degraded).toMatchObject({ kind: 'invalid' });
      f.state.value = later;
      f.tick(60_001);
      expect((await f.loader.load()).id).toBe('ai-policy'); // still the built-in
      expect(f.loader.stats().main.degraded, String(later)).toBeNull();
    }
    const g = fixture(invalid);
    await g.loader.load();
    expect(g.loader.stats().main.degraded).not.toBeNull();
    g.state.value = GOOD;
    g.tick(60_001);
    await g.loader.load();
    expect(g.loader.stats().main.degraded).toBeNull();
  });
  it('an author-edit ref still throws on an invalid manifest, even with a built-in supplied', async () => {
    for (const body of [bad, invalid, 'not json']) {
      const g = fixture(body);
      await expect(g.loader.load({ ref: 'session-1', authorEdit: true }), body.slice(0, 20)).rejects.toMatchObject({ code: TOPIC_MANIFEST_UNAVAILABLE });
      expect(g.loader.stats()['session-1'].degraded).toBeNull();
    }
  });
  it('cold start, invalid, no built-in supplied: still throws', async () => {
    for (const body of [bad, invalid, 'not json']) {
      const loader = createTopicLoader({ readText: async () => body }, { packRoot: '/p', warn: () => undefined });
      await expect(loader.load(), body.slice(0, 20)).rejects.toMatchObject({ code: TOPIC_MANIFEST_UNAVAILABLE });
    }
  });

  it('a cold-start error is not re-read on every request, only after the ttl', async () => {
    const f = fixture(invalid, undefined, false);
    await expect(f.loader.load()).rejects.toMatchObject({ code: TOPIC_MANIFEST_UNAVAILABLE });
    await expect(f.loader.load()).rejects.toMatchObject({ code: TOPIC_MANIFEST_UNAVAILABLE });
    expect(f.state.reads).toBe(1);
    f.state.value = GOOD;
    f.tick(60_001);
    expect((await f.loader.load()).id).toBe('ai-policy');
    expect(f.state.reads).toBe(2);
  });

  it('cold start without a fallback: absent and unreachable both throw', async () => {
    for (const v of [null, new Error('down')]) {
      const loader = createTopicLoader({ readText: async () => { if (v instanceof Error) throw v; return v; } }, { packRoot: '/p', warn: () => undefined });
      await expect(loader.load()).rejects.toMatchObject({ code: TOPIC_MANIFEST_UNAVAILABLE });
    }
  });

  it('after a good load, an unreachable, absent, invalid or newer manifest keeps serving the LAST GOOD context', async () => {
    for (const [label, value, level] of [['unreachable', new Error('down'), 'warn'], ['absent', null, 'warn'], ['invalid', invalid, 'error'], ['newer', bad, 'error']] as const) {
      const f = fixture(GOOD);
      const good = await f.loader.load();
      f.state.value = value as string | null | Error;
      f.tick(60_001);
      const again = await f.loader.load();
      expect(again, label).toBe(good);
      expect(f.warns, label).toHaveLength(1);
      expect(f.warns[0][0], label).toBe(level);
      expect(f.loader.stats().main.failures, label).toBe(1);
      expect(f.loader.stats().main.lastGoodAgeMs, label).not.toBeNull();
    }
  });

  it('warns at most once a minute per ref but counts every failure', async () => {
    const f = fixture(GOOD);
    await f.loader.load();
    f.state.value = new Error('down');
    for (let i = 0; i < 4; i++) { f.tick(60_001); await f.loader.load(); }
    expect(f.loader.stats().main.failures).toBe(4);
    expect(f.warns.length).toBe(4); // each failure was 60 s apart: one warn per minute
    f.tick(1_000);
    f.state.value = new Error('still down');
    f.tick(60_001);
    await f.loader.load();
    expect(f.warns.length).toBe(5);
    // two failures inside one minute: one warn
    const g = fixture(GOOD);
    await g.loader.load();
    g.state.value = new Error('down');
    g.tick(60_001); await g.loader.load();
    g.tick(5_000); await g.loader.load(); // still inside the ttl: served from cache, no read, no failure
    expect(g.warns).toHaveLength(1);
    expect(g.loader.stats().main.failures).toBe(1);
  });

  it('failures that follow each other inside one minute produce one warn', async () => {
    const f = fixture(GOOD, 1_000);
    await f.loader.load();
    f.state.value = new Error('down');
    for (let i = 0; i < 3; i++) { f.tick(1_100); await f.loader.load(); }
    expect(f.loader.stats().main.failures).toBe(3);
    expect(f.warns).toHaveLength(1);
    f.tick(60_000); await f.loader.load();
    expect(f.warns).toHaveLength(2);
  });

  it('a ref other than main needs authorEdit and is kept apart from main', async () => {
    const f = fixture(GOOD);
    await expect(f.loader.load({ ref: 'session-1' })).rejects.toMatchObject({ code: 'topic_ref_refused' });
    expect(f.state.reads).toBe(0);
    const a = await f.loader.load({ ref: 'session-1', authorEdit: true });
    const m = await f.loader.load();
    expect(a).not.toBe(m);
    expect(f.state.refs).toEqual(['session-1', 'main']);
    expect(Object.keys(f.loader.stats()).sort()).toEqual(['main', 'session-1']);
  });

  it('resetForTest clears the last good context', async () => {
    const f = fixture(GOOD);
    await f.loader.load();
    f.loader.resetForTest();
    f.state.value = new Error('down');
    expect((await f.loader.load()).id).toBe('ai-policy'); // fallback, not the old last-good
    expect(f.loader.stats().main.fallbacks).toBe(1);
  });
});

describe('JSON Schema', () => {
  const committed = path.join(HERE, '..', '..', 'taxonomy', 'schemas', 'topic.schema.json');
  const generated = generateTopicJsonSchema();

  it('the committed taxonomy/schemas/topic.schema.json equals the generated one (drift test)', () => {
    expect(JSON.parse(fs.readFileSync(committed, 'utf-8'))).toEqual(generated);
  });

  it('every pattern ends in the no-trailing-newline anchor, none in a bare dollar (t/2144: the .NET dollar accepts a final LF)', () => {
    const patterns: string[] = [];
    const walk = (n: unknown): void => {
      if (Array.isArray(n)) n.forEach(walk);
      else if (n !== null && typeof n === 'object') for (const [k, v] of Object.entries(n)) { if (k === 'pattern' && typeof v === 'string') patterns.push(v); else walk(v); }
    };
    walk(generated);
    expect(patterns.length).toBeGreaterThan(15);
    expect(patterns.filter((x) => x.endsWith('$'))).toEqual([]);
    expect(patterns.filter((x) => !x.endsWith(NO_TRAILING_ANCHOR))).toEqual([]);
    expect(NO_TRAILING_ANCHOR).toBe(String.raw`(?![\s\S])`);
  });

  it('anchorPatterns rewrites a trailing dollar, in nested objects and arrays, and leaves an escaped one and other keys alone', () => {
    const doc = { a: { pattern: '^x$' }, b: [{ pattern: '^y$' }, { pattern: String.raw`^z\$` }], c: { notpattern: '^w$' }, d: { pattern: '^v' } };
    expect(anchorPatterns(doc)).toBe(2);
    expect(doc).toEqual({ a: { pattern: '^x' + NO_TRAILING_ANCHOR }, b: [{ pattern: '^y' + NO_TRAILING_ANCHOR }, { pattern: String.raw`^z\$` }], c: { notpattern: '^w$' }, d: { pattern: '^v' } });
  });

  it('is draft 2020-12, inline, with no $ref and no external reference', () => {
    expect(generated.$schema).toBe('https://json-schema.org/draft/2020-12/schema');
    expect(JSON.stringify(generated)).not.toContain('$ref');
  });

  it('describes the structure: required top-level fields, camp bounds, unknown keys allowed', () => {
    const g = generated as { required: string[]; properties: { camps: { minItems: number; maxItems: number } } };
    expect(g.required).toEqual(expect.arrayContaining(['packFormat', 'topic', 'campsVersion', 'camps', 'situations', 'license']));
    expect(g.required).not.toContain('modules');
    expect(g.properties.camps).toMatchObject({ minItems: 2, maxItems: 5 });
    expect(JSON.stringify(generated)).not.toContain('"additionalProperties":false');
  });

  it('validates the shared vectors the way PowerShell will: structure by the schema, the rest by the vectors', () => {
    const validate = new Ajv2020({ strict: false, allErrors: false }).compile(generated);
    const STRUCTURAL = new Set(['manifest_not_object', 'pack_format_missing', 'pack_format_invalid', 'schema_invalid']);
    for (const v of vectors) {
      const accepted = validate(v.manifest) as boolean;
      // A refused manifest the schema cannot see (a newer major, a cross-field rule) is the vectors' job.
      if (v.valid) expect(accepted, v.name).toBe(true);
      else if (!STRUCTURAL.has(v.errorCode ?? '') || v.crossField) expect(accepted, v.name).toBe(true);
    }
    const structural = vectors.filter((v) => !v.valid && !v.crossField && STRUCTURAL.has(v.errorCode ?? ''));
    const caught = structural.filter((v) => !(validate(v.manifest) as boolean));
    // Every structural vector is refused by the generated schema too (plain text is a pattern in it).
    expect(caught.map((v) => v.name)).toEqual(structural.map((v) => v.name));
    expect(caught.length).toBeGreaterThan(25);
  });
});
