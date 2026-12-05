// @vitest-environment node
// t/1204: submitToCommunity refuses a source that is already a community item or already submitted.
// t/1205: the fail-open path logs the id and the error and records an event; Quality's mutation gaps.
// Not covered by design: two concurrent submits of the same item (read-then-write, no lock).

import { describe, it, expect, vi, beforeEach } from 'vitest';

const files = new Map<string, string>();
const { warnSpy, recordSpy, readSpy, state } = vi.hoisted(() => ({ warnSpy: vi.fn(), recordSpy: vi.fn(), readSpy: vi.fn(), state: { failReadFor: '' } }));
const norm = (p: string) => p.split('\\').join('/');

vi.mock('../storage/fileIO.js', () => ({
  getUserContentBackend: () => ({
    readFile: vi.fn(async (p: string) => { readSpy(norm(p)); if (state.failReadFor && norm(p).includes(state.failReadFor)) throw new Error('blob read failed'); return files.get(norm(p)) ?? null; }),
    writeFile: vi.fn(async (p: string, c: string) => { files.set(norm(p), c); }),
    listDirectory: vi.fn(async (dir: string) => {
      const prefix = `${norm(dir)}/`;
      return [...files.keys()].filter(k => k.startsWith(prefix)).map(k => k.slice(prefix.length)).filter(n => !n.includes('/'));
    }),
  }),
  assertSafeId: (id: string, label: string) => { if (!id || id.includes('..') || id.includes('/')) throw new Error(`Unsafe ${label}`); },
}));
vi.mock('../config.js', () => ({ resolveDataPath: (p: string) => `/data/${p}` }));
vi.mock('../logger.js', () => ({ log: { server: { warn: warnSpy, info: vi.fn(), debug: vi.fn() } } }));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: recordSpy }) }));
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

beforeEach(() => { files.clear(); warnSpy.mockClear(); recordSpy.mockClear(); readSpy.mockClear(); state.failReadFor = ''; });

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

  it('an unsafe id is not treated as a community item: no throw, no item read, one WARN with the id, one event (t/1205)', async () => {
    await expect(submitToCommunity('debate', { id: '../x', title: 't' })).resolves.toBeTruthy();
    expect(readSpy.mock.calls.some(c => String(c[0]).includes('community/debates/'))).toBe(false); // assertSafeId stops the read
    const warns = warnSpy.mock.calls.filter(c => String(c[1]).includes('duplicate check'));
    expect(warns).toHaveLength(1);
    expect(warns[0][0]).toMatchObject({ type: 'debate', id: '../x' });
    expect(recordSpy).toHaveBeenCalledTimes(1);
    expect(recordSpy.mock.calls[0][0]).toMatchObject({ type: 'system.error', component: 'community', level: 'warn', error: { name: 'Error' } });
  });

  it('an unreadable item file does not block: one WARN with id and error message, one event with the stack (t/1205)', async () => {
    state.failReadFor = 'community/debates/debate-d1.json';
    await expect(submitToCommunity('debate', debate)).resolves.toBeTruthy();
    const warns = warnSpy.mock.calls.filter(c => String(c[1]).includes('duplicate check'));
    expect(warns).toHaveLength(1);
    expect(warns[0][0]).toMatchObject({ type: 'debate', id: 'd1', err: 'blob read failed' });
    expect(recordSpy).toHaveBeenCalledTimes(1);
    expect(recordSpy.mock.calls[0][0].error).toMatchObject({ message: 'blob read failed', stack: expect.any(String) });
  });

  it('a normal refusal and a normal accept record no event', async () => {
    await submitToCommunity('debate', debate);
    await expect(submitToCommunity('debate', debate)).rejects.toMatchObject({ statusCode: 409 });
    expect(recordSpy).not.toHaveBeenCalled();
  });

  it('a live submission of the same type with a DIFFERENT source id does not block (Quality gap 1)', async () => {
    sub('s1', { originalId: 'other-id', status: 'pending' });
    sub('s2', { originalId: 'other-id-2', status: 'approved' });
    await expect(submitToCommunity('debate', debate)).resolves.toBeTruthy();
  });

  it('the global pending cap counts only pending submissions: 500 non-pending ones do not fill it (Quality gap 3)', async () => {
    for (let i = 0; i < 500; i++) sub(`n${i}`, { originalId: `x${i}`, status: i % 2 ? 'approved' : 'rejected', submittedBy: `u${i}` });
    await expect(submitToCommunity('debate', debate)).resolves.toBeTruthy();
  });

  it('the two 409 refusals have distinct messages (Quality gap 4)', async () => {
    sub('s1', { status: 'pending' });
    const submitted = await submitToCommunity('debate', debate).catch((e: Error) => e);
    files.clear();
    files.set('/data/community/debates/debate-d1.json', JSON.stringify({ id: 'd1' }));
    const community = await submitToCommunity('debate', debate).catch((e: Error) => e);
    expect(String((submitted as Error).message)).toMatch(/pending or approved community submission/);
    expect(String((community as Error).message)).toMatch(/already a community item/);
    expect((submitted as Error).message).not.toBe((community as Error).message);
  });
});

describe('findDuplicateSubmission', () => {
  it('matches type, source id and a live status only', () => {
    const subs = [{ type: 'debate', originalId: 'a', status: 'rejected' }, { type: 'chat', originalId: 'a', status: 'pending' }];
    expect(findDuplicateSubmission(subs, 'debate', 'a')).toBeUndefined();
    expect(findDuplicateSubmission(subs, 'chat', 'a')).toBe(subs[1]);
  });
});
