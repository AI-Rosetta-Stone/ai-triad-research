// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addEntity, addOrganization, addVocabularyTerm, type AuditEvent } from './addEntry.js';
import { parseCliArgs, pathsFromDataRoot, runReverseCli } from './reverseCli.js';
import { makeDataRoot, type TestRoot } from './__fixtures__/dataRoot.js';

const DEBATE = 'debate-cli-secret';
let t: TestRoot;
let audit: AuditEvent;
let debatesDir: string;
let glossaryFile: string;
beforeEach(async () => {
  t = makeDataRoot();
  await addEntity(pathsFromDataRoot(t.root), { term: 'Frontier Forum', aliases: [], definition: 'A forum of labs.', origin: { debate_id: DEBATE, entry_id: 'g-ff' }, actor: 'a', fields: { entity_type: 'institution' } }, { audit: (e) => { audit = e; } });
  debatesDir = path.join(t.root, 'debates');
  fs.mkdirSync(debatesDir);
  glossaryFile = path.join(debatesDir, 'debate-x-glossary.json');
  fs.writeFileSync(glossaryFile, JSON.stringify({ schema_version: 1, debate_id: 'x', entries: [{ id: 'g-ff', term: 'Frontier Forum', kind: 'entity', entity_ref: 'ent-004', link: { kind: 'entity', id: 'ent-004' } }] }, null, 2) + '\n');
});
afterEach(() => t.cleanup());

const run = async (extra: string[]) => {
  const lines: string[] = [];
  const code = await runReverseCli(['--data-root', t.root, '--debate-id', DEBATE, '--entry-id', 'g-ff', '--content-hash', audit.contentHash, ...extra], (s) => lines.push(s));
  return { code, json: JSON.parse(lines.join('')) as Record<string, unknown> };
};

describe('parseCliArgs', () => {
  it('names what is wrong', () => {
    expect(parseCliArgs([])).toBe('--data-root is required');
    expect(parseCliArgs(['--data-root', 'r'])).toMatch(/--content-hash is required/);
    expect(parseCliArgs(['--data-root', 'r', '--content-hash', 'h'])).toMatch(/--id, or --debate-id/);
    expect(parseCliArgs(['--data-root', 'r', '--content-hash', 'h', '--id', 'ent-1', '--debate-id', 'd', '--entry-id', 'e'])).toMatch(/not both/);
    expect(parseCliArgs(['--data-root', 'r', '--content-hash', 'h', '--id', 'ent-1', '--execute', '--unlink'])).toMatch(/--backup-dir/);
    expect(parseCliArgs(['--data-root', 'r', '--content-hash', 'h', '--id', 'ent-1', '--nope'])).toMatch(/unknown/);
  });
});

describe('runReverseCli', () => {
  it('is a dry run by default and refuses on the glossary link (exit 2), changing nothing', async () => {
    const before = fs.readFileSync(t.paths.entitiesFile, 'utf-8');
    const { code, json } = await run([]);
    expect(code).toBe(2);
    expect(json).toMatchObject({ dryRun: true, refused: 'referenced', id: 'ent-004', links: [{ entry_id: 'g-ff', where: 'local' }] });
    expect(fs.readFileSync(t.paths.entitiesFile, 'utf-8')).toBe(before);
  });

  it('with --unlink --execute backs up the glossary file, turns the entry into text, removes the entity and appends one audit line', async () => {
    const backups = path.join(t.root, 'backups');
    const glossaryBefore = fs.readFileSync(glossaryFile, 'utf-8');
    const { code, json } = await run(['--execute', '--unlink', '--backup-dir', backups]);
    expect(code).toBe(0);
    expect(json).toMatchObject({ dryRun: false, status: 'removed', id: 'ent-004' });
    const [bak] = fs.readdirSync(backups);
    expect(fs.readFileSync(path.join(backups, bak), 'utf-8')).toBe(glossaryBefore);
    const entry = (JSON.parse(fs.readFileSync(glossaryFile, 'utf-8')) as { entries: Record<string, unknown>[] }).entries[0];
    expect(entry).toMatchObject({ kind: 'text', definition: 'A forum of labs.' });
    expect(entry.link).toBeUndefined();
    expect(entry.entity_ref).toBeUndefined();
    expect((JSON.parse(fs.readFileSync(t.paths.entitiesFile, 'utf-8')) as { entities: unknown[] }).entities).toHaveLength(3);
    const lines = fs.readFileSync(path.join(t.root, 'data-writes.jsonl'), 'utf-8').trim().split('\n');
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0])).toMatchObject({ reason: 'glossary-registry-reverse', op: 'delete', id: 'ent-004' });
    expect(lines[0]).not.toContain(DEBATE);
  });

  it.each([
    ['edges.json', { edges: [{ source: 'acc-goals-001', target: 'ent-004', type: 'ABOUT' }] }],
    ['organization_edges.json', { edges: [{ source: 'org-001', target: 'ent-004', type: 'x' }] }],
    ['organization_stance_claims.json', { claims: [{ org: 'org-001', entity: 'ent-004' }] }],
  ])('refuses while %s still names the entity, unless --force (SO t/1646: the scan covers edges)', async (file, body) => {
    fs.writeFileSync(path.join(t.taxonomyDir, file), JSON.stringify(body));
    const { code, json } = await run(['--execute', '--unlink', '--backup-dir', path.join(t.root, 'backups')]);
    expect(code).toBe(2);
    expect(json).toMatchObject({ refused: 'referenced', derived: [file] });
    expect((JSON.parse(fs.readFileSync(t.paths.entitiesFile, 'utf-8')) as { entities: unknown[] }).entities).toHaveLength(4);
    const forced = await run(['--execute', '--unlink', '--force', '--backup-dir', path.join(t.root, 'backups')]);
    expect(forced.json).toMatchObject({ status: 'removed' });
  });

  it('reports not found (exit 0) and a bad hash as refused (exit 2)', async () => {
    const lines: string[] = [];
    expect(await runReverseCli(['--data-root', t.root, '--id', 'ent-001', '--content-hash', 'x'], (s) => lines.push(s))).toBe(0);
    const bad = await runReverseCli(['--data-root', t.root, '--debate-id', DEBATE, '--entry-id', 'g-ff', '--content-hash', 'wrong'], (s) => lines.push(s));
    expect(bad).toBe(2);
    expect(lines.join('')).toContain('"refused": "changed"');
  });

  it('exits 3 on bad arguments', async () => {
    expect(await runReverseCli([], () => undefined)).toBe(3);
  });
});

describe('glossary links are read through entryLink (t/1616 2a)', () => {
  it('finds an entry that has only the older entity_ref (no link)', async () => {
    fs.writeFileSync(glossaryFile, JSON.stringify({ schema_version: 1, debate_id: 'x', entries: [{ id: 'g-ff', term: 'Frontier Forum', kind: 'entity', entity_ref: 'ent-004' }] }, null, 2) + '\n');
    const { code, json } = await run([]);
    expect(code).toBe(2);
    expect(json).toMatchObject({ refused: 'referenced', id: 'ent-004', links: [{ entry_id: 'g-ff', where: 'local' }] });
  });

  it('finds an entry that links to an organization, and ignores an entry whose link is a different kind with the same id', async () => {
    let orgAudit: AuditEvent | undefined;
    await addOrganization(pathsFromDataRoot(t.root), { term: 'Global Board', aliases: [], definition: 'A board.', origin: { debate_id: DEBATE, entry_id: 'g-org' }, actor: 'a', fields: { type: 'advocacy' } }, { audit: (e) => { orgAudit = e; } });
    const id = orgAudit!.id;
    fs.writeFileSync(glossaryFile, JSON.stringify({ schema_version: 1, debate_id: 'x', entries: [
      { id: 'g-org', term: 'Global Board', kind: 'organization', link: { kind: 'organization', id } },
      { id: 'g-other', term: 'Other', kind: 'vocabulary', link: { kind: 'vocabulary', id } },
    ] }, null, 2) + '\n');
    const lines: string[] = [];
    const code = await runReverseCli(['--data-root', t.root, '--debate-id', DEBATE, '--entry-id', 'g-org', '--content-hash', orgAudit!.contentHash], (x) => lines.push(x));
    const json = JSON.parse(lines.join('')) as { refused: string; links: { entry_id: string }[] };
    expect(code).toBe(2);
    expect(json).toMatchObject({ refused: 'referenced', id });
    expect(json.links.map((l) => l.entry_id)).toEqual(['g-org']);
  });

  it('finds a vocabulary term by its prefixed or bare canonical form, and not another term or another kind (Quality)', async () => {
    let vAudit: AuditEvent | undefined;
    await addVocabularyTerm(pathsFromDataRoot(t.root), { term: 'frontier stewardship', aliases: [], definition: 'Care of the frontier.', origin: { debate_id: DEBATE, entry_id: 'g-vocab' }, actor: 'a', fields: { primary_camp_origin: 'safetyist' } }, { audit: (e) => { vAudit = e; } });
    expect(vAudit!.id).toBe('term:frontier_stewardship');
    fs.writeFileSync(glossaryFile, JSON.stringify({ schema_version: 1, debate_id: 'x', entries: [
      { id: 'g-prefixed', term: 'a', kind: 'vocabulary', link: { kind: 'vocabulary', id: 'term:frontier_stewardship' } },
      { id: 'g-bare', term: 'b', kind: 'vocabulary', link: { kind: 'vocabulary', id: 'frontier_stewardship' } },
      { id: 'g-different', term: 'c', kind: 'vocabulary', link: { kind: 'vocabulary', id: 'term:other_term' } },
      { id: 'g-org-same-id', term: 'd', kind: 'organization', link: { kind: 'organization', id: 'frontier_stewardship' } },
    ] }, null, 2) + '\n');
    const lines: string[] = [];
    const code = await runReverseCli(['--data-root', t.root, '--debate-id', DEBATE, '--entry-id', 'g-vocab', '--content-hash', vAudit!.contentHash], (x) => lines.push(x));
    const json = JSON.parse(lines.join('')) as { refused: string; links: { entry_id: string }[] };
    expect(code).toBe(2);
    expect(json.refused).toBe('referenced');
    expect(json.links.map((l) => l.entry_id).sort()).toEqual(['g-bare', 'g-prefixed']);
  });
});
