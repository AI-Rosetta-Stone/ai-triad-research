// @vitest-environment node
//
// t/911 (t/910 (a)): the session branch name is decided once, in a request, and stored; background paths read it and
// never compute or create one (Security t/911#3, option C). Branch existence on GitHub is faked through a Set.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('../security/userContext.js', async (orig) => ({
  ...(await orig<typeof import('../security/userContext.js')>()),
  getStorageUserId: () => 'anon-123e4567-e89b-12d3-a456-426614174000',
}));

import {
  SessionBranchManager, BRANCH_PREFIX, sanitizeBranchName, setSessionBranchNameStore, resolveBackgroundBranchName,
  _resetSessionBranchNamesForTest, _seedSessionBranchNameForTest, type SessionBranchNameStore,
} from '../storage/sessionBranchManager.js';
import { _setSessionBranchKeyForTest } from '../security/sessionBranchKey.js';
import { log } from '../logger.js';

const PRINCIPAL = 'someone@example.com';
const LEGACY = BRANCH_PREFIX + sanitizeBranchName(PRINCIPAL);

let existing: Set<string>;
let created: string[];

function makeManager(): SessionBranchManager {
  const backend = { createBranch: vi.fn(async (name: string) => { created.push(name); existing.add(name); }) };
  const manager = new SessionBranchManager(backend as never);
  vi.spyOn(manager as unknown as { branchExistsOnGitHub: (n: string) => Promise<boolean> }, 'branchExistsOnGitHub')
    .mockImplementation(async (name: string) => existing.has(name));
  return manager;
}

/** One map standing in for the private shared store that every replica reads. */
function sharedNameStore(): SessionBranchNameStore & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    async read(p) { return map.get(p) ?? null; },
    async writeIfAbsent(p, name) { if (!map.has(p)) map.set(p, name); return map.get(p)!; },
    async overwrite(p, name) { map.set(p, name); },
  };
}

beforeEach(() => {
  existing = new Set();
  created = [];
  _resetSessionBranchNamesForTest();
  _setSessionBranchKeyForTest(null);
});
afterEach(() => {
  vi.restoreAllMocks();
  _setSessionBranchKeyForTest(null);
  _resetSessionBranchNamesForTest();
});

describe('session branch names (t/911)', () => {
  it('(a) with a key, a request creates the opaque branch, stores its name, and a background commit on another replica uses it', async () => {
    _setSessionBranchKeyForTest(Buffer.alloc(32, 7));
    const store = sharedNameStore();
    setSessionBranchNameStore(store);

    const replicaA = makeManager();
    const branch = await replicaA.ensureBranch(PRINCIPAL);

    expect(created).toEqual([branch]);
    expect(branch).toMatch(new RegExp(`^${BRANCH_PREFIX}s[0-9a-f]{20}$`));
    for (const part of ['someone', 'example', '@']) expect(branch).not.toContain(part);
    expect(store.map.get(PRINCIPAL)).toBe(branch);

    // Another replica: a new manager with no in-memory session, and no key loaded (a failed vault read). It must still
    // use the decided name, because it reads the stored one instead of computing.
    _setSessionBranchKeyForTest(null);
    makeManager();
    expect(await resolveBackgroundBranchName(PRINCIPAL)).toBe(branch);
    expect(created).toEqual([branch]); // nothing new was created
  });

  it('(b) a background commit with no stored name and no legacy branch creates nothing and WARNs', async () => {
    setSessionBranchNameStore(sharedNameStore());
    makeManager();
    const warn = vi.spyOn(log.storage, 'warn').mockImplementation(() => undefined);
    expect(await resolveBackgroundBranchName(PRINCIPAL)).toBeNull();
    expect(created).toEqual([]);
    expect(warn).toHaveBeenCalledWith(expect.anything(), expect.stringContaining('background commit skipped'));
  });

  it('(c) with no stored name and an existing legacy branch, the background commit goes to the legacy branch', async () => {
    setSessionBranchNameStore(sharedNameStore());
    makeManager();
    existing.add(LEGACY);
    expect(await resolveBackgroundBranchName(PRINCIPAL)).toBe(LEGACY);
    expect(created).toEqual([]);
  });

  it('(d) without a key, ensureBranch keeps the legacy name', async () => {
    const manager = makeManager();
    expect(await manager.ensureBranch(PRINCIPAL)).toBe(LEGACY);
    expect(created).toEqual([LEGACY]);
  });

  it('with a key and an existing legacy branch, the legacy branch is found and used, not a second opaque one', async () => {
    _setSessionBranchKeyForTest(Buffer.alloc(32, 7));
    const store = sharedNameStore();
    setSessionBranchNameStore(store);
    existing.add(LEGACY);
    const manager = makeManager();
    expect(await manager.ensureBranch(PRINCIPAL)).toBe(LEGACY);
    expect(created).toEqual([]);
    expect(store.map.get(PRINCIPAL)).toBe(LEGACY);
  });

  it('two replicas deciding together agree: the second adopts the name the first stored', async () => {
    const store = sharedNameStore();
    setSessionBranchNameStore(store);
    // Replica B decided first, with a key.
    _setSessionBranchKeyForTest(Buffer.alloc(32, 7));
    const decidedByB = await makeManager().ensureBranch(PRINCIPAL);
    // Replica A has no session in memory and no key; the stored name wins over its own (legacy) candidate.
    _setSessionBranchKeyForTest(null);
    const a = makeManager();
    expect(await a.ensureBranch(PRINCIPAL)).toBe(decidedByB);
    expect(created).toEqual([decidedByB]);
  });

  it('a stored name that lost the create-only race is the one used', async () => {
    const racing: SessionBranchNameStore = {
      async read() { return null; },
      async writeIfAbsent() { return `${BRANCH_PREFIX}sdecidedelsewhere0000`; },
      async overwrite() { /* not used */ },
    };
    setSessionBranchNameStore(racing);
    const manager = makeManager();
    expect(await manager.ensureBranch(PRINCIPAL)).toBe(`${BRANCH_PREFIX}sdecidedelsewhere0000`);
    expect(created).toEqual([`${BRANCH_PREFIX}sdecidedelsewhere0000`]); // created only after adopting the winner
  });

  it('checkBranchExists registers an existing legacy branch and stores its name; with none it stores nothing', async () => {
    const store = sharedNameStore();
    setSessionBranchNameStore(store);
    const manager = makeManager();
    expect(await manager.checkBranchExists(PRINCIPAL)).toBe(false);
    expect(store.map.size).toBe(0);
    existing.add(LEGACY);
    expect(await manager.checkBranchExists(PRINCIPAL)).toBe(true);
    expect(manager.getActiveBranch(PRINCIPAL)).toBe(LEGACY);
    expect(store.map.get(PRINCIPAL)).toBe(LEGACY);
  });

  it('a name store failure while resolving in the background skips the commit rather than guessing', async () => {
    setSessionBranchNameStore({ async read() { throw new Error('store down'); }, async writeIfAbsent(_p, n) { return n; }, async overwrite() { /* not used */ } });
    makeManager();
    existing.add(LEGACY);
    vi.spyOn(log.storage, 'warn').mockImplementation(() => undefined);
    expect(await resolveBackgroundBranchName(PRINCIPAL)).toBeNull();
  });

  describe('key required (Security step 1b)', () => {
    const OLD = process.env.SESSION_BRANCH_KEY_REQUIRED;
    beforeEach(() => { process.env.SESSION_BRANCH_KEY_REQUIRED = '1'; });
    afterEach(() => { if (OLD === undefined) delete process.env.SESSION_BRANCH_KEY_REQUIRED; else process.env.SESSION_BRANCH_KEY_REQUIRED = OLD; });

    it('a null creatable name refuses to create: 503, code SESSION_BRANCH_KEY_REQUIRED, no branch, nothing stored', async () => {
      const store = sharedNameStore();
      setSessionBranchNameStore(store);
      const manager = makeManager();
      await expect(manager.ensureBranch(PRINCIPAL)).rejects.toMatchObject({ httpStatus: 503, code: 'SESSION_BRANCH_KEY_REQUIRED' });
      expect(created).toEqual([]);
      expect(store.map.size).toBe(0);
      expect(manager.getActiveBranch(PRINCIPAL)).toBeUndefined();
    });

    it('an existing legacy branch is still found and used (lookup is unchanged)', async () => {
      setSessionBranchNameStore(sharedNameStore());
      existing.add(LEGACY);
      expect(await makeManager().ensureBranch(PRINCIPAL)).toBe(LEGACY);
      expect(created).toEqual([]);
    });

    it('with the key loaded it creates the opaque branch as usual', async () => {
      _setSessionBranchKeyForTest(Buffer.alloc(32, 7));
      const branch = await makeManager().ensureBranch(PRINCIPAL);
      expect(branch).toMatch(new RegExp(`^${BRANCH_PREFIX}s[0-9a-f]{20}$`));
      expect(created).toEqual([branch]);
    });

    it('a stored name whose branch is gone is not recreated when the key is missing', async () => {
      _seedSessionBranchNameForTest(PRINCIPAL, LEGACY); // decided earlier; the branch was merged and deleted
      await expect(makeManager().ensureBranch(PRINCIPAL)).rejects.toMatchObject({ code: 'SESSION_BRANCH_KEY_REQUIRED' });
      expect(created).toEqual([]);
    });

    it('stale legacy name, key loaded: the branch is gone, so a request creates the opaque one and overwrites the stored name', async () => {
      _setSessionBranchKeyForTest(Buffer.alloc(32, 7));
      const store = sharedNameStore();
      store.map.set(PRINCIPAL, LEGACY); // decided before the key existed; the legacy branch was merged and deleted
      setSessionBranchNameStore(store);
      const branch = await makeManager().ensureBranch(PRINCIPAL);
      expect(branch).toMatch(new RegExp(`^${BRANCH_PREFIX}s[0-9a-f]{20}$`));
      expect(created).toEqual([branch]);
      expect(store.map.get(PRINCIPAL)).toBe(branch);
    });

    it('a stored name is reused while its branch exists: no overwrite, nothing created', async () => {
      _setSessionBranchKeyForTest(Buffer.alloc(32, 7));
      const store = sharedNameStore();
      store.map.set(PRINCIPAL, LEGACY);
      existing.add(LEGACY);
      setSessionBranchNameStore(store);
      expect(await makeManager().ensureBranch(PRINCIPAL)).toBe(LEGACY);
      expect(created).toEqual([]);
      expect(store.map.get(PRINCIPAL)).toBe(LEGACY);
    });

    it('a background path never overwrites or creates, even when the stored branch is gone', async () => {
      const store = sharedNameStore();
      store.map.set(PRINCIPAL, LEGACY);
      setSessionBranchNameStore(store);
      makeManager();
      expect(await resolveBackgroundBranchName(PRINCIPAL)).toBe(LEGACY); // reads what was decided
      expect(created).toEqual([]);
      expect(store.map.get(PRINCIPAL)).toBe(LEGACY);
    });

    it('the storage id passed to the key is the canonical one from the request context', async () => {
      _setSessionBranchKeyForTest(Buffer.alloc(32, 7));
      const a = await makeManager().ensureBranch('Someone@Example.com');
      _resetSessionBranchNamesForTest();
      existing.clear();
      const b = await makeManager().ensureBranch('someone@example.com');
      expect(a).toBe(b); // two spellings of the principal, one storage id, one branch
    });
  });

  it('a seeded name (test seam) is what a background path returns', async () => {
    makeManager();
    _seedSessionBranchNameForTest('alice', 'api-session/alice');
    expect(await resolveBackgroundBranchName('alice')).toBe('api-session/alice');
  });
});
