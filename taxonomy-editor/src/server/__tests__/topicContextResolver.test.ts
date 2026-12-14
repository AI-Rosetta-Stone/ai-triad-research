// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1969 S1b: the topic-context resolver. A fake store (path -> text) stands in for the storage backend; time is injected.
import { describe, it, expect, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { createTopicContextResolver } from '../topicContextResolver.js';
import { BUILTIN_AI_MANIFEST } from '../../../../lib/topic/builtinAi.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const AI_PACK = fs.readFileSync(path.join(here, '..', '..', '..', '..', 'lib', 'topic', '__fixtures__', 'ai-pack-topic.json'), 'utf8');
/** A second valid manifest with a different camp set, so a context that came from the wrong root is visible. */
function twoCampManifest(): string {
  const m = JSON.parse(AI_PACK) as { camps: unknown[] };
  m.camps = m.camps.slice(0, 2);
  return JSON.stringify(m);
}

interface Rig { store: Map<string, string>; reads: { path: string; ref?: string }[]; root: { value: string }; warns: { level: string; message: string }[]; clock: { t: number }; make: (extra?: { ttlMs?: number }) => ReturnType<typeof createTopicContextResolver> }
function rig(): Rig {
  const store = new Map<string, string>();
  const reads: { path: string; ref?: string }[] = [];
  const root = { value: 'D:/data-a' };
  const warns: { level: string; message: string }[] = [];
  const clock = { t: 1_000_000 };
  const make = (extra: { ttlMs?: number } = {}) => createTopicContextResolver({
    getDataRoot: () => root.value,
    readFile: async (p, o) => { reads.push({ path: p, ...(o.ref === undefined ? {} : { ref: o.ref }) }); return store.get(p) ?? null; },
    fallback: BUILTIN_AI_MANIFEST,
    mainRef: 'main',
    warn: (level, message) => warns.push({ level, message }),
    now: () => clock.t,
    ...extra,
  });
  return { store, reads, root, warns, clock, make };
}

describe('createTopicContextResolver (t/1969 S1b)', () => {
  it('reads topic.json under the active data root on the main ref and names that root as its packRoot', async () => {
    const r = rig(); r.store.set('D:/data-a/topic.json', AI_PACK);
    const ctx = await r.make().current();
    expect(ctx.campKeys).toEqual(['accelerationist', 'safetyist', 'skeptic']);
    expect(ctx.packRoot).toBe('D:/data-a');
    expect(r.reads).toEqual([{ path: 'D:/data-a/topic.json', ref: 'main' }]);
  });

  it('a trailing slash on the root does not change the path read or the packRoot', async () => {
    const r = rig(); r.root.value = 'D:/data-a/'; r.store.set('D:/data-a/topic.json', AI_PACK);
    const ctx = await r.make().current();
    expect(ctx.packRoot).toBe('D:/data-a');
    expect(r.reads[0].path).toBe('D:/data-a/topic.json');
  });

  it('a data-root change under a running process yields the NEW root\'s camps on the next call, never the old root\'s', async () => {
    const r = rig(); r.store.set('D:/data-a/topic.json', AI_PACK); r.store.set('D:/data-b/topic.json', twoCampManifest());
    const resolver = r.make();
    const a = await resolver.current();
    r.root.value = 'D:/data-b';
    const b = await resolver.current();
    expect(a.campKeys).toHaveLength(3);
    expect(b.campKeys).toEqual(['accelerationist', 'safetyist']);
    expect(b.packRoot).toBe('D:/data-b');
    r.root.value = 'D:/data-a';
    const again = await resolver.current();
    expect(again.campKeys).toHaveLength(3);
    expect(again.packRoot).toBe('D:/data-a');
    expect(r.reads.filter((x) => x.path === 'D:/data-a/topic.json')).toHaveLength(1); // switching back is served from root A's own loader
  });

  it('stats() reports the loader of EVERY root used, not only the last (Quality p/17#254)', async () => {
    const r = rig(); r.store.set('D:/data-a/topic.json', AI_PACK); r.store.set('D:/data-b/topic.json', twoCampManifest());
    const resolver = r.make();
    await resolver.current();
    r.root.value = 'D:/data-b';
    await resolver.current();
    expect(Object.keys(resolver.stats()).sort()).toEqual(['D:/data-a', 'D:/data-b']);
    expect(resolver.stats()['D:/data-a'].main.reads).toBe(1);
    expect(resolver.stats()['D:/data-b'].main.reads).toBe(1);
  });

  it('serves a loaded context for the ttl, then reads the manifest again', async () => {
    const r = rig(); r.store.set('D:/data-a/topic.json', AI_PACK);
    const resolver = r.make({ ttlMs: 60_000 });
    await resolver.current();
    r.clock.t += 59_000; await resolver.current();
    expect(r.reads).toHaveLength(1);
    r.clock.t += 2_000; await resolver.current();
    expect(r.reads).toHaveLength(2);
  });

  it('concurrent calls share one read', async () => {
    const r = rig(); r.store.set('D:/data-a/topic.json', AI_PACK);
    const resolver = r.make();
    const [x, y, z] = await Promise.all([resolver.current(), resolver.current(), resolver.current()]);
    expect(r.reads).toHaveLength(1);
    expect(x).toBe(y); expect(y).toBe(z);
  });

  it('a cold start with an INVALID manifest serves the fallback at ERROR and reports degraded on stats()', async () => {
    const r = rig(); r.store.set('D:/data-a/topic.json', '{"packFormat": 99');
    const resolver = r.make();
    const ctx = await resolver.current();
    expect(ctx.campKeys).toEqual(['accelerationist', 'safetyist', 'skeptic']);
    expect(r.warns.some((w) => w.level === 'error')).toBe(true);
    expect(resolver.stats()['D:/data-a'].main.degraded).not.toBeNull();
  });

  it('a cold start with an ABSENT manifest serves the fallback at WARN, not degraded', async () => {
    const r = rig();
    const resolver = r.make();
    const ctx = await resolver.current();
    expect(ctx.campKeys).toHaveLength(3);
    expect(r.warns.map((w) => w.level)).toEqual(['warn']);
    expect(resolver.stats()['D:/data-a'].main.degraded).toBeNull();
  });

  it('a manifest that goes bad after a good load keeps serving the last good context', async () => {
    const r = rig(); r.store.set('D:/data-a/topic.json', twoCampManifest());
    const resolver = r.make({ ttlMs: 1_000 });
    const good = await resolver.current();
    r.store.set('D:/data-a/topic.json', '{"broken"');
    r.clock.t += 5_000;
    const after = await resolver.current();
    expect(after.campKeys).toEqual(good.campKeys);
    expect(after.campKeys).toEqual(['accelerationist', 'safetyist']);
    expect(r.reads).toHaveLength(2); // the 1 s ttl option reached the loader: it re-read after 5 s (the default 60 s would not have)
  });

  it('keeps no module state: two resolvers do not share a cache', async () => {
    const r1 = rig(); r1.store.set('D:/data-a/topic.json', AI_PACK);
    const r2 = rig(); r2.store.set('D:/data-a/topic.json', twoCampManifest());
    const [c1, c2] = [await r1.make().current(), await r2.make().current()];
    expect(c1.campKeys).toHaveLength(3);
    expect(c2.campKeys).toHaveLength(2);
  });

  it('reads only the base ref: a session overlay is never consulted', async () => {
    const r = rig(); r.store.set('D:/data-a/topic.json', AI_PACK);
    await r.make().current();
    expect(r.reads.every((x) => x.ref === 'main')).toBe(true);
  });

  it('an unreachable store at a cold start serves the fallback with a WARN (an outage must not stop the server)', async () => {
    const warns: string[] = [];
    const resolver = createTopicContextResolver({
      getDataRoot: () => 'D:/data-a', readFile: vi.fn(async () => { throw new Error('GitHub 503'); }),
      fallback: BUILTIN_AI_MANIFEST, mainRef: 'main', warn: (_l, m) => warns.push(m),
    });
    expect((await resolver.current()).campKeys).toHaveLength(3);
    expect(warns).toHaveLength(1);
  });
});

describe('the resolver imports nothing of the AI pack (t/1969#9 point A)', () => {
  it('no non-test file under src/server imports the built-in manifest or context except server.ts', () => {
    const serverDir = path.join(here, '..');
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) { if (e.name !== '__tests__' && e.name !== 'node_modules') walk(p); continue; }
        if (!/\.tsx?$/.test(e.name)) continue;
        const text = fs.readFileSync(p, 'utf8');
        if (/lib\/topic\/(builtinAi|builtinContext|index)\.js|BUILTIN_AI_(MANIFEST|CONTEXT)/.test(text)) offenders.push(path.relative(serverDir, p).replace(/\\/g, '/'));
      }
    };
    walk(serverDir);
    expect(offenders).toEqual(['server.ts']);
  });
});
