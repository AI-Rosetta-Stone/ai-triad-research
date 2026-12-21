// @vitest-environment node
// t/1204: submitToCommunity refuses a source that is already a community item or already submitted.
// t/1205: the fail-open path logs the id and the error and records an event; Quality's mutation gaps.
// Not covered by design: two concurrent submits of the same item (read-then-write, no lock).

import { describe, it, expect, vi, beforeEach } from 'vitest';

const files = new Map<string, string>();
const { warnSpy, recordSpy, readSpy, state } = vi.hoisted(() => ({ warnSpy: vi.fn(), recordSpy: vi.fn(), readSpy: vi.fn(), state: { failReadFor: '', failMessage: 'blob read failed' } }));
const norm = (p: string) => p.split('\\').join('/');

vi.mock('../storage/fileIO.js', () => ({
  getUserContentBackend: () => ({
    readFile: vi.fn(async (p: string) => { readSpy(norm(p)); if (state.failReadFor && norm(p).includes(state.failReadFor)) throw new Error(state.failMessage); return files.get(norm(p)) ?? null; }),
    writeFile: vi.fn(async (p: string, c: string) => { files.set(norm(p), c); }),
    listDirectory: vi.fn(async (dir: string) => {
      const prefix = `${norm(dir)}/`;
      return [...files.keys()].filter(k => k.startsWith(prefix)).map(k => k.slice(prefix.length)).filter(n => !n.includes('/'));
    }),
  }),
  assertSafeId: (id: string, label: string) => { if (!id || id.includes('..') || id.includes('/')) throw Object.assign(new Error(`Invalid ${label}: got "${id}"`), { statusCode: 400 }); }, // like fileIO.assertSafeId: 400, message embeds the id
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
import { findDuplicateSubmission, sourceIdOf } from '../community/duplicateSubmission.js';
import { aiTopic } from './communityTopics.js';

const sub = (id: string, over: Record<string, unknown>) =>
  files.set(`/data/community/_submissions/sub-${id}.json`, JSON.stringify({ id, type: 'debate', originalId: 'd1', submittedBy: 'bob', submittedAt: 'x', status: 'pending', data: {}, ...over }));
const debate = { id: 'd1', title: 'AI vs real-world Physics labs', transcript: [] };

beforeEach(() => { files.clear(); warnSpy.mockClear(); recordSpy.mockClear(); readSpy.mockClear(); state.failReadFor = ''; state.failMessage = 'blob read failed'; });

describe('submitToCommunity duplicate guard (t/1204)', () => {
  it('accepts a first submission', async () => {
    await expect(submitToCommunity('debate', debate, undefined, aiTopic)).resolves.toMatchObject({ submissionId: expect.any(String) });
  });

  it('refuses 409 a source that is already a community item of that type', async () => {
    files.set('/data/community/debates/debate-d1.json', JSON.stringify({ id: 'd1' }));
    await expect(submitToCommunity('debate', debate, undefined, aiTopic)).rejects.toMatchObject({ statusCode: 409 });
    expect([...files.keys()].filter(k => k.includes('_submissions'))).toEqual([]); // nothing was written
  });

  it('a community item of ANOTHER type with the same id does not block', async () => {
    files.set('/data/community/chats/chat-d1.json', JSON.stringify({ id: 'd1' }));
    await expect(submitToCommunity('debate', debate, undefined, aiTopic)).resolves.toBeTruthy();
  });

  it.each(['pending', 'approved'])('refuses 409 a source with a %s submission, even from another user', async (status) => {
    sub('s1', { status, submittedBy: 'bob' });
    await expect(submitToCommunity('debate', debate, undefined, aiTopic)).rejects.toMatchObject({ statusCode: 409 });
  });

  it('a rejected earlier submission does not block a new one', async () => {
    sub('s1', { status: 'rejected' });
    await expect(submitToCommunity('debate', debate, undefined, aiTopic)).resolves.toBeTruthy();
  });

  it('the same id under another type does not block', async () => {
    sub('s1', { type: 'chat', originalId: 'd1' });
    await expect(submitToCommunity('debate', debate, undefined, aiTopic)).resolves.toBeTruthy();
  });

  it('two submissions of the same new item: the second is refused', async () => {
    await submitToCommunity('debate', debate, undefined, aiTopic);
    await expect(submitToCommunity('debate', debate, undefined, aiTopic)).rejects.toMatchObject({ statusCode: 409 });
  });

  it('an unsafe id is not treated as a community item: no throw, no item read, one WARN with the id, NO event (t/1205)', async () => {
    await expect(submitToCommunity('debate', { id: '../x', title: 't' }, undefined, aiTopic)).resolves.toBeTruthy();
    expect(readSpy.mock.calls.some(c => String(c[0]).includes('community/debates/'))).toBe(false); // assertSafeId stops the read
    const warns = warnSpy.mock.calls.filter(c => String(c[1]).includes('duplicate check'));
    expect(warns).toHaveLength(1);
    expect(warns[0][0]).toMatchObject({ type: 'debate', id: '../x' });
    expect(recordSpy).not.toHaveBeenCalled(); // a 400 is WARN only: no recorder event, no stack
  });

  it('an unsafe id of 5000 characters logs a WARN with id and message each at most 200 chars, and records no event (Security)', async () => {
    const long = `../${'a'.repeat(5000)}`;
    await expect(submitToCommunity('debate', { id: long, title: 't' }, undefined, aiTopic)).resolves.toBeTruthy();
    const warns = warnSpy.mock.calls.filter(c => String(c[1]).includes('duplicate check'));
    expect(warns).toHaveLength(1);
    expect(warns[0][0].id).toHaveLength(80); // the id is cut to exactly 80
    expect(warns[0][0].err.length).toBeLessThanOrEqual(200);
    expect(recordSpy).not.toHaveBeenCalled();
  });

  it('an unreadable item file does not block: one WARN with id and error message, one event with the stack (t/1205)', async () => {
    state.failReadFor = 'community/debates/debate-d1.json';
    await expect(submitToCommunity('debate', debate, undefined, aiTopic)).resolves.toBeTruthy();
    const warns = warnSpy.mock.calls.filter(c => String(c[1]).includes('duplicate check'));
    expect(warns).toHaveLength(1);
    expect(warns[0][0]).toMatchObject({ type: 'debate', id: 'd1', err: 'blob read failed' });
    expect(recordSpy).toHaveBeenCalledTimes(1);
    expect(recordSpy.mock.calls[0][0].error).toMatchObject({ message: 'blob read failed', stack: expect.any(String) });
  });

  it('an id of 100 chars is logged as exactly its first 80 chars in the WARN and the recorder message (read failure)', async () => {
    const id = 'b'.repeat(100);
    state.failReadFor = `debate-${id}.json`;
    await expect(submitToCommunity('debate', { id, title: 't' }, undefined, aiTopic)).resolves.toBeTruthy();
    const warn = warnSpy.mock.calls.find(c => String(c[1]).includes('duplicate check'));
    expect(warn![0].id).toBe('b'.repeat(80));
    expect(recordSpy).toHaveBeenCalledTimes(1);
    const message = recordSpy.mock.calls[0][0].message as string;
    expect(message.endsWith(` ${'b'.repeat(80)}`)).toBe(true);
    expect(message).not.toContain('b'.repeat(81));
  });

  it('a read failure with a very long message is cut to 200 chars in the WARN and the event', async () => {
    state.failReadFor = 'community/debates/debate-d1.json';
    state.failMessage = 'x'.repeat(5000);
    await expect(submitToCommunity('debate', debate, undefined, aiTopic)).resolves.toBeTruthy();
    const warn = warnSpy.mock.calls.find(c => String(c[1]).includes('duplicate check'));
    expect(warn![0].err).toHaveLength(200); // exactly 200: kills a cap of 100 as well as no cap
    expect(recordSpy).toHaveBeenCalledTimes(1);
    const recorded = recordSpy.mock.calls[0][0].error;
    expect(recorded.message).toHaveLength(200);
    // a stack begins with the message, so an uncut stack here would be over 5000 chars: it is cut to 2000
    expect(recorded.stack.length).toBeLessThanOrEqual(2000);
    expect(recorded.stack.length).toBeGreaterThan(200);
  });

  it('a normal refusal and a normal accept record no event', async () => {
    await submitToCommunity('debate', debate, undefined, aiTopic);
    await expect(submitToCommunity('debate', debate, undefined, aiTopic)).rejects.toMatchObject({ statusCode: 409 });
    expect(recordSpy).not.toHaveBeenCalled();
  });

  it('a live submission of the same type with a DIFFERENT source id does not block (Quality gap 1)', async () => {
    sub('s1', { originalId: 'other-id', status: 'pending' });
    sub('s2', { originalId: 'other-id-2', status: 'approved' });
    await expect(submitToCommunity('debate', debate, undefined, aiTopic)).resolves.toBeTruthy();
  });

  it('the global pending cap counts only pending submissions: 500 non-pending ones do not fill it (Quality gap 3)', async () => {
    for (let i = 0; i < 500; i++) sub(`n${i}`, { originalId: `x${i}`, status: i % 2 ? 'approved' : 'rejected', submittedBy: `u${i}` });
    await expect(submitToCommunity('debate', debate, undefined, aiTopic)).resolves.toBeTruthy();
  });

  it('the two 409 refusals have distinct messages (Quality gap 4)', async () => {
    sub('s1', { status: 'pending' });
    const submitted = await submitToCommunity('debate', debate, undefined, aiTopic).catch((e: Error) => e);
    files.clear();
    files.set('/data/community/debates/debate-d1.json', JSON.stringify({ id: 'd1' }));
    const community = await submitToCommunity('debate', debate, undefined, aiTopic).catch((e: Error) => e);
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

describe('op-ed sets (t/1743, t/1741): an op-ed set has set_id and no id', () => {
  const oped = { set_id: 'set-1', topic: 'T', params: {}, created_at: '2026-01-01T00:00:00Z', opeds: [] };
  const opedSubs = () => [...files.entries()].filter(([k]) => k.includes('_submissions')).map(([, v]) => JSON.parse(v));

  it('sourceIdOf: set_id for an op-ed, id for the others, undefined when absent or not a string', () => {
    expect(sourceIdOf('oped', oped)).toBe('set-1');
    expect(sourceIdOf('oped', { id: 'o1' })).toBe('o1');
    expect(sourceIdOf('debate', { id: 'd1', set_id: 'x' })).toBe('d1');
    expect(sourceIdOf('oped', { set_id: 5 })).toBeUndefined();
    expect(sourceIdOf('oped', null)).toBeUndefined();
  });

  it('stores the set_id as originalId, and a second submission of the same set is refused 409 with code already-submitted', async () => {
    await submitToCommunity('oped', oped, undefined, aiTopic);
    expect(opedSubs()[0].originalId).toBe('set-1');
    await expect(submitToCommunity('oped', oped, undefined, aiTopic)).rejects.toMatchObject({ statusCode: 409, code: 'already-submitted' });
    expect(opedSubs()).toHaveLength(1); // nothing new was written
  });

  it('a different set, and a rejected earlier submission of the same set, do not block', async () => {
    await submitToCommunity('oped', oped, undefined, aiTopic);
    await expect(submitToCommunity('oped', { ...oped, set_id: 'set-2' }, undefined, aiTopic)).resolves.toBeTruthy();
    for (const k of [...files.keys()].filter(k => k.includes('_submissions'))) {
      const v = JSON.parse(files.get(k)!); if (v.originalId === 'set-1') files.set(k, JSON.stringify({ ...v, status: 'rejected' }));
    }
    await expect(submitToCommunity('oped', oped, undefined, aiTopic)).resolves.toBeTruthy();
  });

  it('the already-community-item refusal carries code already-community-item', async () => {
    files.set('/data/community/debates/debate-d1.json', JSON.stringify({ id: 'd1' }));
    await expect(submitToCommunity('debate', debate, undefined, aiTopic)).rejects.toMatchObject({ statusCode: 409, code: 'already-community-item' });
  });
});
