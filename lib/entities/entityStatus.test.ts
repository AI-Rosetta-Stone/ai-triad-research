// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { entityStatusIssues, ENTITY_STATUSES, isIsoDay, REJECTED_REASON_MAX } from './entityStatus.js';
import { buildAliasMatchers } from './aliasScan.js';
import { rankSimilarEntities } from './rankSimilarEntities.js';
import { entityToItem } from '../linkTargets/items.js';
import { checkGlossaryLinksExist, resolveLinkCard } from '../debate/glossaryLinks.js';
import type { Entity } from './types.js';

const FIELD_OF: Record<string, string[]> = {
  status_unknown: ['status'], rejected_reason_missing: ['rejected_reason'], rejected_reason_too_long: ['rejected_reason'],
  rejected_at_invalid: ['rejected_at'], rejected_has_merged_into: ['merged_into'], rejected_fields_on_other_status: ['rejected_reason', 'rejected_at'],
};
interface Case { name: string; entity: unknown; expectedCodes: string[] }
const vectors = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '__fixtures__', 'entity-status-cases.json'), 'utf-8')) as { cases: Case[] };

// The same file is read by the PowerShell writer's Pester tests, so the two rule sets cannot drift.
describe('entityStatusIssues: shared vectors (t/1776)', () => {
  it.each(vectors.cases.map((c) => [c.name, c] as const))('%s', (_name, c) => {
    const issues = entityStatusIssues(c.entity);
    expect(issues.map((i) => i.code)).toEqual(c.expectedCodes);
    for (const i of issues) expect(FIELD_OF[i.code], `${c.name}: ${i.code}`).toContain(i.field); // the field an issue names is part of the contract (the editor puts the message next to it)
    for (const i of issues) expect(i.message.length).toBeGreaterThan(0);
  });

  it('the vectors cover every issue code, and the limit constants match them', () => {
    const codes = new Set(vectors.cases.flatMap((c) => c.expectedCodes));
    for (const code of ['status_unknown', 'rejected_reason_missing', 'rejected_reason_too_long', 'rejected_at_invalid', 'rejected_has_merged_into', 'rejected_fields_on_other_status']) expect(codes.has(code), code).toBe(true);
    expect(REJECTED_REASON_MAX).toBe(500);
    expect([...ENTITY_STATUSES]).toEqual(['proposed', 'approved', 'deprecated', 'rejected']);
  });
});

describe('isIsoDay', () => {
  it('accepts real calendar days only', () => {
    for (const d of ['2026-12-10', '2028-02-29', '0001-01-01']) expect(isIsoDay(d), d).toBe(true);
    for (const d of ['2026-02-30', '2027-02-29', '2026-13-01', '2026-00-10', '2026-12-32', '26-12-10', '2026-12-10 ', ' 2026-12-10', '2026-12-10T00:00:00Z', 20261210, null, undefined, '']) expect(isIsoDay(d), String(d)).toBe(false);
  });
});

// What reads `status` in lib (t/1776): a rejected record must stay out of matching, linking and similarity, and
// the type must accept it. Each reader here is approved-only (or approved-or-absent) already; these pin it.
describe('a rejected entity is not live in the lib readers (t/1776)', () => {
  const rejected = { id: 'ent-900', name: 'Generic Term', aliases: ['GT'], entity_type: 'artifact', status: 'rejected', rejected_reason: 'not a named entity', rejected_at: '2026-12-10' };

  it('the Entity type accepts a rejected record with its two fields', () => {
    const e: Pick<Entity, 'status' | 'rejected_reason' | 'rejected_at'> = { status: 'rejected', rejected_reason: 'r', rejected_at: '2026-12-10' };
    expect(e.status).toBe('rejected');
  });

  it('the alias scanner builds no matcher for it (default scope is approved)', () => {
    expect(buildAliasMatchers([rejected])).toHaveLength(0);
    expect(buildAliasMatchers([{ ...rejected, status: 'approved' }])).toHaveLength(2);
  });

  it('a glossary link item is not made for it', () => {
    expect(entityToItem(rejected as never)).toBeUndefined();
    expect(entityToItem({ ...rejected, status: 'approved' } as never)).toBeDefined();
  });

  it('a link card and the write-time existence check do not resolve it, while the approved twin does (Quality p/40#170)', () => {
    const link = { kind: 'entity', id: 'ent-900' } as const;
    const registries = (rec: object) => ({ entity: () => rec });
    expect(resolveLinkCard(link, registries({ ...rejected, status: 'approved' }) as never).found).toBe(true); // the control: this setup can resolve
    expect(resolveLinkCard(link, registries(rejected) as never).found).toBe(false);
    const glossary = { schema_version: 1, debate_id: 'd', entries: [{ id: 'g1', term: 'Generic Term', definition: 'x', kind: 'entity', link }] };
    expect(checkGlossaryLinksExist(glossary as never, registries({ ...rejected, status: 'approved' }) as never)).toHaveLength(0);
    expect(checkGlossaryLinksExist(glossary as never, registries(rejected) as never)).toHaveLength(1);
  });

  it('similar-entity ranking skips it, even when the name matches exactly', () => {
    const view = (status: string) => ({ id: 'ent-900', name: 'Generic Term', aliases: ['GT'], status });
    const rank = (status: string) => rankSimilarEntities('Generic Term', undefined, [view(status)], () => undefined, () => undefined, () => '').candidates;
    expect(rank('approved')).toHaveLength(1);
    for (const status of ['rejected', 'proposed', 'deprecated']) expect(rank(status), status).toHaveLength(0);
  });
});
