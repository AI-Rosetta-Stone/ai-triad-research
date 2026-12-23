// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2163 D2c part 1: which data root the boot readiness check validates, by the kind of topic list.
import { describe, it, expect, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import { assertBootConfig, chooseBootDataRootCheck, runBootDataRootCheck, type BootRegistryView } from '../bootDataRootCheck.js';
import type { SiteTopic } from '../../../../lib/topic/siteTopics.js';

const topic = (id: string, over: Partial<SiteTopic> = {}): SiteTopic => ({ id, dataRoot: `/packs/${id}`, stateRoot: `/state/${id}`, derived: 'required', ...over } as SiteTopic);
const view = (over: Partial<BootRegistryView> & { topics?: SiteTopic[] } = {}): BootRegistryView => {
  const topics = over.topics ?? [topic('energy'), topic('ai-policy')];
  return { derived: false, defaultId: 'energy', list: { topics }, ...over };
};
const deps = (processRepo?: string, processDataRoot = '/packs/energy', storageMode = 'filesystem') => ({ validateLegacy: vi.fn(async () => undefined), validateTopic: vi.fn(async () => undefined), processRepo, processDataRoot, storageMode });

describe('chooseBootDataRootCheck', () => {
  it('a derived one-topic list keeps the legacy check', () => {
    expect(chooseBootDataRootCheck(view({ derived: true, topics: [topic('ai-policy')], defaultId: 'ai-policy' }))).toEqual({ kind: 'legacy', reason: 'derived-list' });
  });
  it('an explicit list validates the DEFAULT topic itself, not the first one and not another', () => {
    const c = chooseBootDataRootCheck(view({ defaultId: 'ai-policy' }));
    expect(c).toMatchObject({ kind: 'topic', topic: { id: 'ai-policy' } });
  });
  it('an explicit list whose default topic names a repo keeps the legacy check', () => {
    const c = chooseBootDataRootCheck(view({ topics: [topic('energy', { repo: 'org/energy' } as Partial<SiteTopic>), topic('ai-policy')] }));
    expect(c).toEqual({ kind: 'legacy', reason: 'default-topic-repo' });
  });
  it('a repo on a NON-default topic does not change the default topic check', () => {
    const c = chooseBootDataRootCheck(view({ topics: [topic('energy'), topic('ai-policy', { repo: 'org/ai' } as Partial<SiteTopic>)] }));
    expect(c).toMatchObject({ kind: 'topic', topic: { id: 'energy' } });
  });
  it('an id that is not in the list throws instead of falling back to anything', () => {
    expect(() => chooseBootDataRootCheck(view({ defaultId: 'nope' }))).toThrow();
  });
});

describe('runBootDataRootCheck', () => {
  it('derived: legacy validator only, nothing else, no warn', async () => {
    const d = deps();
    await runBootDataRootCheck(view({ derived: true }), d);
    expect(d.validateLegacy).toHaveBeenCalledTimes(1);
    expect(d.validateTopic).not.toHaveBeenCalled();
  });
  it('explicit: the topic validator over the default topic only; the legacy root is never read', async () => {
    const d = deps();
    await runBootDataRootCheck(view(), d);
    expect(d.validateTopic).toHaveBeenCalledTimes(1);
    expect(d.validateTopic.mock.calls[0][0]).toMatchObject({ id: 'energy', dataRoot: '/packs/energy' });
    expect(d.validateLegacy).not.toHaveBeenCalled();
  });
  it('explicit, default repo EQUAL to GITHUB_REPO (case aside): the legacy validator, no failure', async () => {
    const d = deps('Org/Energy ', '/packs/energy', 'github-api');
    await runBootDataRootCheck(view({ topics: [topic('energy', { repo: 'org/energy' } as Partial<SiteTopic>)] }), d);
    expect(d.validateLegacy).toHaveBeenCalledTimes(1);
    expect(d.validateTopic).not.toHaveBeenCalled();
  });
  it.each([['a different repo', 'org/other'], ['GITHUB_REPO unset', undefined], ['GITHUB_REPO blank', '  ']])(
    'explicit, default repo with %s: the start FAILS naming both, and nothing is validated', async (_n, processRepo) => {
      const d = deps(processRepo, '/packs/energy', 'github-api');
      const run = runBootDataRootCheck(view({ topics: [topic('energy', { repo: 'org/energy' } as Partial<SiteTopic>)] }), d);
      await expect(run).rejects.toThrow(/org\/energy/);
      await expect(run).rejects.toThrow(/process-wide repository/);
      expect(d.validateLegacy).not.toHaveBeenCalled();
      expect(d.validateTopic).not.toHaveBeenCalled();
    });
  it('the failure names the GITHUB_REPO value as well as the listed repo (Quality p/17#317)', async () => {
    const d = deps('org/other', '/packs/energy', 'github-api');
    await expect(runBootDataRootCheck(view({ topics: [topic('energy', { repo: 'org/energy' } as Partial<SiteTopic>)] }), d)).rejects.toThrow(/org\/other/);
  });
  it('t/2824: explicit, default topic dataRoot is the process data root (spelled differently): validated', async () => {
    const d = deps(undefined, '/packs//energy/');
    await runBootDataRootCheck(view({ topics: [topic('energy', { dataRoot: '/packs/energy' })] }), d);
    expect(d.validateTopic).toHaveBeenCalledTimes(1);
  });
  it('t/2824: explicit, default topic dataRoot differs from the process data root: the start FAILS naming both, nothing is validated', async () => {
    const d = deps(undefined, '/data');
    const run = runBootDataRootCheck(view(), d);
    await expect(run).rejects.toThrow('/packs/energy');
    await expect(run).rejects.toThrow("is '/data'");
    await expect(run).rejects.toThrow(/process data root/);
    expect(d.validateTopic).not.toHaveBeenCalled();
    expect(d.validateLegacy).not.toHaveBeenCalled();
  });
  it('t/2824: a derived list and a repo default are not subject to the directory rule', async () => {
    const a = deps(undefined, '/elsewhere');
    await runBootDataRootCheck(view({ derived: true }), a);
    expect(a.validateLegacy).toHaveBeenCalledTimes(1);
    const b = deps('org/energy', '/elsewhere', 'github-api');
    await runBootDataRootCheck(view({ topics: [topic('energy', { repo: 'org/energy' } as Partial<SiteTopic>)] }), b);
    expect(b.validateLegacy).toHaveBeenCalledTimes(1);
  });
  it('t/2875 step 8: a default that names a repo hands its entry to the legacy check; a derived list hands none', async () => {
    const d = deps('org/energy', '/packs/energy', 'github-api');
    await runBootDataRootCheck(view({ topics: [topic('energy', { repo: 'org/energy' } as Partial<SiteTopic>)] }), d);
    expect((d.validateLegacy.mock.calls[0] as unknown[])[0]).toMatchObject({ id: 'energy' });
    const plain = deps();
    await runBootDataRootCheck(view({ derived: true }), plain);
    expect((plain.validateLegacy.mock.calls[0] as unknown[])[0]).toBeUndefined();
  });
  it('a failing check rejects with its own error (the caller records it for /readyz)', async () => {
    const d = deps(); d.validateTopic.mockRejectedValue(new Error('sentinel missing'));
    await expect(runBootDataRootCheck(view(), d)).rejects.toThrow('sentinel missing');
  });
});

describe('server.ts boot wiring (a source pin: a fake context would not see it)', () => {
  const src = fs.readFileSync(path.resolve(__dirname, '../server.ts'), 'utf-8');
  it('the boot readiness check is run over the topic registry with both validators', () => {
    expect(src).toMatch(/runBootDataRootCheck\(topicRegistry,\s*\{[^}]*validateLegacy: async \(t\) => fileIO\.validateDataRoot\(t && buildTopicReadinessContext\(await topicResolver\.forTopic\(t\.id\), t\.derived\)\)[^}]*validateTopic: async \(t\) => validateTopicDataRoot\(t, buildTopicReadinessContext\(await topicResolver\.forTopic\(t\.id\), t\.derived\)\)[^}]*processRepo: process\.env\.GITHUB_REPO/);
    expect(src).toContain('processDataRoot: getDataRoot()'); // t/2824
    expect(src).toContain('onDefaultContext: setDefaultTopicLayout'); // t/2875: the resolver hands the default topic context to the layout slot
    expect(src).toContain('.then(() => readDefaultContextWithin(() => topicResolver.current()))');
    // t/2875 step 7: the configuration refusals run BEFORE the default context is read, so a wrong entry does not wait out the 180 s budget
    expect(src.indexOf('assertBootConfig(topicRegistry')).toBeGreaterThan(src.indexOf('requireDefaultTopicLayout();'));
    expect(src.indexOf('assertBootConfig(topicRegistry')).toBeLessThan(src.indexOf('readDefaultContextWithin(() => topicResolver.current())'));
    expect(src).toContain('.then(() => readDefaultContextWithin(() => topicResolver.current())).then(() => runBootDataRootCheck('); // t/2875: a failed read is NOT swallowed, so the boot never spends a second wait in the data-root check (warm gate 300 s) // t/2875: required, and the context read BEFORE the data-root check, which reads getTaxonomyDir
    expect(src).toContain('.then(() => topicResolver.forTopic(topicRegistry.defaultId))'); // t/2825: the default topic manifest must name the listed id after WHICHEVER check ran (derived list, repo default, directory default)
    expect(src).not.toMatch(/void fileIO\.validateDataRoot\(\)\.then/);
  });
});

// t/2875 step 7 (PA t/2875#34): the four combinations of process mode and default entry, decided from the configuration alone.
describe('assertBootConfig (t/2875 step 7)', () => {
  const entry = (repo?: string) => view({ topics: [topic('energy', (repo === undefined ? {} : { repo }) as Partial<SiteTopic>)] });
  const cfg = (storageMode: string, processRepo?: string) => ({ storageMode, processRepo, processDataRoot: '/packs/energy' });
  it('github-api, entry names the process repo: accepted', () => {
    expect(() => assertBootConfig(entry('org/energy'), cfg('github-api', 'Org/Energy'))).not.toThrow();
  });
  it('github-api, entry names NO repo: refused at once, naming the missing repo and GITHUB_REPO', () => {
    expect(() => assertBootConfig(entry(), cfg('github-api', 'org/data'))).toThrow(/names no repo.*GITHUB_REPO='org\/data'/);
  });
  it('filesystem, entry names no repo and the process data root: accepted', () => {
    expect(() => assertBootConfig(entry(), cfg('filesystem'))).not.toThrow();
  });
  it('filesystem, entry names a repo: refused', () => {
    expect(() => assertBootConfig(entry('org/energy'), cfg('filesystem', 'org/energy'))).toThrow(/names repo 'org\/energy'.*not github-api/);
  });
  it('a derived list is never refused', () => {
    expect(() => assertBootConfig(view({ derived: true }), cfg('github-api', 'org/data'))).not.toThrow();
  });
});
