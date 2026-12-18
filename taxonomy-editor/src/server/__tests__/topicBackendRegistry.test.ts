// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi } from 'vitest';
import path from 'path';
import os from 'os';
import { createTopicRegistry } from '../topicRegistry.js';
import { createTopicBackendRegistry, NEGATIVE_TTL_MS } from '../storage/topicBackendRegistry.js';
import type { GitHubAPIBackend } from '../storage/githubAPIBackend.js';
import type { GitHubAPIBackendConfig } from '../storage/githubBackendSupport.js';

const root = path.resolve(os.tmpdir(), 'tbr-fixture');
const entry = (id: string, repo: string, installationId: string, extra: object = {}) => ({ id, dataRoot: path.join(root, id, 'd'), stateRoot: path.join(root, id, 's'), repo, installationId, ...extra });
const list = JSON.stringify({ default: 'alpha', topics: [entry('alpha', 'o/alpha-data', '11'), entry('beta', 'o/beta-data', '22', { branch: 'beta-main' }), entry('gamma', 'o/gamma-data', '33')] });
const topics = createTopicRegistry({ settingText: list, derived: () => ({ dataRoot: root, stateRoot: root }), builtinTopicId: 'alpha', warn: () => {} });

function harness(creds: Record<string, string | null>) {
  const configs: GitHubAPIBackendConfig[] = [];
  const credentialsFor = vi.fn(async (t: { id: string; repo?: string }) => (creds[t.id] ? { repo: t.repo as string, token: creds[t.id] as string, mode: 'app' as const } : null));
  let t = 1_000;
  const reg = createTopicBackendRegistry({
    topics, cacheRoot: path.join(root, 'cache'), credentialsFor, now: () => t,
    baseConfig: { pollLease: { accountUrl: 'https://x', maxReplicas: 2 } },
    makeBackend: (c) => { configs.push(c); return { getBaseBranch: () => c.baseBranch ?? 'main' } as unknown as GitHubAPIBackend; },
  });
  return { reg, configs, credentialsFor, advance: (ms: number) => { t += ms; } };
}

describe('topicBackendRegistry (t/2173 PR6)', () => {
  it('builds one backend per topic from that topic\'s own entry (repo, cache dir, lease blob, branch)', async () => {
    const h = harness({ alpha: 'tok-a', beta: 'tok-b' });
    const a = await h.reg.get('alpha');
    const b = await h.reg.get('beta');
    expect(a.backend).not.toBe(b.backend);
    expect(await h.reg.get('alpha')).toBe(a); // one build per topic
    expect(h.configs).toHaveLength(2);
    const [ca, cb] = h.configs as [GitHubAPIBackendConfig, GitHubAPIBackendConfig];
    expect(ca.cacheDir).not.toBe(cb.cacheDir);
    expect(ca.cacheDir.endsWith(path.join('cache', 'alpha'))).toBe(true);
    expect(ca.pollLease?.blobName).toBe('alpha/poll-state');
    expect(cb.pollLease?.blobName).toBe('beta/poll-state');
    expect(ca.baseBranch).toBeUndefined();
    expect(cb.baseBranch).toBe('beta-main');
    // each backend's credentials seam answers for its own repository only
    expect((await ca.credentials!())?.repo).toBe('o/alpha-data');
    expect((await cb.credentials!())?.repo).toBe('o/beta-data');
  });

  it('a topic with no credentials is a fixed error, builds nothing, and never falls back to another topic', async () => {
    const h = harness({ alpha: 'tok-a', beta: null });
    await expect(h.reg.get('beta')).rejects.toMatchObject({ code: 'topic_credentials_missing' });
    expect(h.configs).toHaveLength(0);
    expect(h.credentialsFor).toHaveBeenCalledTimes(1);
    expect(h.credentialsFor).toHaveBeenCalledWith(expect.objectContaining({ id: 'beta' }));
    expect(await h.reg.get('alpha')).toBeTruthy(); // the other topic is unaffected
  });

  it('remembers the refusal for the negative window, then asks again', async () => {
    const h = harness({ beta: null });
    await expect(h.reg.get('beta')).rejects.toMatchObject({ code: 'topic_credentials_missing' });
    await expect(h.reg.get('beta')).rejects.toMatchObject({ code: 'topic_credentials_missing' });
    expect(h.credentialsFor).toHaveBeenCalledTimes(1);
    expect(h.reg.health().beta).toBe('no_credentials');
    h.advance(NEGATIVE_TTL_MS + 1);
    await expect(h.reg.get('beta')).rejects.toMatchObject({ code: 'topic_credentials_missing' });
    expect(h.credentialsFor).toHaveBeenCalledTimes(2);
  });

  it('recovers once credentials appear after the window', async () => {
    const creds: Record<string, string | null> = { beta: null };
    const h = harness(creds);
    await expect(h.reg.get('beta')).rejects.toBeTruthy();
    creds.beta = 'tok-b';
    h.advance(NEGATIVE_TTL_MS + 1);
    expect((await h.reg.get('beta')).topicId).toBe('beta');
    expect(h.reg.health().beta).toBe('ready');
  });

  it('health() builds nothing and an unknown topic is refused by the list', async () => {
    const h = harness({});
    expect(h.reg.health()).toEqual({ alpha: 'unbuilt', beta: 'unbuilt', gamma: 'unbuilt' });
    expect(h.credentialsFor).not.toHaveBeenCalled();
    await expect(h.reg.get('nope')).rejects.toMatchObject({ code: 'unknown_topic' });
  });
});
