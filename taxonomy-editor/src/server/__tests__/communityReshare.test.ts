// @vitest-environment node
// t/2469 (t/2466): a debate copied from a published community debate is refused 409 `already_published`; nothing is written. Keyed on the community origin
// (`copied_from_community`), from the body or the submitter's stored copy. A first submission, a removed origin and other types still go through.

import { describe, it, expect, vi, beforeEach } from 'vitest';

const files = new Map<string, string>();
const norm = (p: string) => p.split('\\').join('/');

vi.mock('../storage/fileIO.js', () => ({
  getUserContentBackend: () => ({
    readFile: vi.fn(async (p: string) => files.get(norm(p)) ?? null),
    writeFile: vi.fn(async (p: string, c: string) => { files.set(norm(p), c); }),
    listDirectory: vi.fn(async (dir: string) => {
      const prefix = `${norm(dir)}/`;
      return [...files.keys()].filter(k => k.startsWith(prefix)).map(k => k.slice(prefix.length)).filter(n => !n.includes('/'));
    }),
  }),
  assertSafeId: (id: string, label: string) => { if (!id || id.includes('..') || id.includes('/')) throw Object.assign(new Error(`Invalid ${label}`), { statusCode: 400 }); },
}));
vi.mock('../config.js', () => ({ resolveDataPath: (p: string) => `/data/${p}` }));
vi.mock('../logger.js', () => ({ log: { server: { warn: vi.fn(), info: vi.fn(), debug: vi.fn(), error: vi.fn() } } }));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
vi.mock('../runtimeConfig.js', () => ({ getConfig: () => ({ community: { maxPendingPerUser: 20, globalPendingCap: 500 } }) }));
vi.mock('../security/userContext.js', async (orig) => ({
  ...(await orig<typeof import('../security/userContext.js')>()),
  getStorageUserId: () => 'alice',
  getStableId: () => undefined,
}));

import { submitToCommunity } from '../community/community.js';
import { log } from '../logger.js';
import { aiTopic } from './communityTopics.js';

const published = (id: string) => files.set(`/data/community/debates/debate-${id}.json`, JSON.stringify({ id }));
const stored = (id: string, extra: Record<string, unknown>) => files.set(`/data/users/alice/debates/debate-${id}.json`, JSON.stringify({ id, title: 'T', ...extra }));
const submissionFiles = () => [...files.keys()].filter(k => k.includes('_submissions'));
const copy = { id: 'my-copy', title: 'T', transcript: [], copied_from_community: 'c1', community_metadata: { approved_at: 'x' } };

beforeEach(() => { files.clear(); vi.clearAllMocks(); });

describe('a re-share of a published community debate is refused (t/2469)', () => {
  it('refuses 409 already_published when the body names a published origin, and writes nothing', async () => {
    published('c1');
    await expect(submitToCommunity('debate', copy, undefined, aiTopic)).rejects.toMatchObject({ statusCode: 409, code: 'already_published' });
    expect(submissionFiles()).toEqual([]);
    expect(vi.mocked(log.server.info).mock.calls.filter(c => String(c[1]).includes('t/2469'))).toHaveLength(1);
  });

  it('a body that drops the field is still refused when the submitter\'s stored copy carries the origin', async () => {
    published('c1');
    stored('my-copy', { copied_from_community: 'c1' });
    await expect(submitToCommunity('debate', { id: 'my-copy', title: 'T', transcript: [] }, undefined, aiTopic)).rejects.toMatchObject({ statusCode: 409, code: 'already_published' });
    expect(submissionFiles()).toEqual([]);
  });

  it('an origin that is no longer published does not block (the item was removed)', async () => {
    await expect(submitToCommunity('debate', copy, undefined, aiTopic)).resolves.toMatchObject({ submissionId: expect.any(String) });
    expect(submissionFiles()).toHaveLength(1);
  });

  it('a first submission with no origin still works', async () => {
    published('c1');
    await expect(submitToCommunity('debate', { id: 'own', title: 'T', transcript: [] }, undefined, aiTopic)).resolves.toMatchObject({ submissionId: expect.any(String) });
  });

  it('an unsafe origin does not block and does not read outside the folder', async () => {
    await expect(submitToCommunity('debate', { ...copy, copied_from_community: '../x' }, undefined, aiTopic)).resolves.toBeTruthy();
  });

  it('another type with the same field is not checked', async () => {
    published('c1');
    await expect(submitToCommunity('chat', { id: 'ch1', title: 'T', copied_from_community: 'c1' }, undefined, aiTopic)).resolves.toBeTruthy();
  });
});
