// @vitest-environment node

// t/1002: the t693-owner mode of the community cleanup tool moves a pre-t/693 item's storage id from
// submitted_by_display to owner_storage_id and stores the pseudonym as the display.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../config.js', () => ({ resolveDataPath: (p: string) => `/data/${p}` }));
vi.mock('../logger.js', () => ({ log: { server: { warn: vi.fn(), info: vi.fn(), debug: vi.fn() } } }));

import { planCleanup, applyCleanup, verifyCleanup, pruneVersions, ownerRewrittenBytes, type CleanupStore } from '../community/communityCleanup.js';
import { communityPseudonym, communityItemOwnerKey } from '../community/submitterPseudonym.js';
import { setAnonSessionSecret, clearAnonSessionSecret } from '../security/anonSessionSigning.js';

interface Blob { text: string; etag: number; versions: { id: string; text: string }[] }
const blobs = new Map<string, Blob>();
const deletedVersions: string[] = [];

const store: CleanupStore = {
  async list(dir) { return [...blobs.keys()].filter(k => k.startsWith(`${dir}/`)).map(k => k.slice(dir.length + 1)); },
  async read(p) { const b = blobs.get(p); return b ? { text: b.text, etag: String(b.etag) } : null; },
  async write(p, text) { const b = blobs.get(p)!; b.versions.push({ id: `v${b.versions.length}`, text: b.text }); b.text = text; b.etag++; },
  async remove(p) { blobs.delete(p); },
  async listVersions(p) { const b = blobs.get(p)!; return [...b.versions.map(v => ({ versionId: v.id, isCurrent: false })), { versionId: 'cur', isCurrent: true }]; },
  async deleteVersion(p, id) { const b = blobs.get(p)!; b.versions = b.versions.filter(v => v.id !== id); deletedVersions.push(`${p}@${id}`); },
};

const put = (p: string, body: unknown) => blobs.set(p, { text: JSON.stringify(body, null, 2), etag: 1, versions: [{ id: 'v0', text: 'OLD_VERSION_a@example.com' }] });
const legacy = (id: string, display: string) => ({ id, title: 'T', transcript: [], community_metadata: { submitted_by_display: display, approved_at: 'x', original_id: 'uuid' } });

beforeEach(() => {
  blobs.clear(); deletedVersions.length = 0;
  setAnonSessionSecret(Buffer.alloc(32, 7));
  put('community/debates/debate-a.json', legacy('a', 'alice@example.com'));
  put('community/chats/chat-b.json', legacy('b', 'bob@example.com'));
  put('community/inquiries/inquiry-c.json', legacy('c', 'carol@example.com'));
  put('community/opeds/oped-d.json', { id: 'd', community_metadata: { submitted_by_display: communityPseudonym('dan@example.com'), owner_storage_id: 'dan@example.com' } }); // since t/693
  put('community/debates/debate-e.json', { id: 'e', title: 'no metadata' });
  blobs.set('community/debates/_index.json', { text: '{}', etag: 1, versions: [] });
});
afterEach(() => clearAnonSessionSecret());

describe('ownerRewrittenBytes (t/1002)', () => {
  it('moves the id to owner_storage_id and stores the pseudonym; the rest of the item is unchanged', () => {
    const raw = JSON.stringify(legacy('a', 'alice@example.com'));
    const c = ownerRewrittenBytes(raw)!;
    const out = JSON.parse(c.post);
    expect(out.community_metadata).toEqual({ submitted_by_display: communityPseudonym('alice@example.com'), approved_at: 'x', original_id: 'uuid', owner_storage_id: 'alice@example.com' });
    expect(out.title).toBe('T');
    expect(c.idempotent).toBe(true);
    expect(communityItemOwnerKey(out)).toBe('alice@example.com'); // the owner keeps access
  });

  it('is a no-op for an already-owned item, an item with no display and an item with no metadata', () => {
    expect(ownerRewrittenBytes(JSON.stringify({ community_metadata: { owner_storage_id: 'x', submitted_by_display: 'Contributor-1' } }))).toBeNull();
    expect(ownerRewrittenBytes(JSON.stringify({ community_metadata: { approved_at: 'x' } }))).toBeNull();
    expect(ownerRewrittenBytes(JSON.stringify({ id: 'e' }))).toBeNull();
  });

  it('skips an item whose display is already a pseudonym, and still rewrites a storage id (SO condition 1)', () => {
    for (const d of ['Contributor', 'Contributor-0a1b2c3d', communityPseudonym('x@example.com')]) {
      expect(ownerRewrittenBytes(JSON.stringify({ community_metadata: { submitted_by_display: d } })), d).toBeNull();
    }
    // a storage id that merely starts with the word is still an id
    for (const d of ['Contributor@example.com', 'Contributor-zz', 'contributor', 'Contributor-0a1b2c3d4']) {
      expect(ownerRewrittenBytes(JSON.stringify({ community_metadata: { submitted_by_display: d } })), d).not.toBeNull();
    }
  });

  it('refuses without the pseudonym key instead of storing the fixed word', () => {
    clearAnonSessionSecret();
    expect(() => ownerRewrittenBytes(JSON.stringify(legacy('a', 'alice@example.com')))).toThrow();
  });
});

describe('plan, apply, verify, prune in t693-owner mode (t/1002)', () => {
  it('freezes exactly the legacy items (incl. inquiries), holds no values, and binds the mode into the hash', async () => {
    const r = await planCleanup(store, 't693-owner');
    expect(r.ticket).toBe('t/693');
    expect(r.targets.map(t => t.blob)).toEqual(['community/chats/chat-b.json', 'community/debates/debate-a.json', 'community/inquiries/inquiry-c.json']);
    expect(r.counts).toMatchObject({ targets: 3, targets_chats: 1, targets_debates: 1, targets_inquiries: 1, targets_opeds: 0 });
    expect(JSON.stringify(r)).not.toMatch(/example\.com|Contributor-/);
    expect(r.sha256).toBe((await planCleanup(store, 't693-owner')).sha256);
    expect(r.sha256).not.toBe((await planCleanup(store, 't940')).sha256);
  });

  it('the t/940 mode still skips inquiries', async () => {
    const r = await planCleanup(store);
    expect(r.targets.some(t => t.type === 'inquiries')).toBe(false);
    expect(r.counts.targets_inquiries).toBeUndefined();
  });

  it('dry run writes nothing; apply rewrites exactly the targets; verify matches; prune removes old versions only after read-back', async () => {
    const r = await planCleanup(store, 't693-owner');
    expect(await applyCleanup(store, r, { go: r.sha256, apply: false })).toMatchObject({ wouldWrite: 3, written: 0 });
    await expect(pruneVersions(store, r, { go: r.sha256, apply: true })).rejects.toThrow(); // not rewritten yet
    expect(await applyCleanup(store, r, { go: r.sha256, apply: true })).toMatchObject({ written: 3, preMismatch: 0, postMismatch: 0, conflict: 0 });
    expect(await verifyCleanup(store, r)).toEqual({ targets: 3, matchPost: 3, notPost: 0, missing: 0 });
    for (const t of r.targets) {
      const meta = JSON.parse(blobs.get(t.blob)!.text).community_metadata;
      expect(meta.submitted_by_display).toMatch(/^Contributor-[0-9a-f]{8}$/);
      expect(meta.owner_storage_id).toMatch(/@example\.com$/);
    }
    expect(blobs.get('community/opeds/oped-d.json')!.text).toContain('dan@example.com'); // untouched
    const planSha = (await pruneVersions(store, r, { go: r.sha256, apply: false })).planSha256;
    const p = await pruneVersions(store, r, { go: r.sha256, apply: true, planSha });
    expect(p).toMatchObject({ deleted: 6, skippedBadListing: 0 }); // v0 plus the version the apply pushed, per target
    expect(deletedVersions.filter(d => d.endsWith('@v0')).sort()).toEqual(r.targets.map(t => `${t.blob}@v0`).sort());
    expect((await planCleanup(store, 't693-owner')).targets).toEqual([]); // a second plan finds nothing
  });

  it('prune plan (t/1002): the dry run freezes the versions per blob; apply needs that plan hash and deletes exactly it', async () => {
    const r = await planCleanup(store, 't693-owner');
    await applyCleanup(store, r, { go: r.sha256, apply: true });
    const dry = await pruneVersions(store, r, { go: r.sha256, apply: false, printPlan: true });
    expect(dry.planSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(dry.perBlob).toEqual({ 'community/chats/chat-b.json': 2, 'community/debates/debate-a.json': 2, 'community/inquiries/inquiry-c.json': 2 });
    expect(dry.plan?.map(p => p.blob)).toEqual(r.targets.map(t => t.blob));
    expect(JSON.stringify(dry)).not.toMatch(/example\.com/);
    expect(deletedVersions).toEqual([]);
    expect((await pruneVersions(store, r, { go: r.sha256, apply: false })).planSha256).toBe(dry.planSha256); // stable
    expect((await pruneVersions(store, r, { go: r.sha256, apply: false })).plan).toBeUndefined(); // ids only on request

    // no plan hash, or the wrong one: refused, nothing deleted
    await expect(pruneVersions(store, r, { go: r.sha256, apply: true })).rejects.toThrow(/plan hash/);
    await expect(pruneVersions(store, r, { go: r.sha256, apply: true, planSha: 'f'.repeat(64) })).rejects.toThrow(/plan hash/);
    expect(deletedVersions).toEqual([]);

    // a blob gained a version after the plan was reviewed: the old hash no longer matches
    blobs.get('community/chats/chat-b.json')!.versions.push({ id: 'vnew', text: 'x' });
    await expect(pruneVersions(store, r, { go: r.sha256, apply: true, planSha: dry.planSha256 })).rejects.toThrow(/plan hash/);
    expect(deletedVersions).toEqual([]);
    blobs.get('community/chats/chat-b.json')!.versions.pop();

    const res = await pruneVersions(store, r, { go: r.sha256, apply: true, planSha: dry.planSha256 });
    expect(res).toMatchObject({ deleted: 6, skippedBadListing: 0, nonCurrentAfter: 0 });
    // nothing outside the plan: the deletes are exactly the frozen (blob, version) pairs, never a current version,
    // never a blob outside the record (the already-owned op-ed and the no-metadata debate keep their history)
    const planned = (dry.plan ?? []).flatMap(p => p.versionIds.map(id => `${p.blob}@${id}`)).sort();
    expect([...deletedVersions].sort()).toEqual(planned);
    expect(deletedVersions.some(d => d.endsWith('@cur'))).toBe(false);
    expect(deletedVersions.some(d => d.includes('oped-d') || d.includes('debate-e'))).toBe(false);
  });

  it('refuses a go that is not the record hash', async () => {
    const r = await planCleanup(store, 't693-owner');
    await expect(applyCleanup(store, r, { go: 'nope', apply: true })).rejects.toThrow();
  });
});
