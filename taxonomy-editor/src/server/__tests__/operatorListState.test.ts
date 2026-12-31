// @vitest-environment node
// t/2431: the sign-in, role and usage-limit lists read through the site-state module. Rules: t/2431#2, #6 (Tech Lead), #9 (Security).
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { StateBlobPort } from '../storage/siteStatePort.js';

type Modules = Awaited<ReturnType<typeof load>>;

/** Fresh modules: each list, and the tier file cache, is module state. */
async function load() {
  vi.resetModules();
  const wiring = await import('../storage/siteStateWiring.js');
  const auth = await import('../authorizedUsers.js');
  const roles = await import('../roleRecords.js');
  const tiers = await import('../ai/proxyTiers.js');
  const { log } = await import('../logger.js');
  const { OPERATOR_MAX_AGE_MS, OPERATOR_READ_TIMEOUT_MS, OPERATOR_REFRESH_MS } = await import('../storage/operatorListState.js');
  return { wiring, auth, roles, tiers, log, OPERATOR_MAX_AGE_MS, OPERATOR_READ_TIMEOUT_MS, OPERATOR_REFRESH_MS };
}

/** A blob service in memory. `down` makes every read fail; `hang` makes it never answer. */
function blobs() {
  const data = new Map<string, string>();
  const state = { down: false, hang: false };
  const read = vi.fn(async (name: string) => {
    if (state.down) throw new Error('blob unreachable');
    if (state.hang) return new Promise<never>(() => undefined);
    const text = data.get(name);
    return text === undefined ? null : { text, etag: String(text.length) + text.slice(-8) };
  });
  const write = vi.fn(async () => ({ etag: 'w' }));
  const readIfChanged = vi.fn(async (name: string, etag: string) => {
    const r = await read(name);
    if (r === null) return null;
    return r.etag === etag ? { notModified: true as const } : { notModified: false as const, ...r };
  });
  const set = (store: string, text: string | null): void => {
    const name = `site-state/${store}/current.json`;
    if (text === null) data.delete(name); else data.set(name, text);
  };
  return { port: { read, write, readIfChanged } as unknown as StateBlobPort, state, set, read, write, readIfChanged };
}

const PHASES = (n: number): Record<string, string> => ({ SITE_STATE_PHASES: `admin-allowlist=0,authorized-users=${n},role-records=${n},proxy-tiers=${n}` });
const users = (...names: string[]) => JSON.stringify({ users: names.map(name => ({ name })) });
const records = (...people: string[]) => JSON.stringify({ version: 1, records: people.map(person => ({ person, topic: 'ai-policy', role: 'admin' })) });
const tierFile = (readOnly: boolean) => JSON.stringify({ users: [{ name: 'bob', tier: 'byok', readOnly }] });
const HOSTED = { CONTAINER_APP_NAME: 'app' } as NodeJS.ProcessEnv;
const UNHOSTED = {} as NodeJS.ProcessEnv;

let root: string;
const put = (file: string, text: string): void => fs.writeFileSync(path.join(root, file), text);

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'oplist-'));
  process.env.AI_TRIAD_STATE_ROOT = root;
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  vi.setSystemTime(new Date('2027-01-15T12:00:00Z'));
});
afterEach(() => {
  vi.useRealTimers();
  delete process.env.AI_TRIAD_STATE_ROOT;
  fs.rmSync(root, { recursive: true, force: true });
});

const names = (m: Modules, env = HOSTED) => m.auth.currentAllowlist(env)?.users.map(u => u.name) ?? null;
const roleCount = (m: Modules) => m.roles.loadRoleRecords({ stateRoot: root, topicIds: ['ai-policy'] });
const bobReadOnly = (m: Modules) => m.tiers.resolveTier('bob', 'aad').readOnly ?? false;

describe('phase 0: the file, exactly as before, and no blob call', () => {
  async function at0() {
    const m = await load();
    const b = blobs();
    b.state.down = true;
    m.wiring.wireSiteState(PHASES(0), b.port);
    await m.wiring.primeOperatorLists();
    return { m, b };
  }

  it.each([
    ['present', () => put('authorized-users.json', users('ann')), ['ann']],
    ['absent', () => undefined, []],
    ['malformed', () => put('authorized-users.json', '{nope'), []],
    ['unreadable', () => fs.mkdirSync(path.join(root, 'authorized-users.json')), []],
  ] as const)('authorized users, file %s', async (_case, arrange, hosted) => {
    arrange();
    const { m, b } = await at0();
    expect(names(m)).toEqual(hosted);
    expect(m.auth.currentAllowlist(HOSTED)).toEqual(m.auth.resolveAllowlist(HOSTED));
    expect(m.auth.currentAllowlist(UNHOSTED)).toEqual(m.auth.resolveAllowlist(UNHOSTED));
    expect(b.read).not.toHaveBeenCalled();
  });

  it.each([
    ['present', () => put('role-records.json', records('google:a@example.com')), 1],
    ['absent', () => undefined, 0],
    ['malformed', () => put('role-records.json', '{nope'), 0],
    ['unreadable', () => fs.mkdirSync(path.join(root, 'role-records.json')), 0],
  ] as const)('role records, file %s', async (_case, arrange, count) => {
    arrange();
    const { m, b } = await at0();
    expect(roleCount(m).records).toHaveLength(count);
    expect(b.read).not.toHaveBeenCalled();
  });

  it.each([
    ['present', () => put('proxy-tiers.json', tierFile(true)), true],
    ['absent', () => undefined, false],
    ['malformed', () => put('proxy-tiers.json', '{nope'), false],
    ['unreadable', () => fs.mkdirSync(path.join(root, 'proxy-tiers.json')), false],
  ] as const)('proxy tiers, file %s', async (_case, arrange, readOnly) => {
    arrange();
    const { m, b } = await at0();
    expect(bobReadOnly(m)).toBe(readOnly);
    expect(b.read).not.toHaveBeenCalled();
  });
});

describe('phase 1: as phase 0, the file and no blob call', () => {
  it('answers all three lists from their files', async () => {
    put('authorized-users.json', users('ann'));
    put('role-records.json', records('google:a@example.com'));
    put('proxy-tiers.json', tierFile(true));
    const m = await load();
    const b = blobs();
    b.state.down = true;
    m.wiring.wireSiteState(PHASES(1), b.port);
    await m.wiring.primeOperatorLists();
    expect(names(m)).toEqual(['ann']);
    expect(roleCount(m).records).toHaveLength(1);
    expect(bobReadOnly(m)).toBe(true);
    expect(b.read).not.toHaveBeenCalled();
  });
});

describe('phase 2: the file answers; the blob is compared and never written', () => {
  it('serves the file, logs a match without any entry, and reports a difference without writing', async () => {
    put('authorized-users.json', users('ann-private-name'));
    const m = await load();
    const b = blobs();
    b.set('authorized-users', users('ann-private-name'));
    const info = vi.spyOn(m.log.server, 'info');
    const warn = vi.spyOn(m.log.server, 'warn');
    m.wiring.wireSiteState(PHASES(2), b.port);

    expect(names(m)).toEqual(['ann-private-name']);
    await vi.waitFor(() => expect(info.mock.calls.some(c => JSON.stringify(c).includes('compareEqual'))).toBe(true));

    b.set('authorized-users', users());
    await vi.advanceTimersByTimeAsync(m.OPERATOR_REFRESH_MS);
    expect(names(m)).toEqual(['ann-private-name']);
    await vi.waitFor(() => expect(warn.mock.calls.some(c => JSON.stringify(c).includes('mismatches'))).toBe(true));
    expect(b.write).not.toHaveBeenCalled();
    expect(JSON.stringify([...info.mock.calls, ...warn.mock.calls])).not.toContain('ann-private-name');
  });

  it('compares at most once per interval, and not at all while the answer is waiting', async () => {
    put('authorized-users.json', users('ann'));
    const m = await load();
    const b = blobs();
    b.state.hang = true;
    m.wiring.wireSiteState(PHASES(2), b.port);
    expect(names(m)).toEqual(['ann']);
    expect(names(m)).toEqual(['ann']);
    await vi.waitFor(() => expect(b.read).toHaveBeenCalled()); // the file read before it is real I/O, which advancing the fake clock does not wait for
    await vi.advanceTimersByTimeAsync(1_000);
    expect(b.read).toHaveBeenCalledTimes(1);
  });
});

describe('phase 3: the blob answers', () => {
  async function at3(arrange: (b: ReturnType<typeof blobs>) => void = () => undefined) {
    const m = await load();
    const b = blobs();
    arrange(b);
    m.wiring.wireSiteState(PHASES(3), b.port);
    await m.wiring.primeOperatorLists();
    const refresh = async (): Promise<void> => {
      await Promise.all([m.auth.authorizedUsersList.refresh(), m.roles.roleRecordsList.refresh(), m.tiers.proxyTiersList.refresh()]);
    };
    const later = async (ms: number): Promise<void> => { await vi.advanceTimersByTimeAsync(ms); await refresh(); };
    return { m, b, refresh, later };
  }
  const listed = (b: ReturnType<typeof blobs>): void => b.set('authorized-users', users('ann'));

  it('a user revoked in the blob is revoked although the file still lists them', async () => {
    put('authorized-users.json', users('ann', 'mallory'));
    const { m } = await at3(listed);
    expect(names(m)).toEqual(['ann']);
    expect(m.auth.allowlistRequiredButMissing(HOSTED)).toBe(false);
  });

  it('an unreachable blob keeps the last good copy for 90 s, then denies every sign-in and is not ready', async () => {
    put('authorized-users.json', users('ann', 'mallory'));
    const { m, b, later } = await at3(listed);
    b.state.down = true;
    await later(m.OPERATOR_MAX_AGE_MS);
    expect(names(m)).toEqual(['ann']);
    await later(1);
    expect(names(m)).toEqual([]);
    expect(names(m, UNHOSTED)).toEqual([]); // any required-auth mode, hosted or not
    expect(m.auth.currentAllowlist({ AUTH_OPTIONAL: '1' } as NodeJS.ProcessEnv)).toBeNull();
    expect(m.auth.allowlistRequiredButMissing(UNHOSTED)).toBe(true);
    b.state.down = false;
    await later(1);
    expect(names(m)).toEqual(['ann']);
  });

  it('the 90 s run from when the read started, not from when it answered', async () => {
    const m = await load();
    const b = blobs();
    const slow = 3_000;
    b.read.mockImplementationOnce(() => new Promise((resolve) => setTimeout(() => resolve({ text: users('ann'), etag: 'e' }), slow)));
    m.wiring.wireSiteState(PHASES(3), b.port);
    const primed = m.auth.authorizedUsersList.refresh();
    await vi.advanceTimersByTimeAsync(slow);
    await primed;
    await vi.advanceTimersByTimeAsync(m.OPERATOR_MAX_AGE_MS - slow);
    expect(names(m)).toEqual(['ann']);
    await vi.advanceTimersByTimeAsync(1);
    expect(names(m)).toEqual([]);
  });

  it.each([['missing', null], ['malformed', '{nope'], ['the wrong shape', '{}']])('a blob that is %s denies at once', async (_case, text) => {
    put('authorized-users.json', users('ann'));
    const { m, b, refresh } = await at3(listed);
    b.set('authorized-users', text);
    await refresh();
    expect(names(m)).toEqual([]);
  });

  it('a blob that is missing denies at once even when the file cannot be read', async () => {
    const { m, b, refresh } = await at3(listed);
    fs.mkdirSync(path.join(root, 'authorized-users.json'));
    b.set('authorized-users', null);
    await refresh();
    expect(names(m)).toEqual([]);
  });

  // t/3852 + t/2431: the file read behind a missing blob is cut off, and the list still learns that the blob is missing rather than unread.
  it('a missing blob beside a hung file share denies at once, not after the 90 s', async () => {
    const { m, b } = await at3(listed);
    const { default: fsp } = await import('fs/promises');
    const hung = vi.spyOn(fsp, 'readFile').mockImplementation(() => new Promise<never>(() => undefined));
    b.set('authorized-users', null);
    const refreshed = m.auth.authorizedUsersList.refresh();
    await vi.advanceTimersByTimeAsync(1_000);
    await refreshed;
    expect(names(m)).toEqual([]);
    expect(hung).toHaveBeenCalled();
    hung.mockRestore();
  });

  it('a blob that does not parse is reported without any of its text', async () => {
    const { m, b, refresh } = await at3(listed);
    const warn = vi.spyOn(m.log.server, 'warn');
    b.set('authorized-users', 'ann-private-name, not json');
    await refresh();
    expect(warn.mock.calls.some(c => JSON.stringify(c).includes('does not parse'))).toBe(true);
    expect(JSON.stringify(warn.mock.calls)).not.toContain('ann-private');
  });

  it('a first read that fails denies, never reads the file, and recovers on a later read', async () => {
    put('authorized-users.json', users('mallory'));
    const { m, b, refresh } = await at3((x) => { x.state.down = true; });
    expect(names(m)).toEqual([]);
    b.state.down = false;
    listed(b);
    await refresh();
    expect(names(m)).toEqual(['ann']);
  });

  it('a hung read does not hold the start, and its late answer is never applied', async () => {
    const m = await load();
    const b = blobs();
    let answer!: (r: { text: string; etag: string }) => void;
    b.read.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    m.wiring.wireSiteState(PHASES(3), b.port);
    const primed = m.auth.authorizedUsersList.refresh();
    await vi.advanceTimersByTimeAsync(m.OPERATOR_READ_TIMEOUT_MS);
    await primed;
    answer({ text: users('late'), etag: 'old' });
    await vi.advanceTimersByTimeAsync(1);
    expect(names(m)).toEqual([]);
  });

  it('the server timer refreshes without a request', async () => {
    const m = await load();
    const b = blobs();
    listed(b);
    m.wiring.wireSiteState(PHASES(3), b.port);
    m.auth.authorizedUsersList.start();
    await vi.advanceTimersByTimeAsync(m.OPERATOR_REFRESH_MS);
    await vi.waitFor(() => expect(names(m)).toEqual(['ann']));
    m.auth.authorizedUsersList.stop();
  });

  it('role records come from the blob, and an unreadable list is zero records', async () => {
    put('role-records.json', records('google:file@example.com'));
    const { m, b, refresh } = await at3((x) => x.set('role-records', records('google:a@example.com', 'google:b@example.com')));
    expect(roleCount(m).records).toHaveLength(2);
    b.set('role-records', null);
    await refresh();
    expect(roleCount(m).records).toHaveLength(0);
  });

  it('proxy tiers: once read from the blob, a read-only block outlives a blob that is down, missing or malformed, at any age', async () => {
    put('proxy-tiers.json', tierFile(false));
    const { m, b, later } = await at3((x) => x.set('proxy-tiers', tierFile(true)));
    expect(bobReadOnly(m)).toBe(true);
    b.state.down = true;
    await later(10 * m.OPERATOR_MAX_AGE_MS);
    expect(bobReadOnly(m)).toBe(true);
    b.state.down = false;
    for (const text of [null, '{nope']) {
      b.set('proxy-tiers', text);
      await later(1);
      expect(bobReadOnly(m)).toBe(true);
    }
  });

  it('proxy tiers never read from the blob: the file answers', async () => {
    put('proxy-tiers.json', tierFile(true));
    const { m } = await at3((x) => { x.state.down = true; });
    expect(bobReadOnly(m)).toBe(true);
  });
});
