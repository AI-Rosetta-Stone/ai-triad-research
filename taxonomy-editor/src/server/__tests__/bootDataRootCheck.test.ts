// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2163 D2c part 1: which data root the boot readiness check validates, by the kind of topic list.
import { describe, it, expect, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import { chooseBootDataRootCheck, runBootDataRootCheck, type BootRegistryView } from '../bootDataRootCheck.js';
import type { SiteTopic } from '../../../../lib/topic/siteTopics.js';

const topic = (id: string, over: Partial<SiteTopic> = {}): SiteTopic => ({ id, dataRoot: `/packs/${id}`, stateRoot: `/state/${id}`, ...over } as SiteTopic);
const view = (over: Partial<BootRegistryView> & { topics?: SiteTopic[] } = {}): BootRegistryView => {
  const topics = over.topics ?? [topic('energy'), topic('ai-policy')];
  return { derived: false, defaultId: 'energy', list: { topics }, ...over };
};
const deps = () => ({ validateLegacy: vi.fn(async () => undefined), validateTopic: vi.fn(async () => undefined), warn: vi.fn() });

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
    expect(d.warn).not.toHaveBeenCalled();
  });
  it('explicit: the topic validator over the default topic only; the legacy root is never read', async () => {
    const d = deps();
    await runBootDataRootCheck(view(), d);
    expect(d.validateTopic).toHaveBeenCalledTimes(1);
    expect(d.validateTopic.mock.calls[0][0]).toMatchObject({ id: 'energy', dataRoot: '/packs/energy' });
    expect(d.validateLegacy).not.toHaveBeenCalled();
  });
  it('explicit with a default repo: legacy validator and ONE warn that names the gap', async () => {
    const d = deps();
    await runBootDataRootCheck(view({ topics: [topic('energy', { repo: 'org/energy' } as Partial<SiteTopic>)] }), d);
    expect(d.validateLegacy).toHaveBeenCalledTimes(1);
    expect(d.validateTopic).not.toHaveBeenCalled();
    expect(d.warn).toHaveBeenCalledTimes(1);
    expect(d.warn.mock.calls[0][0]).toContain('t/2161');
  });
  it('a failing check rejects with its own error (the caller records it for /readyz)', async () => {
    const d = deps(); d.validateTopic.mockRejectedValue(new Error('sentinel missing'));
    await expect(runBootDataRootCheck(view(), d)).rejects.toThrow('sentinel missing');
  });
});

describe('server.ts boot wiring (a source pin: a fake context would not see it)', () => {
  const src = fs.readFileSync(path.resolve(__dirname, '../server.ts'), 'utf-8');
  it('the boot readiness check is run over the topic registry with both validators', () => {
    expect(src).toMatch(/runBootDataRootCheck\(topicRegistry,\s*\{[^}]*validateLegacy: \(\) => fileIO\.validateDataRoot\(\)[^}]*validateTopic: validateTopicDataRoot/);
    expect(src).not.toMatch(/void fileIO\.validateDataRoot\(\)\.then/);
  });
});
