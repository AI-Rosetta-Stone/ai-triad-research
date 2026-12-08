// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import fs from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addEntity, addOrganization, addVocabularyTerm, debateRefOf, type AddInput, type AuditEvent } from './addEntry.js';
import { reverseAdd, type InboundLink, type ReverseDeps } from './reverseAdd.js';
import { COINAGE_LOG, makeDataRoot, type TestRoot } from './__fixtures__/dataRoot.js';

const DEBATE = 'debate-7f3a9c2e-secret';
const base = (over: Partial<AddInput> = {}): AddInput => ({
  term: 'Frontier Forum', aliases: [], definition: 'A forum.', origin: { debate_id: DEBATE, entry_id: 'g-ff' }, actor: 'admin-1', fields: { entity_type: 'institution' }, ...over,
});

let t: TestRoot;
let audits: AuditEvent[];
const audit = (e: AuditEvent) => { audits.push(e); };
const noLinks: ReverseDeps = { findInboundLinks: () => [], unlinkEntry: () => undefined };
beforeEach(() => { t = makeDataRoot(); audits = []; });
afterEach(() => { t.cleanup(); vi.restoreAllMocks(); });
const entities = () => JSON.parse(t.read(t.paths.entitiesFile)) as { entity_count: number; entities: { id: string }[] };

async function addedEntity() {
  await addEntity(t.paths, base(), { audit });
  return audits[0];
}

describe('reverseAdd', () => {
  it('is a dry run by default: reports the plan and changes nothing', async () => {
    const ev = await addedEntity();
    const bytes = t.read(t.paths.entitiesFile);
    const r = await reverseAdd(t.paths, { debateId: DEBATE, entryId: 'g-ff' }, { contentHash: ev.contentHash, deps: noLinks, actor: 'admin-1', audit });
    expect(r).toMatchObject({ status: 'dry_run', kind: 'entity', id: 'ent-004' });
    expect(t.read(t.paths.entitiesFile)).toBe(bytes);
    expect(audits).toHaveLength(1);
  });

  it('removes an entity it created, restores the records and count, and audits a delete with the debate ref only', async () => {
    const original = entities();
    const ev = await addedEntity();
    const r = await reverseAdd(t.paths, { debateId: DEBATE, entryId: 'g-ff' }, { contentHash: ev.contentHash, deps: noLinks, actor: 'admin-1', audit, execute: true });
    expect(r).toMatchObject({ status: 'removed', id: 'ent-004' });
    expect(entities().entities).toEqual(original.entities);
    expect(entities().entity_count).toBe(original.entity_count);
    expect(audits[1]).toMatchObject({ op: 'delete', kind: 'entity', id: 'ent-004', debate_ref: debateRefOf(DEBATE), actor: 'admin-1' });
    expect(JSON.stringify(audits)).not.toContain(DEBATE);
  });

  it('finds the entry by its registry id as well', async () => {
    const ev = await addedEntity();
    const r = await reverseAdd(t.paths, { id: 'ent-004' }, { contentHash: ev.contentHash, deps: noLinks, actor: 'a', execute: true });
    expect(r).toMatchObject({ status: 'removed', id: 'ent-004' });
  });

  it('requires the content hash, and refuses when the record changed since it was written', async () => {
    const ev = await addedEntity();
    expect(await reverseAdd(t.paths, { id: 'ent-004' }, { contentHash: '', deps: noLinks, actor: 'a', execute: true })).toEqual({ refused: 'hash_required' });
    const doc = JSON.parse(t.read(t.paths.entitiesFile));
    doc.entities[3].description = 'edited by a curator';
    fs.writeFileSync(t.paths.entitiesFile, JSON.stringify(doc, null, 2) + '\n');
    const r = await reverseAdd(t.paths, { id: 'ent-004' }, { contentHash: ev.contentHash, deps: noLinks, actor: 'a', execute: true, force: true, unlink: true });
    expect(r).toMatchObject({ refused: 'changed', id: 'ent-004' }); // force does not override a hash mismatch
    expect(entities().entities).toHaveLength(4);
  });

  it('never touches a record this feature did not create', async () => {
    const r = await reverseAdd(t.paths, { id: 'ent-001' }, { contentHash: 'x', deps: noLinks, actor: 'a', execute: true });
    expect(r).toEqual({ status: 'not_found' });
    expect(await reverseAdd(t.paths, { id: 'org-014' }, { contentHash: 'x', deps: noLinks, actor: 'a', execute: true })).toEqual({ status: 'not_found' });
    expect(await reverseAdd(t.paths, { id: 'term:old_term' }, { contentHash: 'x', deps: noLinks, actor: 'a', execute: true })).toEqual({ status: 'not_found' });
  });

  it('refuses while a glossary entry links to it, unless unlink, which unlinks each first', async () => {
    const ev = await addedEntity();
    const links: InboundLink[] = [{ debate_id: 'd1', entry_id: 'g-ff', where: 'local' }, { entry_id: 'g-x', where: 'community' }];
    const unlinked: InboundLink[] = [];
    const defs: string[] = [];
    const deps: ReverseDeps = { findInboundLinks: () => links, unlinkEntry: (l, r) => { unlinked.push(l); defs.push(r.definition); } };
    const refused = await reverseAdd(t.paths, { id: 'ent-004' }, { contentHash: ev.contentHash, deps, actor: 'a', execute: true });
    expect(refused).toMatchObject({ refused: 'referenced', links });
    expect(unlinked).toEqual([]);
    expect(entities().entities).toHaveLength(4);
    const done = await reverseAdd(t.paths, { id: 'ent-004' }, { contentHash: ev.contentHash, deps, actor: 'a', execute: true, unlink: true });
    expect(done).toMatchObject({ status: 'removed' });
    expect(unlinked).toEqual(links);
    expect(defs).toEqual(['A forum.', 'A forum.']); // the removed record's own definition
  });

  it('refuses while derived data names the id, unless force', async () => {
    const ev = await addedEntity();
    const embeddings = `${t.root}/entity_embeddings.json`;
    fs.writeFileSync(embeddings, JSON.stringify({ nodes: { 'ent-004': [0.1] } }));
    const opts = { contentHash: ev.contentHash, deps: noLinks, actor: 'a', execute: true, derivedFiles: [embeddings] };
    expect(await reverseAdd(t.paths, { id: 'ent-004' }, opts)).toMatchObject({ refused: 'referenced', derived: ['entity_embeddings.json'] });
    expect(await reverseAdd(t.paths, { id: 'ent-004' }, { ...opts, force: true })).toMatchObject({ status: 'removed' });
  });

  it('removes an organization and decrements the count', async () => {
    await addOrganization(t.paths, base({ term: 'Global Board', fields: { type: 'advocacy' }, origin: { debate_id: DEBATE, entry_id: 'g-gb' } }), { audit });
    const ev = audits[0];
    const r = await reverseAdd(t.paths, { id: 'org-015' }, { contentHash: ev.contentHash, deps: noLinks, actor: 'a', execute: true });
    expect(r).toMatchObject({ status: 'removed', kind: 'organization' });
    expect((JSON.parse(t.read(t.paths.organizationsFile)) as { org_count: number }).org_count).toBe(2);
  });

  describe('vocabulary', () => {
    const vocab = (): AddInput => base({ term: 'frontier stewardship', fields: { primary_camp_origin: 'safetyist' }, origin: { debate_id: DEBATE, entry_id: 'g-fs' } });
    const termFile = () => `${t.dictionaryDir}/standardized/frontier_stewardship.json`;

    it('removes the term file and appends a reversal note, never editing the log', async () => {
      await addVocabularyTerm(t.paths, vocab(), { audit });
      const logAfterAdd = t.read(t.paths.coinageLogFile);
      const r = await reverseAdd(t.paths, { debateId: DEBATE, entryId: 'g-fs' }, { contentHash: audits[0].contentHash, deps: noLinks, actor: 'a', execute: true, audit });
      expect(r).toMatchObject({ status: 'removed', kind: 'vocabulary', id: 'term:frontier_stewardship' });
      expect(fs.existsSync(termFile())).toBe(false);
      const log = t.read(t.paths.coinageLogFile);
      expect(log.startsWith(logAfterAdd.replace(/\s+$/, ''))).toBe(true);
      expect(log.startsWith(COINAGE_LOG.replace(/\s+$/, ''))).toBe(true);
      expect(log).toMatch(/Reversed provisional terms \(t\/1616\)\n\n- log-entry-071: \*\*frontier_stewardship\*\* reversed/);
      expect(audits[1]).toMatchObject({ op: 'delete', kind: 'vocabulary', debate_ref: debateRefOf(DEBATE) });
      expect(log).not.toContain(DEBATE);
    });

    it('refuses while used_by_nodes is non-empty (derived), and on a changed file', async () => {
      await addVocabularyTerm(t.paths, vocab(), { audit });
      const rec = JSON.parse(t.read(termFile()));
      rec.used_by_nodes = ['acc-goals-001'];
      fs.writeFileSync(termFile(), JSON.stringify(rec, null, 2) + '\n');
      expect(await reverseAdd(t.paths, { id: 'term:frontier_stewardship' }, { contentHash: audits[0].contentHash, deps: noLinks, actor: 'a', execute: true })).toMatchObject({ refused: 'changed' });
    });

    it('lets the same entry be added again after a reversal', async () => {
      await addVocabularyTerm(t.paths, vocab(), { audit });
      await reverseAdd(t.paths, { id: 'term:frontier_stewardship' }, { contentHash: audits[0].contentHash, deps: noLinks, actor: 'a', execute: true });
      const again = await addVocabularyTerm(t.paths, vocab(), { audit });
      expect(again).toMatchObject({ created: true, id: 'term:frontier_stewardship' });
    });
  });
});
