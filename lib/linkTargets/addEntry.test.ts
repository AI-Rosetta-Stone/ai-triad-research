// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import fs from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ActionableError } from '../debate/errors.js';
import { addEntity, addOrganization, addVocabularyTerm, COINED_BY, debateRefOf, glossaryAddKey, isRefusal, type AddInput, type AuditEvent } from './addEntry.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256Hex, withLock } from './fileOps.js';
import { makeDataRoot, type TestRoot } from './__fixtures__/dataRoot.js';

const DEBATE = 'debate-7f3a9c2e-secret';
const input = (over: Partial<AddInput> = {}): AddInput => ({
  term: 'Frontier Forum', aliases: ['FF Group'], definition: 'A forum of frontier labs.', origin: { debate_id: DEBATE, entry_id: 'g-frontier-forum' },
  actor: 'desktop-admin-1', fields: { entity_type: 'institution' }, ...over,
});
const ok = <T extends object>(r: T | { refused: string }): T => {
  if ('refused' in r) throw new Error(`unexpected refusal: ${JSON.stringify(r)}`);
  return r;
};

let t: TestRoot;
let audits: AuditEvent[];
const audit = (e: AuditEvent) => { audits.push(e); };
beforeEach(() => { t = makeDataRoot(); audits = []; });
afterEach(() => { t.cleanup(); vi.restoreAllMocks(); });
const entities = () => JSON.parse(t.read(t.paths.entitiesFile)) as { entity_count: number; last_modified: string; entities: Record<string, unknown>[] };
const orgs = () => JSON.parse(t.read(t.paths.organizationsFile)) as { org_count: number; organizations: Record<string, unknown>[] };

describe('addEntity', () => {
  it('writes an approved entity with a generated id, derived dolce category and a one-way key, and audits once', async () => {
    const before = entities();
    const r = ok(await addEntity(t.paths, input(), { audit }));
    expect(r).toMatchObject({ kind: 'entity', id: 'ent-004', created: true });
    const after = entities();
    expect(after.entities.slice(0, 3)).toEqual(before.entities); // existing records untouched
    expect(after.entity_count).toBe(4);
    expect(after.last_modified).not.toBe(before.last_modified);
    const rec = after.entities[3];
    expect(rec).toMatchObject({ status: 'approved', entity_type: 'institution', dolce_category: 'non-agentive-social-object', description_provenance: 'human-authored', aliases: ['FF Group'] });
    expect((rec.created_via as { key: string }).key).toBe(glossaryAddKey(DEBATE, 'g-frontier-forum'));
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ op: 'create', kind: 'entity', id: 'ent-004', debate_ref: debateRefOf(DEBATE), glossary_entry_id: 'g-frontier-forum', actor: 'desktop-admin-1' });
    expect(audits[0].contentHash).toBe(sha256Hex(JSON.stringify(rec)));
  });

  it('never writes the raw debate id: not to the registry, the audit event or any file', async () => {
    ok(await addEntity(t.paths, input(), { audit }));
    expect(t.read(t.paths.entitiesFile)).not.toContain(DEBATE);
    expect(JSON.stringify(audits)).not.toContain(DEBATE);
    expect(debateRefOf(DEBATE)).toMatch(/^[0-9a-f]{16}$/);
    expect(debateRefOf(DEBATE)).toBe(sha256Hex(`t1616:${DEBATE}`).slice(0, 16));
  });

  it('is idempotent on (debate id, glossary entry id): a retry returns the same id, writes nothing, audits nothing', async () => {
    ok(await addEntity(t.paths, input(), { audit }));
    const bytes = t.read(t.paths.entitiesFile);
    const again = ok(await addEntity(t.paths, input(), { audit }));
    expect(again).toMatchObject({ id: 'ent-004', created: false });
    expect(t.read(t.paths.entitiesFile)).toBe(bytes);
    expect(audits).toHaveLength(1);
  });

  it('treats the same entry id in another debate as a different add', async () => {
    ok(await addEntity(t.paths, input(), { audit }));
    const other = await addEntity(t.paths, input({ term: 'Second Forum', aliases: [], origin: { debate_id: 'another-debate', entry_id: 'g-frontier-forum' } }), { audit });
    expect(ok(other)).toMatchObject({ id: 'ent-005', created: true });
  });

  it('refuses a missing entity_type with nothing written', async () => {
    const bytes = t.read(t.paths.entitiesFile);
    const r = await addEntity(t.paths, input({ fields: {} }));
    expect(r).toMatchObject({ refused: 'fields', field: 'entity_type' });
    expect(t.read(t.paths.entitiesFile)).toBe(bytes);
  });

  it('refuses text that fails the glossary plain-text rules, or carries the debate id', async () => {
    const long = Array.from({ length: 61 }, (_, i) => `w${i}`).join(' ');
    expect(await addEntity(t.paths, input({ definition: long }))).toMatchObject({ refused: 'text' });
    expect(await addEntity(t.paths, input({ definition: '<b>bold</b>' }))).toMatchObject({ refused: 'text' });
    const leaky = await addEntity(t.paths, input({ definition: `from ${DEBATE}` }));
    expect(leaky).toMatchObject({ refused: 'text', issues: [{ field: 'definition', message: 'must not contain the debate id' }] });
  });

  it('refuses a name or alias by the rejection rule, with the rule wording, and writes nothing', async () => {
    const bytes = t.read(t.paths.entitiesFile);
    const r1 = await addEntity(t.paths, input({ aliases: ['AIM'] }));
    expect(r1).toMatchObject({ refused: 'name', rule: 'common_word', reason: "is also a common word, so it can't be used as a name" });
    expect(await addEntity(t.paths, input({ term: 'zorp' }))).toMatchObject({ refused: 'name', rule: 'single_word', reason: 'single words must be a proper name or acronym' });
    expect(await addEntity(t.paths, input({ term: 'the' }))).toMatchObject({ refused: 'name', rule: 'stop', reason: "is a common word that can't be used as a name" });
    expect(await addEntity(t.paths, input({ aliases: ['zorp'] }))).toMatchObject({ refused: 'name', rule: 'single_word' });
    expect(t.read(t.paths.entitiesFile)).toBe(bytes);
  });

  it('accepts an acronym and a multi-word name, returning each mode but storing none (TL ruling C)', async () => {
    const r = ok(await addEntity(t.paths, input({ term: 'ACME', aliases: ['The Acme Group'] })));
    expect(r.modes).toEqual([{ surface: 'ACME', mode: 'exact_case' }, { surface: 'The Acme Group', mode: 'insensitive' }]);
    expect(JSON.stringify(entities().entities[3])).not.toContain('exact_case');
  });

  it('refuses a duplicate by name, alias or short name across every registry, offering the existing item', async () => {
    expect(await addEntity(t.paths, input({ term: 'Anthropic' }))).toMatchObject({ refused: 'duplicate', existing: { kind: 'organization', id: 'org-001', matchReason: 'exact' } });
    expect(await addEntity(t.paths, input({ aliases: ['NIST'] }))).toMatchObject({ refused: 'duplicate', existing: { kind: 'organization', id: 'org-014', matchReason: 'alias' } });
    expect(await addEntity(t.paths, input({ aliases: ['Apollo Program'] }))).toMatchObject({ refused: 'duplicate', existing: { kind: 'entity', id: 'ent-001' } });
    expect(await addEntity(t.paths, input({ term: 'Pending Thing' }))).toMatchObject({ refused: 'duplicate', existing: { kind: 'entity', id: 'ent-002' } });
    expect(await addEntity(t.paths, input({ term: 'AI Alignment research' }))).toMatchObject({ refused: 'duplicate', existing: { kind: 'lineage' } });
    expect(await addEntity(t.paths, input({ term: 'old term' }))).toMatchObject({ refused: 'duplicate', existing: { kind: 'vocabulary', id: 'term:old_term' } });
    expect(entities().entity_count).toBe(3);
  });

  it('refuses a stale expectedVersion as a conflict, never a merge', async () => {
    const r = await addEntity(t.paths, input(), { expectedVersion: 'not-the-current-hash' });
    expect(r).toMatchObject({ refused: 'conflict' });
    const good = ok(await addEntity(t.paths, input(), { expectedVersion: sha256Hex(t.read(t.paths.entitiesFile)) }));
    expect(good.created).toBe(true);
  });

  it('fails the create when the audit callback throws: the registry write is rolled back byte for byte and a retry succeeds (SO t/1646)', async () => {
    const bytes = t.read(t.paths.entitiesFile);
    const boom = () => { throw new Error('disk full'); };
    await expect(addEntity(t.paths, input(), { audit: boom })).rejects.toThrow(/audit write failed \(disk full\).*rolled back and NOT created/);
    expect(t.read(t.paths.entitiesFile)).toBe(bytes);
    expect(fs.existsSync(t.paths.lockFile)).toBe(false);
    const retry = ok(await addEntity(t.paths, input(), { audit }));
    expect(retry).toMatchObject({ id: 'ent-004', created: true }); // nothing was left behind, so the same id is free
    expect(audits).toHaveLength(1);
  });

  it('rolls an organization back too when its audit fails', async () => {
    const bytes = t.read(t.paths.organizationsFile);
    await expect(addOrganization(t.paths, input({ term: 'Global Board', aliases: [], fields: { type: 'advocacy' } }), { audit: () => { throw new Error('x'); } })).rejects.toBeInstanceOf(ActionableError);
    expect(t.read(t.paths.organizationsFile)).toBe(bytes);
  });

  it('reports an entry that could not be rolled back as existing WITHOUT an audit line, with its id and hash, and does not clobber the newer file', async () => {
    let hash = '';
    const err = await addEntity(t.paths, input(), {
      audit: (e) => { hash = e.contentHash; fs.appendFileSync(t.paths.entitiesFile, ' '); throw new Error('audit down'); }, // another writer got in
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ActionableError);
    expect((err as ActionableError).problem).toContain('EXISTS WITHOUT an audit line');
    expect((err as ActionableError).problem).toContain('ent-004');
    expect((err as ActionableError).problem).toContain(hash);
    expect(t.read(t.paths.entitiesFile).endsWith(' ')).toBe(true); // the foreign change is still there
  });

  it('refuses to roll back an organization whose registry another writer changed, leaves their bytes, and names its id and hash (Quality t/1646)', async () => {
    let hash = '';
    let foreign = '';
    const err = await addOrganization(t.paths, input({ term: 'Global Board', aliases: [], fields: { type: 'advocacy' } }), {
      audit: (e) => { hash = e.contentHash; fs.appendFileSync(t.paths.organizationsFile, ' '); foreign = t.read(t.paths.organizationsFile); throw new Error('audit down'); },
    }).catch((e: unknown) => e);
    const problem = (err as ActionableError).problem;
    expect(problem).toContain('EXISTS WITHOUT an audit line');
    expect(problem).toContain('org-015');
    expect(problem).toContain(hash);
    expect(t.read(t.paths.organizationsFile)).toBe(foreign);
  });

  it("re-hashes the registry file before the rename and refuses as a conflict when another writer changed it, leaving that writer's file", async () => {
    const real = fs.writeFileSync;
    let foreign = '';
    vi.spyOn(fs, 'writeFileSync').mockImplementation((file, data, o) => {
      real(file, data, o as never);
      if (String(file).endsWith('.tmp') && String(file).includes('entities.json')) { // an extraction CLI writes the registry meanwhile
        const doc = JSON.parse(fs.readFileSync(t.paths.entitiesFile, 'utf-8'));
        doc.entities[0].description = 'changed by the extraction run';
        foreign = `${JSON.stringify(doc, null, 2)}\n`;
        real(t.paths.entitiesFile, foreign);
      }
    });
    const r = await addEntity(t.paths, input(), { audit });
    vi.restoreAllMocks();
    expect(r).toMatchObject({ refused: 'conflict' });
    expect(t.read(t.paths.entitiesFile)).toBe(foreign);
    expect(fs.readdirSync(t.taxonomyDir).filter((f) => f.endsWith('.tmp'))).toEqual([]);
    expect(audits).toHaveLength(0);
    expect(fs.existsSync(t.paths.lockFile)).toBe(false);
  });

  it('leaves the file intact and no temp file when the rename fails, and audits nothing', async () => {
    const bytes = t.read(t.paths.entitiesFile);
    vi.spyOn(fs, 'renameSync').mockImplementation(() => { throw new Error('EPERM'); });
    await expect(addEntity(t.paths, input(), { audit })).rejects.toThrow('EPERM');
    vi.restoreAllMocks();
    expect(t.read(t.paths.entitiesFile)).toBe(bytes);
    expect(fs.readdirSync(t.taxonomyDir).filter((f) => f.endsWith('.tmp'))).toEqual([]);
    expect(audits).toHaveLength(0);
    expect(fs.existsSync(t.paths.lockFile)).toBe(false); // the lock is released
  });

  it('throws an ActionableError for a registry file not in its canonical layout, writing nothing', async () => {
    const compact = JSON.stringify(JSON.parse(t.read(t.paths.entitiesFile)));
    fs.writeFileSync(t.paths.entitiesFile, compact);
    await expect(addEntity(t.paths, input())).rejects.toBeInstanceOf(ActionableError);
    expect(t.read(t.paths.entitiesFile)).toBe(compact);
  });

  it('throws an ActionableError naming a missing registry file', async () => {
    fs.rmSync(t.paths.lineageFile);
    await expect(addEntity(t.paths, input())).rejects.toThrow(/Registry file not found/);
  });

  it('gives two concurrent adds different ids, and two of the same entry one record', async () => {
    const [a, b] = await Promise.all([
      addEntity(t.paths, input({ term: 'Alpha Group', aliases: [], origin: { debate_id: DEBATE, entry_id: 'g-a' } })),
      addEntity(t.paths, input({ term: 'Beta Group', aliases: [], origin: { debate_id: DEBATE, entry_id: 'g-b' } })),
    ]);
    expect(new Set([ok(a).id, ok(b).id]).size).toBe(2);
    const [c, d] = await Promise.all([addEntity(t.paths, input({ term: 'Gamma Group', aliases: [] })), addEntity(t.paths, input({ term: 'Gamma Group', aliases: [] }))]);
    expect([ok(c).created, ok(d).created].sort()).toEqual([false, true]);
    expect(entities().entities.filter((e) => e.name === 'Gamma Group')).toHaveLength(1);
  });

  it('takes over a stale lock with a WARN', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    fs.writeFileSync(t.paths.lockFile, 'dead 2020-01-01');
    const old = new Date(Date.now() - 120_000);
    fs.utimesSync(t.paths.lockFile, old, old);
    expect(ok(await addEntity(t.paths, input())).created).toBe(true);
    expect(warn.mock.calls.some((c) => String(c[0]).includes('stale lock'))).toBe(true);
  });
});

describe('withLock', () => {
  it('gives up with an ActionableError when a fresh lock is never released', async () => {
    fs.writeFileSync(t.paths.lockFile, 'busy');
    await expect(withLock(t.paths.lockFile, () => 1, { waitMs: 80 })).rejects.toBeInstanceOf(ActionableError);
    expect(fs.existsSync(t.paths.lockFile)).toBe(true); // not ours: left alone
  });

  it('lets only one of many waiters take over a stale lock: the critical sections never overlap (Security t/1626)', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    fs.writeFileSync(t.paths.lockFile, 'dead 2020-01-01');
    const old = new Date(Date.now() - 120_000);
    fs.utimesSync(t.paths.lockFile, old, old);
    let active = 0;
    let maxActive = 0;
    let ran = 0;
    await Promise.all(Array.from({ length: 8 }, () => withLock(t.paths.lockFile, async () => {
      active++; maxActive = Math.max(maxActive, active); ran++;
      await new Promise((r) => setTimeout(r, 15));
      active--;
    })));
    expect(ran).toBe(8);
    expect(maxActive).toBe(1);
    expect(fs.existsSync(t.paths.lockFile)).toBe(false);
    expect(fs.readdirSync(t.root).filter((f) => f.includes('.stale.'))).toEqual([]);
  });

  it('releases only its own lock: a lock someone else holds after a takeover is left alone', async () => {
    await withLock(t.paths.lockFile, () => { fs.writeFileSync(t.paths.lockFile, 'someone-else-now'); });
    expect(t.read(t.paths.lockFile)).toBe('someone-else-now');
  });
});

describe('optional organization fields (Security t/1626)', () => {
  const org = (fields: Record<string, unknown>) => input({ term: 'Global Standards Board', aliases: [], fields: { type: 'standards_body', ...fields } as AddInput['fields'] });
  const refused = async (fields: Record<string, unknown>) => {
    const bytes = t.read(t.paths.organizationsFile);
    const r = await addOrganization(t.paths, org(fields));
    expect(t.read(t.paths.organizationsFile)).toBe(bytes); // nothing written
    return r;
  };

  it.each([
    ['short_name', '<b>GSB</b>'], ['short_name', 'GS\u0007B'], ['short_name', 'x'.repeat(81)], ['short_name', ''], ['short_name', 5],
    ['short_name', 'from debate-7f3a9c2e-secret'],
    ['headquarters', '<img src=x>'], ['headquarters', 'Geneva\u0000'], ['headquarters', 'y'.repeat(81)], ['headquarters', 7],
  ])('refuses %s = %j, naming the field', async (field, value) => {
    expect(await refused({ [field]: value })).toMatchObject({ refused: 'fields', field });
  });

  it.each([
    'javascript:alert(1)', 'ftp://example.com', 'data:text/html,x', 'example.com', 'https://user:pw@example.com', 'https://user@example.com',
    'https://exa mple.com', 'https://example.com/\u0001', `https://example.com/${'a'.repeat(300)}`, 'https://', '', 5,
  ])('refuses url %j', async (url) => {
    expect(await refused({ url })).toMatchObject({ refused: 'fields', field: 'url' });
  });

  it.each([1999.5, 999, 2101, '2001'])('refuses founded %j', async (founded) => {
    expect(await refused({ founded })).toMatchObject({ refused: 'fields', field: 'founded' });
  });

  it.each(['true', 1, null, 'yes'])('refuses allow_short_name %j (t/1920: true or false only)', async (v) => {
    expect(await refused({ allow_short_name: v })).toMatchObject({ refused: 'fields', field: 'allow_short_name' });
  });

  it.each([true, false])('accepts allow_short_name %j (the mark scan reads it from the registry; this writer does not store it)', async (v) => {
    const r = await addOrganization(t.paths, org({ short_name: 'GSB', allow_short_name: v }));
    expect(isRefusal(r)).toBe(false);
  });

  it('accepts clean values and stores them', async () => {
    const r = ok(await addOrganization(t.paths, org({ short_name: 'GSB', url: 'https://www.example.org/about?x=1', headquarters: 'Geneva, Switzerland', founded: 1999 })));
    expect(r.created).toBe(true);
    const rec = orgs().organizations[2];
    expect(rec).toMatchObject({ short_name: 'GSB', url: 'https://www.example.org/about?x=1', headquarters: 'Geneva, Switzerland', founded: 1999 });
  });

  it('does not check these fields for an entity or a term (they are not used)', async () => {
    expect(ok(await addEntity(t.paths, input({ fields: { entity_type: 'institution', url: 'javascript:x' } as AddInput['fields'] }))).created).toBe(true);
  });
});

describe('addOrganization', () => {
  const org = (over: Partial<AddInput> = {}) => input({ term: 'Global Standards Board', aliases: ['GSB'], fields: { type: 'standards_body' }, ...over });

  it('writes an org shaped like its registry (template keys, empty values), keeps CRLF, bumps the count', async () => {
    const before = t.read(t.paths.organizationsFile);
    const r = ok(await addOrganization(t.paths, org(), { audit }));
    expect(r).toMatchObject({ id: 'org-015', created: true });
    const text = t.read(t.paths.organizationsFile);
    expect(before.length).toBeGreaterThan(0);
    expect(orgs().organizations.slice(0, 2)).toEqual(JSON.parse(before).organizations);
    expect(text.split('\n').every((l, i, a) => i === a.length - 1 || l.endsWith('\r'))).toBe(true);
    const rec = orgs().organizations[2];
    expect(Object.keys(rec)).toEqual([...Object.keys(orgs().organizations[0]).filter((k) => k !== 'pov_alignment_derived'), 'created_via']); // derived field omitted
    expect(rec).toMatchObject({ short_name: 'Global Standards Board', type: 'standards_body', status: 'active', key_figures: [], founded: null, url: '' });
    expect(orgs().org_count).toBe(3);
    expect(audits[0]).toMatchObject({ kind: 'organization', id: 'org-015', debate_ref: debateRefOf(DEBATE) });
  });

  it('requires a type from the closed list and takes the optional short name', async () => {
    expect(await addOrganization(t.paths, org({ fields: {} }))).toMatchObject({ refused: 'fields', field: 'type' });
    expect(await addOrganization(t.paths, org({ fields: { type: 'bank' } }))).toMatchObject({ refused: 'fields', field: 'type' });
    ok(await addOrganization(t.paths, org({ fields: { type: 'advocacy', short_name: 'GSB' } })));
    expect(orgs().organizations[2].short_name).toBe('GSB');
  });
});

describe('addVocabularyTerm', () => {
  const vocab = (over: Partial<AddInput> = {}) => input({ term: 'frontier stewardship', aliases: ['stewardship of frontier AI'], fields: { primary_camp_origin: 'safetyist' }, ...over });

  it('writes a provisional term file in Comp-Linguist\'s shape and one compact coinage-log bullet', async () => {
    const logBefore = t.read(t.paths.coinageLogFile);
    const r = ok(await addVocabularyTerm(t.paths, vocab(), { audit }));
    expect(r).toMatchObject({ id: 'term:frontier_stewardship', created: true });
    const file = `${t.dictionaryDir}/standardized/frontier_stewardship.json`;
    const rec = JSON.parse(t.read(file));
    expect(Object.keys(rec).sort()).toEqual([
      '$schema_version', 'canonical_form', 'characteristic_phrases', 'coinage_log_ref', 'coinage_status', 'coined_at', 'coined_by', 'coined_for_taxonomy',
      'definition', 'display_form', 'primary_camp_origin', 'rationale_for_coinage', 'translates_from_colloquial', 'used_by_nodes',
    ]);
    expect(rec).toMatchObject({ coinage_status: 'provisional', coined_by: COINED_BY, coined_for_taxonomy: true, characteristic_phrases: ['frontier stewardship', 'stewardship of frontier AI'], coinage_log_ref: 'log-entry-070', primary_camp_origin: 'safetyist' });
    const log = t.read(t.paths.coinageLogFile);
    expect(log.startsWith(logBefore.replace(/\s+$/, ''))).toBe(true); // append-only
    expect(log).toMatch(/\n## \d{4}-\d{2}-\d{2} New provisional terms \(t\/1616, coined_by desktop-admin\)\n\n- log-entry-070: \*\*frontier_stewardship\*\* \(frontier stewardship\) — provisional, coined_by desktop-admin, camp=safetyist\. Added from debate_ref [0-9a-f]{16} by desktop admin; key [0-9a-f]{64}\. Colloquial: none\.\n$/);
    expect(log).not.toContain(DEBATE);
    expect(t.read(file)).not.toContain(DEBATE);
    expect(audits[0]).toMatchObject({ kind: 'vocabulary', id: r.id, debate_ref: debateRefOf(DEBATE), actor: 'desktop-admin-1' });
    expect(audits[0].contentHash).toBe(sha256Hex(t.read(file)));
  });

  it('puts a second term of the same day under the same heading and flags a fallback camp', async () => {
    ok(await addVocabularyTerm(t.paths, vocab()));
    ok(await addVocabularyTerm(t.paths, vocab({ term: 'open weights stewardship', aliases: [], origin: { debate_id: DEBATE, entry_id: 'g-ows' }, fields: { primary_camp_origin: 'skeptic', camp_fallback: true } })));
    const log = t.read(t.paths.coinageLogFile);
    expect(log.match(/New provisional terms \(t\/1616/g)).toHaveLength(1);
    expect(log).toContain('log-entry-071: **open_weights_stewardship**');
    expect(log).toContain("camp is the first opening speaker's");
  });

  it('is idempotent and refuses duplicates, colloquial words and keys that cannot start a term', async () => {
    ok(await addVocabularyTerm(t.paths, vocab(), { audit }));
    expect(ok(await addVocabularyTerm(t.paths, vocab(), { audit })).created).toBe(false);
    expect(audits).toHaveLength(1);
    expect(await addVocabularyTerm(t.paths, vocab({ term: 'Old Term', origin: { debate_id: DEBATE, entry_id: 'g-x' } }))).toMatchObject({ refused: 'duplicate' });
    expect(await addVocabularyTerm(t.paths, vocab({ term: 'resilience', origin: { debate_id: DEBATE, entry_id: 'g-r' } }))).toMatchObject({ refused: 'name', rule: 'colloquial' });
    expect(await addVocabularyTerm(t.paths, vocab({ term: '2 fast ai', origin: { debate_id: DEBATE, entry_id: 'g-2' } }))).toMatchObject({ refused: 'name', rule: 'canonical_form' });
    expect(await addVocabularyTerm(t.paths, vocab({ term: '!!!', origin: { debate_id: DEBATE, entry_id: 'g-p' } }))).toMatchObject({ refused: 'name', rule: 'canonical_form' });
  });

  it('requires a camp from the term schema enum', async () => {
    expect(await addVocabularyTerm(t.paths, vocab({ fields: {} }))).toMatchObject({ refused: 'fields', field: 'primary_camp_origin' });
    expect(await addVocabularyTerm(t.paths, vocab({ fields: { primary_camp_origin: 'neutral' } }))).toMatchObject({ refused: 'fields' });
  });

  it('fails the create and restores the log and the term file when the audit callback throws (SO t/1646)', async () => {
    const logBefore = t.read(t.paths.coinageLogFile);
    await expect(addVocabularyTerm(t.paths, vocab(), { audit: () => { throw new Error('audit down'); } })).rejects.toThrow(/rolled back and NOT created/);
    expect(t.read(t.paths.coinageLogFile)).toBe(logBefore);
    expect(fs.existsSync(`${t.dictionaryDir}/standardized/frontier_stewardship.json`)).toBe(false);
    expect(ok(await addVocabularyTerm(t.paths, vocab(), { audit })).created).toBe(true);
  });

  describe.each([
    ['the coinage log', (p: TestRoot['paths'], _term: string) => { fs.appendFileSync(p.coinageLogFile, '\n- someone else\n'); return p.coinageLogFile; }],
    ['the term file', (p: TestRoot['paths'], term: string) => { fs.appendFileSync(term, ' '); return term; }],
  ] as const)('when %s changes between our write and the rollback', (_name, change) => {
    it('refuses the rollback, leaves the foreign bytes, and says the term EXISTS WITHOUT an audit line with its id and hash (Quality t/1646)', async () => {
      const termFile = `${t.dictionaryDir}/standardized/frontier_stewardship.json`;
      let hash = '';
      let changed = '';
      let foreign = '';
      const err = await addVocabularyTerm(t.paths, vocab(), {
        audit: (e) => { hash = e.contentHash; changed = change(t.paths, termFile); foreign = t.read(changed); throw new Error('audit down'); },
      }).catch((e: unknown) => e);
      const problem = (err as ActionableError).problem;
      expect(problem).toContain('EXISTS WITHOUT an audit line');
      expect(problem).toContain('term:frontier_stewardship');
      expect(problem).toContain(hash);
      expect(t.read(changed)).toBe(foreign); // the foreign bytes are untouched
      expect(fs.existsSync(termFile)).toBe(true); // nothing was unlinked
    });
  });

  it('refuses as a conflict, removing the term file, when the coinage log changed while writing', async () => {
    const real = fs.writeFileSync;
    vi.spyOn(fs, 'writeFileSync').mockImplementation((file, data, o) => {
      real(file, data, o as never);
      if (String(file).endsWith('.tmp') && String(file).includes('coinage_log.md')) fs.appendFileSync(t.paths.coinageLogFile, '\n- log-entry-070: someone else\n');
    });
    const r = await addVocabularyTerm(t.paths, vocab(), { audit });
    vi.restoreAllMocks();
    expect(r).toMatchObject({ refused: 'conflict' });
    expect(fs.existsSync(`${t.dictionaryDir}/standardized/frontier_stewardship.json`)).toBe(false);
    expect(t.read(t.paths.coinageLogFile)).toContain('someone else');
    expect(audits).toHaveLength(0);
  });

  it('removes the term file again when the coinage log cannot be written', async () => {
    const real = fs.renameSync;
    vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (String(to).endsWith('coinage_log.md')) throw new Error('EPERM log');
      return real(from, to);
    });
    await expect(addVocabularyTerm(t.paths, vocab(), { audit })).rejects.toThrow('EPERM log');
    vi.restoreAllMocks();
    expect(fs.existsSync(`${t.dictionaryDir}/standardized/frontier_stewardship.json`)).toBe(false);
    expect(audits).toHaveLength(0);
  });
});

describe('addEntity external_refs (t/1868)', () => {
  const withRefs = (external_refs: unknown) => input({ fields: { entity_type: 'institution', external_refs } as AddInput['fields'] });
  const vectors = JSON.parse(
    fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'entities', '__fixtures__', 'external-refs-cases.json'), 'utf-8'),
  ) as { validate: { name: string; refs?: unknown; expectedCodes: string[] }[] };

  it('writes valid links into the new record, label and url trimmed', async () => {
    const r = ok(await addEntity(t.paths, withRefs([{ label: ' Wikipedia ', url: ' https://en.wikipedia.org/wiki/NIST ' }, { label: 'Home', url: 'https://www.nist.gov/' }]), { audit }));
    expect(r).toMatchObject({ kind: 'entity', created: true });
    const rec = entities().entities.at(-1)!;
    expect(rec.external_refs).toEqual([{ label: 'Wikipedia', url: 'https://en.wikipedia.org/wiki/NIST' }, { label: 'Home', url: 'https://www.nist.gov/' }]);
    expect(audits[0].contentHash).toBe(sha256Hex(JSON.stringify(rec)));
  });

  it('absent and empty both write []', async () => {
    ok(await addEntity(t.paths, input(), { audit }));
    ok(await addEntity(t.paths, withRefs([]), { audit }));
    const all = entities().entities;
    expect(all.at(-2)!.external_refs).toEqual([]);
    expect(all.at(-1)!.external_refs).toEqual([]);
  });

  it('refuses with a fields refusal and writes nothing for every shared invalid vector', async () => {
    const bad = vectors.validate.filter((c) => c.expectedCodes.length > 0);
    expect(bad.length).toBeGreaterThan(5);
    for (const c of bad) {
      const before = t.read(t.paths.entitiesFile);
      const r = await addEntity(t.paths, withRefs(c.refs), { audit });
      expect(r, c.name).toMatchObject({ refused: 'fields', field: 'external_refs' });
      expect((r as { message: string }).message.length).toBeGreaterThan(0);
      expect(t.read(t.paths.entitiesFile), c.name).toBe(before);
    }
    expect(audits).toHaveLength(0);
  });

  it('accepts every shared valid vector', async () => {
    const good = vectors.validate.filter((c) => c.expectedCodes.length === 0 && 'refs' in c && c.refs !== undefined);
    expect(good.length).toBeGreaterThan(1);
    for (const [i, c] of good.entries()) {
      const r = await addEntity(t.paths, input({ term: `Forum ${String.fromCharCode(65 + i)}Z`, aliases: [], origin: { debate_id: DEBATE, entry_id: `g-${i}` }, fields: { entity_type: 'institution', external_refs: c.refs } as AddInput['fields'] }), { audit });
      expect(isRefusal(r), c.name).toBe(false);
    }
  });

  it('does not apply to an organization (its record has its own url)', async () => {
    const r = await addOrganization(t.paths, input({ term: 'Global Standards Board', aliases: [], fields: { type: 'standards_body', external_refs: 'nonsense' } as AddInput['fields'] }), { audit });
    expect(isRefusal(r)).toBe(false);
    expect(orgs().organizations.at(-1)).not.toHaveProperty('external_refs');
  });
});

export { isRefusal };
