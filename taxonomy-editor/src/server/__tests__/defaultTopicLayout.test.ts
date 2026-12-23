// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2875 step 1: the default topic's directory comes from its manifest. PARITY PIN: for the AI manifest the new resolution is byte-equal to the legacy one, so nothing changes
 * for the AI topic; a manifest with another `taxonomyDir` (a partner pack as a site's default topic) decides the directory instead of the legacy data config.
 */

import { describe, it, expect, afterEach, beforeEach, beforeAll, afterAll, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { getTaxonomyDir, resolveTaxonomyFilePath } from '../storage/fileIO.js';
import { defaultTopicCampPrefixes, setDefaultTopicCampPrefixes, clearDefaultTopicCampPrefixesForTests } from '../storage/defaultTopicCamps.js';
import { createTopicContext } from '../../../lib/topic/context.js';
import { BUILTIN_AI_MANIFEST } from '../../../lib/topic/builtinAi.js';
import type { TopicManifest } from '../../../lib/topic/schema.js';
import { getDataRoot } from '../config.js';
import { log } from '../logger.js';
import {
  defaultTopicLayout, taxonomyFilePath, policyActionsPath, requireDefaultTopicLayout, setDefaultTopicLayout, resetDefaultTopicLayoutForTests, DEFAULT_TOPIC_LAYOUT_UNSET,
} from '../storage/defaultTopicLayout.js';

const M = BUILTIN_AI_MANIFEST as TopicManifest;
const ctxFor = (taxonomyDir: string, root = getDataRoot()) => createTopicContext({ ...M, topic: { ...M.topic, taxonomyDir } }, { packRoot: root });

describe('the default topic layout slot (t/2875)', () => {
  let root: string;
  beforeAll(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'dtl-')); });
  afterAll(() => { fs.rmSync(root, { recursive: true, force: true }); delete process.env.AI_TRIAD_DATA_ROOT; });
  beforeEach(() => { process.env.AI_TRIAD_DATA_ROOT = root; resetDefaultTopicLayoutForTests(); });
  afterEach(() => resetDefaultTopicLayoutForTests());

  it('PARITY: with the AI manifest the directory is byte-equal to the legacy resolution', () => {
    const legacy = getTaxonomyDir();
    setDefaultTopicLayout(createTopicContext(M, { packRoot: getDataRoot() }));
    expect(getTaxonomyDir()).toBe(legacy);
  });

  it('a manifest with another taxonomy directory decides the directory (a partner pack as the default topic), under the live data root', () => {
    const legacy = getTaxonomyDir();
    setDefaultTopicLayout(ctxFor('taxonomy/data'));
    const got = getTaxonomyDir();
    expect(got).not.toBe(legacy);
    expect(got).toBe(path.join(getDataRoot(), 'taxonomy', 'data'));
  });

  it('the slot answers only for the root its context was read for: after set-root the old layout is not applied under the new root', () => {
    setDefaultTopicLayout(ctxFor('taxonomy/data', path.join(os.tmpdir(), 'old-root')));
    const legacyAtNewRoot = (() => { resetDefaultTopicLayoutForTests(); process.env.AI_TRIAD_DATA_ROOT = path.join(os.tmpdir(), 'new-root'); return getTaxonomyDir(); })();
    setDefaultTopicLayout(ctxFor('taxonomy/data', path.join(os.tmpdir(), 'old-root')));
    expect(defaultTopicLayout()).toBeNull(); // not required: the legacy resolution, not the old root's layout
    expect(getTaxonomyDir()).toBe(legacyAtNewRoot);
    requireDefaultTopicLayout();
    expect(() => getTaxonomyDir()).toThrow(expect.objectContaining({ code: DEFAULT_TOPIC_LAYOUT_UNSET, httpStatus: 503 })); // required: refused until the resolver reads the new root
    setDefaultTopicLayout(ctxFor('taxonomy/data', path.join(os.tmpdir(), 'new-root')));
    expect(getTaxonomyDir()).toBe(path.join(path.resolve(os.tmpdir(), 'new-root'), 'taxonomy', 'data'));
  });

  it('the latest context wins (the resolver hands over its result on every call)', () => {
    setDefaultTopicLayout(ctxFor('taxonomy/one'));
    setDefaultTopicLayout(ctxFor('taxonomy/two'));
    expect(getTaxonomyDir()).toBe(path.join(getDataRoot(), 'taxonomy', 'two'));
  });

  it('never required (desktop, tests): null, and the legacy resolution applies', () => {
    expect(defaultTopicLayout()).toBeNull();
    expect(() => getTaxonomyDir()).not.toThrow();
  });

  it('required and no context yet: the read is REFUSED (503), never answered from the legacy config; the first context lifts it', () => {
    requireDefaultTopicLayout();
    expect(() => getTaxonomyDir()).toThrow(expect.objectContaining({ code: DEFAULT_TOPIC_LAYOUT_UNSET, httpStatus: 503 }));
    setDefaultTopicLayout(ctxFor('taxonomy/Origin'));
    expect(() => getTaxonomyDir()).not.toThrow();
  });
});

describe('taxonomyFilePath: the camp and situations files of the default topic (t/2875 step 2)', () => {
  const ai = createTopicContext(M, { packRoot: '/data/root' });
  const dir = '/data/root/taxonomy/Origin';
  const existsOf = (...present: string[]) => async (p: string) => present.includes(p);
  const situations = `${dir}/situations.json`;
  const crossCutting = `${dir}/cross-cutting.json`;

  it('PARITY: for the AI manifest every accepted name resolves to the legacy path, for every existence of the situations files', async () => {
    const names = [...ai.camps.map((c) => c.key), 'situations', 'cross-cutting'];
    for (const present of [[], [situations], [crossCutting], [situations, crossCutting]]) {
      for (const pov of names) {
        const legacy = await taxonomyFilePath(null, dir, pov, existsOf(...present));
        expect(await taxonomyFilePath(ai, dir, pov, existsOf(...present)), `${pov} with ${present.length} situations files`).toBe(legacy);
      }
    }
  });

  it('a partner pack names its own files: the camp file comes from the manifest, not from `<key>.json`', async () => {
    const m = { ...M, topic: { ...M.topic, id: 'pack-a', taxonomyDir: 'taxonomy/data' }, camps: M.camps.map((c, i) => (i === 0 ? { ...c, key: 'steward', taxonomyFile: 'steward-camp.json' } : c)) } as TopicManifest;
    const pack = createTopicContext(m, { packRoot: '/data/root' });
    expect(await taxonomyFilePath(pack, '/data/root/taxonomy/data', 'steward', existsOf())).toBe(path.join('/data/root/taxonomy/data', 'steward-camp.json'));
  });

  it('pack-a: a camp is found by its KEY or by its file STEM, where they differ; the AI pack is unchanged', async () => {
    const m = { ...M, topic: { ...M.topic, id: 'pack-a', taxonomyDir: 'taxonomy/data' }, camps: M.camps.map((c, i) => (i === 0 ? { ...c, key: 'steward', taxonomyFile: 'steward-camp.json' } : c)) } as TopicManifest;
    const pack = createTopicContext(m, { packRoot: '/data/root' });
    const want = path.join('/data/root/taxonomy/data', 'steward-camp.json');
    expect(await taxonomyFilePath(pack, '/data/root/taxonomy/data', 'steward', existsOf())).toBe(want); // the key
    expect(await taxonomyFilePath(pack, '/data/root/taxonomy/data', 'steward-camp', existsOf())).toBe(want); // the stem of its file
    await expect(taxonomyFilePath(pack, '/data/root/taxonomy/data', 'stewards', existsOf())).rejects.toMatchObject({ code: 'camp_unknown' });
    for (const c of ai.camps) expect(await taxonomyFilePath(ai, dir, c.fileStem, existsOf()), c.key).toBe(await taxonomyFilePath(ai, dir, c.key, existsOf()));
  });

  it('a name that is the key of one camp and the stem of another is REFUSED, not guessed', async () => {
    const m = { ...M, topic: { ...M.topic, id: 'pack-a', taxonomyDir: 'taxonomy/data' }, camps: M.camps.map((c, i) => (i === 0 ? { ...c, key: 'steward', taxonomyFile: 'steward-camp.json' } : i === 1 ? { ...c, key: 'steward-camp', taxonomyFile: 'other-file.json' } : c)) } as TopicManifest;
    const both = createTopicContext(m, { packRoot: '/data/root' });
    await expect(taxonomyFilePath(both, '/data/root/taxonomy/data', 'steward-camp', existsOf())).rejects.toMatchObject({ code: 'camp_name_ambiguous', httpStatus: 400 });
    expect(await taxonomyFilePath(both, '/data/root/taxonomy/data', 'steward', existsOf())).toBe(path.join('/data/root/taxonomy/data', 'steward-camp.json')); // the other names still resolve
  });

  it('a name that is not a camp key, the situations layer or its fallback stem is the camp_unknown refusal of the context (never `<name>.json` of another topic)', async () => {
    await expect(taxonomyFilePath(ai, dir, 'not-a-camp', existsOf())).rejects.toMatchObject({ code: 'camp_unknown' });
    expect(await taxonomyFilePath(null, dir, 'not-a-camp', existsOf())).toBe(path.join(dir, 'not-a-camp.json')); // the legacy resolution did accept any safe name
  });

  it('a manifest file outside the taxonomy directory is read by its basename and a WARN says so (TL p/16#1572); a file inside is silent', async () => {
    const warn = vi.spyOn(log.server, 'warn').mockImplementation(() => undefined);
    try {
      await taxonomyFilePath(ai, dir, 'skeptic', existsOf());
      expect(warn).not.toHaveBeenCalled();
      const outside = Object.create(ai, { taxonomyFile: { value: () => '/elsewhere/skeptic.json' } }) as typeof ai;
      expect(await taxonomyFilePath(outside, dir, 'skeptic', existsOf())).toBe(path.join(dir, 'skeptic.json'));
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0][0]).toMatchObject({ cause: 'taxonomy-file-outside-dir', fileName: 'skeptic.json' });
    } finally { warn.mockRestore(); }
  });

  it('the outside-directory WARN is throttled to once a minute per file, then fires again', async () => {
    resetDefaultTopicLayoutForTests();
    const warn = vi.spyOn(log.server, 'warn').mockImplementation(() => undefined);
    const now = vi.spyOn(Date, 'now');
    try {
      const outside = Object.create(ai, { taxonomyFile: { value: () => '/elsewhere/skeptic.json' } }) as typeof ai;
      now.mockReturnValue(1_000_000);
      await taxonomyFilePath(outside, dir, 'skeptic', existsOf());
      now.mockReturnValue(1_030_000);
      expect(await taxonomyFilePath(outside, dir, 'skeptic', existsOf())).toBe(path.join(dir, 'skeptic.json')); // the answer is unchanged
      expect(warn).toHaveBeenCalledTimes(1);
      now.mockReturnValue(1_061_000);
      await taxonomyFilePath(outside, dir, 'skeptic', existsOf());
      expect(warn).toHaveBeenCalledTimes(2);
    } finally { warn.mockRestore(); now.mockRestore(); resetDefaultTopicLayoutForTests(); }
  });

  it('fileIO.resolveTaxonomyFilePath follows the slot: with no layout it is the legacy path, with one it is the manifest path', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dtl2-'));
    process.env.AI_TRIAD_DATA_ROOT = root;
    try {
      resetDefaultTopicLayoutForTests();
      const legacy = await resolveTaxonomyFilePath('skeptic');
      setDefaultTopicLayout(createTopicContext(M, { packRoot: getDataRoot() }));
      expect(await resolveTaxonomyFilePath('skeptic')).toBe(legacy);
      const m = { ...M, topic: { ...M.topic, taxonomyDir: 'taxonomy/data' } } as TopicManifest;
      setDefaultTopicLayout(createTopicContext(m, { packRoot: getDataRoot() }));
      expect(await resolveTaxonomyFilePath('skeptic')).toBe(path.join(getDataRoot(), 'taxonomy', 'data', 'skeptic.json'));
      await expect(resolveTaxonomyFilePath('not-a-camp')).rejects.toMatchObject({ code: 'camp_unknown' });
    } finally {
      resetDefaultTopicLayoutForTests(); delete process.env.AI_TRIAD_DATA_ROOT; fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('policy actions path and camp prefixes of the default topic (t/2875 steps 3 and 4)', () => {
  const ai = createTopicContext(M, { packRoot: '/data/root' });
  beforeEach(() => { process.env.AI_TRIAD_DATA_ROOT = '/data/root'; }); // the contexts below are read for this root: the slot answers only for the live root
  afterEach(() => { resetDefaultTopicLayoutForTests(); clearDefaultTopicCampPrefixesForTests(); delete process.env.AI_TRIAD_DATA_ROOT; });

  it('PARITY: the AI manifest names the legacy policy_actions.json path; a topic with no policy module has none; no layout is the legacy path', () => {
    const dir = path.join('/data/root', 'taxonomy', 'Origin');
    expect(policyActionsPath(ai, dir)).toBe(policyActionsPath(null, dir));
    expect(policyActionsPath(null, dir)).toBe(path.join(dir, 'policy_actions.json'));
    const noPolicy = createTopicContext({ ...M, modules: { ...M.modules, policyActions: { enabled: false } } } as TopicManifest, { packRoot: '/data/root' });
    expect(policyActionsPath(noPolicy, dir)).toBeUndefined();
  });

  it('a partner pack names its own policy file', () => {
    const m = { ...M, topic: { ...M.topic, taxonomyDir: 'taxonomy/data' }, modules: { ...M.modules, policyActions: { enabled: true, file: 'steward-policies.json' } } } as unknown as TopicManifest;
    const pack = createTopicContext(m, { packRoot: '/data/root' });
    const got = policyActionsPath(pack, path.join('/data/root', 'taxonomy', 'data'));
    expect(got).toBe(path.join('/data/root', 'taxonomy', 'data', 'steward-policies.json'));
  });

  it('PARITY: the camp prefixes of the AI context equal the ones set at startup; the prefixes of a partner pack replace them once its context is set', () => {
    const startup = M.camps.map((c) => c.prefix);
    setDefaultTopicCampPrefixes(startup);
    setDefaultTopicLayout(ai);
    expect([...defaultTopicCampPrefixes()].sort()).toEqual([...startup].sort());
    const m = { ...M, camps: M.camps.map((c, i) => (i === 0 ? { ...c, prefix: 'stw' } : c)) } as TopicManifest;
    setDefaultTopicLayout(createTopicContext(m, { packRoot: '/data/root' }));
    expect(defaultTopicCampPrefixes().has('stw')).toBe(true);
    expect(defaultTopicCampPrefixes().has(startup[0]!)).toBe(false);
  });

  it('with no layout the startup prefixes are used, and unset is still a startup bug', () => {
    setDefaultTopicCampPrefixes(['acc']);
    expect([...defaultTopicCampPrefixes()]).toEqual(['acc']);
    clearDefaultTopicCampPrefixesForTests();
    expect(() => defaultTopicCampPrefixes()).toThrow();
  });
});
