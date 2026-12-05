// @vitest-environment node
// t/1204: submitToCommunity refuses a source that is already a community item or already submitted.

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
  assertSafeId: (id: string, label: string) => { if (!id || id.includes('..') || id.includes('/')) throw new Error(`Unsafe ${label}`); },
}));
vi.mock('../config.js', () => ({ resolveDataPath: (p: string) => `/data/${p}` }));
vi.mock('../logger.js', () => ({ log: { server: { warn: vi.fn(), info: vi.fn(), debug: vi.fn() } } }));
vi.mock('../runtimeConfig.js', () => ({ getConfig: () => ({ community: { maxPendingPerUser: 20, globalPendingCap: 500 } }) }));
vi.mock('../security/userContext.js', async (orig) => ({
  ...(await orig<typeof import('../security/userContext.js')>()),
  getStorageUserId: () => 'alice',
  getStableId: () => undefined, // not an admin: submissions stay pending
}));

import { submitToCommunity } from '../community/community.js';
import { findDuplicateSubmission } from '../community/duplicateSubmission.js';

const sub = (id: string, over: Record<string, unknown>) =>
  files.set(`/data/community/_submissions/sub-${id}.json`, JSON.stringify({ id, type: 'debate', originalId: 'd1', submittedBy: 'bob', submittedAt: 'x', status: 'pending', data: {}, ...over }));
const debate = { id: 'd1', title: 'AI vs real-world Physics labs', transcript: [] };

beforeEach(() => files.clear());

describe('submitToCommunity duplicate guard (t/1204)', () => {
  it('accepts a first submission', async () => {
    await expect(submitToCommunity('debate', debate)).resolves.toMatchObject({ submissionId: expect.any(String) });
  });

  it('refuses 409 a source that is already a community item of that type', async () => {
    files.set('/data/community/debates/debate-d1.json', JSON.stringify({ id: 'd1' }));
    await expect(submitToCommunity('debate', debate)).rejects.toMatchObject({ statusCode: 409 });
    expect([...files.keys()].filter(k => k.includes('_submissions'))).toEqual([]); // nothing was written
  });

  it('a community item of ANOTHER type with the same id does not block', async () => {
    files.set('/data/community/chats/chat-d1.json', JSON.stringify({ id: 'd1' }));
    await expect(submitToCommunity('debate', debate)).resolves.toBeTruthy();
  });

  it.each(['pending', 'approved'])('refuses 409 a source with a %s submission, even from another user', async (status) => {
    sub('s1', { status, submittedBy: 'bob' });
    await expect(submitToCommunity('debate', debate)).rejects.toMatchObject({ statusCode: 409 });
  });

  it('a rejected earlier submission does not block a new one', async () => {
    sub('s1', { status: 'rejected' });
    await expect(submitToCommunity('debate', debate)).resolves.toBeTruthy();
  });

  it('the same id under another type does not block', async () => {
    sub('s1', { type: 'chat', originalId: 'd1' });
    await expect(submitToCommunity('debate', debate)).resolves.toBeTruthy();
  });

  it('two submissions of the same new item: the second is refused', async () => {
    await submitToCommunity('debate', debate);
    await expect(submitToCommunity('debate', debate)).rejects.toMatchObject({ statusCode: 409 });
  });

  it('an unsafe id is not treated as a community item (no throw from the guard)', async () => {
    await expect(submitToCommunity('debate', { id: '../x', title: 't' })).resolves.toBeTruthy();
  });
});

describe('findDuplicateSubmission', () => {
  it('matches type, source id and a live status only', () => {
    const subs = [{ type: 'debate', originalId: 'a', status: 'rejected' }, { type: 'chat', originalId: 'a', status: 'pending' }];
    expect(findDuplicateSubmission(subs, 'debate', 'a')).toBeUndefined();
    expect(findDuplicateSubmission(subs, 'chat', 'a')).toBe(subs[1]);
  });
});
