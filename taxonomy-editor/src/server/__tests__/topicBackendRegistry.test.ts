// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi, afterAll } from 'vitest';
import fs from 'node:fs';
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

/** What the registry calls on a built backend: initialize, the load status, shutdown. */
function fakeBackend(status: 'ready' | 'failed' = 'ready') {
  const calls = { initialize: 0, shutdown: 0 };
  return { calls, initialize: async () => { calls.initialize++; }, getDataLoadStatus: () => ({ status }), shutdown: () => { calls.shutdown++; } };
}

function harness(creds: Record<string, string | null>) {
  const configs: GitHubAPIBackendConfig[] = [];
  const credentialsFor = vi.fn(async (t: { id: string; repo?: string }) => (creds[t.id] ? { repo: t.repo as string, token: creds[t.id] as string, mode: 'app' as const } : null));
  let t = 1_000;
  const reg = createTopicBackendRegistry({
    topics, cacheRoot: path.join(root, 'cache'), credentialsFor, now: () => t,
    baseConfig: { pollLease: { accountUrl: 'https://x', maxReplicas: 2 } },
    makeBackend: (c) => { configs.push(c); return { ...fakeBackend(), getBaseBranch: () => c.baseBranch ?? 'main' } as unknown as GitHubAPIBackend; },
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
    expect(ca.dataRoot).toBe(path.join(root, 'alpha', 'd'));
    expect(cb.dataRoot).toBe(path.join(root, 'beta', 'd'));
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
    expect(h.reg.health().beta).toBe('unavailable');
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

  it('never hands the shared overlay store to a topic backend, even when the base config carries one', async () => {
    const configs: GitHubAPIBackendConfig[] = [];
    const reg = createTopicBackendRegistry({
      topics, cacheRoot: path.join(root, 'cache'), credentialsFor: async (t) => ({ repo: t.repo as string, token: 'x', mode: 'app' as const }),
      baseConfig: { sharedOverlayState: { store: {} } as never, pollIntervalMs: 1234 } as never,
      makeBackend: (c) => { configs.push(c); return fakeBackend() as unknown as GitHubAPIBackend; },
    });
    await reg.get('alpha');
    await reg.get('beta');
    expect(configs).toHaveLength(2);
    for (const c of configs) { expect(c.sharedOverlayState).toBeUndefined(); expect(c.pollIntervalMs).toBe(1234); }
  });

  it('caches a failed build (the constructor throws) for the same window, with the same error', async () => {
    let builds = 0;
    let t = 5_000;
    const reg = createTopicBackendRegistry({
      topics, cacheRoot: path.join(root, 'cache'), now: () => t, credentialsFor: async (x) => ({ repo: x.repo as string, token: 'x', mode: 'app' as const }),
      makeBackend: () => { builds++; throw new Error('boom at C:\secret\path'); },
    });
    await expect(reg.get('alpha')).rejects.toMatchObject({ code: 'topic_backend_unavailable' });
    await expect(reg.get('alpha')).rejects.toMatchObject({ code: 'topic_backend_unavailable' });
    expect(builds).toBe(1);
    const e = await reg.get('alpha').catch((x: Error) => x);
    expect(JSON.stringify([(e as Error).message, (e as { problem?: string }).problem, (e as { nextSteps?: string[] }).nextSteps])).not.toMatch(/secret|boom/);
    expect(reg.health().alpha).toBe('unavailable');
    t += NEGATIVE_TTL_MS + 1;
    await expect(reg.get('alpha')).rejects.toMatchObject({ code: 'topic_backend_unavailable' });
    expect(builds).toBe(2);
  });

  describe('a topic with no repo is a filesystem topic', () => {
    const fsRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tbr-fs-'));
    const noRepo = (id: string, extra: object = {}) => ({ id, dataRoot: path.join(fsRoot, id), stateRoot: path.join(fsRoot, `${id}-state`), ...extra });
    const fsTopics = createTopicRegistry({
      settingText: JSON.stringify({ default: 'local', topics: [noRepo('local'), entry('remote', 'o/remote-data', '44'), noRepo('mixed', { installationId: '55' })] }),
      derived: () => ({ dataRoot: root, stateRoot: root }), builtinTopicId: 'local', warn: () => {},
    });
    afterAll(() => fs.rmSync(fsRoot, { recursive: true, force: true }));

    it('gets a FilesystemBackend rooted at its own dataRoot, no session manager, and never asks for credentials', async () => {
      fs.mkdirSync(path.join(fsRoot, 'local'), { recursive: true });
      fs.writeFileSync(path.join(fsRoot, 'local', 'x.json'), '{"a":1}');
      const credentialsFor = vi.fn(async () => null);
      const reg = createTopicBackendRegistry({ topics: fsTopics, cacheRoot: path.join(root, 'cache'), credentialsFor });
      const got = await reg.get('local');
      expect(got.kind).toBe('filesystem');
      expect(got.sessionManager).toBeNull();
      expect(await got.backend.readFile(path.join(fsRoot, 'local', 'x.json'))).toBe('{"a":1}');
      await expect(got.backend.readFile(path.join(fsRoot, 'mixed', 'x.json'))).rejects.toBeTruthy(); // another topic's root is outside this backend
      expect(credentialsFor).not.toHaveBeenCalled();
      expect(reg.health().local).toBe('ready');
    });

    it('a topic that names a repo never falls back to the filesystem: null credentials stay the fixed error', async () => {
      const reg = createTopicBackendRegistry({ topics: fsTopics, cacheRoot: path.join(root, 'cache'), credentialsFor: async () => null, makeBackend: () => { throw new Error('must not build'); } });
      await expect(reg.get('remote')).rejects.toMatchObject({ code: 'topic_credentials_missing' });
    });
  });

  it('initialises each GitHub backend before it is handed out, and a backend whose load failed is shut down and refused with the fixed error', async () => {
    const made: Array<ReturnType<typeof fakeBackend>> = [];
    const reg = createTopicBackendRegistry({
      topics, cacheRoot: path.join(root, 'cache'), credentialsFor: async (t) => ({ repo: t.repo as string, token: 'x', mode: 'app' as const }),
      makeBackend: () => { const b = fakeBackend(made.length === 0 ? 'ready' : 'failed'); made.push(b); return b as unknown as GitHubAPIBackend; },
    });
    await reg.get('alpha');
    expect(made[0]?.calls).toEqual({ initialize: 1, shutdown: 0 });
    await expect(reg.get('beta')).rejects.toMatchObject({ code: 'topic_backend_unavailable' });
    expect(made[1]?.calls).toEqual({ initialize: 1, shutdown: 1 });
    expect(reg.health().beta).toBe('unavailable');
  });

  it('concurrent first requests for one topic share ONE build: one backend, one initialize, one credential probe (Second Opinion, #7899)', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const made: Array<ReturnType<typeof fakeBackend>> = [];
    const credentialsFor = vi.fn(async (t: { repo?: string }) => ({ repo: t.repo as string, token: 'x', mode: 'app' as const }));
    const reg = createTopicBackendRegistry({
      topics, cacheRoot: path.join(root, 'cache'), credentialsFor,
      makeBackend: () => { const b = fakeBackend(); const init = b.initialize; b.initialize = async () => { await gate; await init(); }; made.push(b); return b as unknown as GitHubAPIBackend; },
    });
    const pending = Array.from({ length: 8 }, () => reg.get('alpha')); // all start before the first build can finish
    release();
    const got = await Promise.all(pending);
    expect(new Set(got.map((g) => g.backend)).size).toBe(1);
    expect(made).toHaveLength(1);
    expect(made[0]?.calls.initialize).toBe(1);
    expect(credentialsFor).toHaveBeenCalledTimes(1);
  });
});
