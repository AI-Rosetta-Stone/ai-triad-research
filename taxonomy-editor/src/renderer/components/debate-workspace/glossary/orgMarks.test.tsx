// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1921 (t/1886): organizations named in running text are marked like entities. Rules: a 3+ character all-caps short name is exact-case, a shorter one
// needs allow_short_name, an ambiguous surface is not marked, glossary wins over an organization, the longer match wins, and the whole pass is gated on
// caps.nonEntityLinks.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import type { EntityRegistryRow } from '@lib/debate/entityMentions';
import type { Organization } from '@lib/organizations/types';

const bridge: Record<string, unknown> = {};
vi.mock('./glossaryBridge', () => ({ glossaryBridge: () => bridge }));
const record = vi.hoisted(() => vi.fn());
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record }) }));
const openLinkTarget = vi.hoisted(() => vi.fn(async () => true));
vi.mock('../../../utils/openLinkTarget', () => ({ openLinkTarget }));

import { makeMarkMatcher, ambiguousSurfaces } from './entityMarks';
import { forgetRegistry } from './entityRegistry';
import { GlossaryProvider } from './GlossaryContext';
import { CampText } from '../campText';
import type { DebateGlossaryEntry } from './types';

const org = (id: string, name: string, over: Partial<Organization & { allow_short_name: boolean }> = {}): Organization => ({ id, name, status: 'active', ...over });
const ORGS: Organization[] = [
  org('org-nist', 'National Institute of Standards and Technology', { short_name: 'NIST', type: 'standards_body', description: 'US standards agency.', url: 'https://www.nist.gov/' }),
  org('org-eu', 'European Union', { short_name: 'EU' }),
  org('org-yc', 'Y Combinator', { short_name: 'YC', allow_short_name: true }),
  org('org-a', 'Acme Safety Lab', { short_name: 'ACME' }),
  org('org-b', 'Acme Research', { short_name: 'ACME' }),
];
const ENTITIES: EntityRegistryRow[] = [
  { id: 'ent-nist-fw', name: 'NIST AI Risk Management Framework', entity_type: 'artifact', status: 'approved' },
  { id: 'ent-acme-lab', name: 'Acme Safety Lab', entity_type: 'organization', status: 'approved' },
];

const marks = (text: string, entries: DebateGlossaryEntry[] = [], registry: EntityRegistryRow[] = [], orgs: Organization[] = ORGS) =>
  makeMarkMatcher(entries, registry, orgs)(text).map(m => [text.slice(m.start, m.end), m.entryId]);

describe('organization marks (makeMarkMatcher)', () => {
  it('marks NIST, not Nist or nist; EU is not marked without allow_short_name, YC is with it', () => {
    expect(marks('NIST says so.')).toEqual([['NIST', 'org:org-nist']]);
    expect(marks('Nist and nist said so.')).toEqual([]);
    expect(marks('The EU acted.')).toEqual([]);
    expect(marks('Backed by YC.')).toEqual([['YC', 'org:org-yc']]);
    expect(marks('Backed by yc.')).toEqual([]);
  });
  it('marks the full name', () => {
    expect(marks('The National Institute of Standards and Technology published it.')).toEqual([['National Institute of Standards and Technology', 'org:org-nist']]);
  });
  it('an ambiguous surface (two organizations, or an organization and an entity) is not marked, and is reported', () => {
    expect(marks('ACME shipped it.')).toEqual([]);
    expect(marks('Acme Safety Lab shipped it.', [], ENTITIES)).toEqual([]);
    const notes = ambiguousSurfaces(ENTITIES, ORGS).map(a => a.note).join('\n');
    expect(notes).toContain('ACME');
    expect(notes).toContain('Acme Safety Lab');
  });
  it('the longer match wins where an entity and an organization overlap', () => {
    expect(marks('See the NIST AI Risk Management Framework.', [], ENTITIES)).toEqual([['NIST AI Risk Management Framework', 'ent:ent-nist-fw']]);
  });
  it('a glossary term wins over an organization that overlaps it', () => {
    const g: DebateGlossaryEntry = { id: 'g-1', term: 'NIST profile', aliases: [], kind: 'text', definition: 'x', origin: 'ai', source_turns: [], updated_at: '' };
    expect(marks('A NIST profile and NIST.', [g])).toEqual([['NIST profile', 'g-1'], ['NIST', 'org:org-nist']]);
  });
  it('an entity name flagged exact_case_aliases is matched exact-case (the registry row is passed through)', () => {
    const reg: EntityRegistryRow[] = [{ id: 'ent-itm', name: 'In the Moment', entity_type: 'artifact', status: 'approved', exact_case_aliases: ['In the Moment'] }];
    expect(marks('In the Moment it works.', [], reg, [])).toEqual([['In the Moment', 'ent:ent-itm']]);
    expect(marks('Do it in the moment.', [], reg, [])).toEqual([]);
  });
  it('without organizations the entity marks are unchanged', () => {
    expect(marks('NIST AI Risk Management Framework', [], ENTITIES, [])).toEqual([['NIST AI Risk Management Framework', 'ent:ent-nist-fw']]);
  });
});

function Wrap({ children }: { children: React.ReactNode }) {
  return <GlossaryProvider debateId="d1" generated={[]} community={false} entityMarks>{children}</GlossaryProvider>;
}

beforeEach(() => {
  vi.clearAllMocks(); forgetRegistry();
  for (const k of Object.keys(bridge)) delete bridge[k];
  bridge.listEntityRegistry = vi.fn(async () => [] as EntityRegistryRow[]);
  bridge.listOrganizations = vi.fn(async () => ORGS);
  bridge.getLinkCapabilities = vi.fn(async () => ({ nonEntityLinks: true, registryAdd: false }));
  bridge.loadDebateGlossary = vi.fn(async () => ({ version: 'v', admin: { entries: [] }, generated: [], cards: {} }));
  bridge.entityInfo = vi.fn(async () => null);
});

describe('organization marks in running text', () => {
  it('marks NIST and shows the organization card with Open organization', async () => {
    render(<Wrap><p><CampText glossary text="NIST published it." /></p></Wrap>);
    const btn = await screen.findByRole('button', { name: 'NIST' });
    fireEvent.click(btn);
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain('National Institute of Standards and Technology');
    expect(dialog.textContent).toContain('Organization');
    expect(dialog.textContent).toContain('standards body');
    expect(dialog.textContent).toContain('US standards agency.');
    expect(dialog.textContent).toContain('More info: Website');
    fireEvent.click(screen.getByRole('button', { name: 'Open organization' }));
    expect(openLinkTarget).toHaveBeenCalledWith({ kind: 'organization', id: 'org-nist' });
  });
  it('is off when links to organizations are off: nothing is marked and the list is not read', async () => {
    bridge.getLinkCapabilities = vi.fn(async () => ({ nonEntityLinks: false, registryAdd: false }));
    const { container } = render(<Wrap><p><CampText glossary text="NIST published it." /></p></Wrap>);
    await waitFor(() => expect(bridge.getLinkCapabilities).toHaveBeenCalled());
    await new Promise(r => setTimeout(r, 20));
    expect(bridge.listOrganizations).not.toHaveBeenCalled();
    expect(container.querySelector('button')).toBeNull();
  });
  it('a failed organization read leaves the text plain and logs a WARN', async () => {
    bridge.listOrganizations = vi.fn(async () => { throw new Error('offline'); });
    const { container } = render(<Wrap><p><CampText glossary text="NIST published it." /></p></Wrap>);
    await waitFor(() => expect(record).toHaveBeenCalledWith(expect.objectContaining({ level: 'warn', message: expect.stringContaining('organizations are not marked') })));
    expect(container.querySelector('button')).toBeNull();
  });
  it('logs each ambiguous surface once per debate at debug level', async () => {
    const { rerender } = render(<Wrap><p><CampText glossary text="ACME" /></p></Wrap>);
    await waitFor(() => expect(record).toHaveBeenCalledWith(expect.objectContaining({ level: 'debug', message: expect.stringContaining('ACME') })));
    rerender(<Wrap><p><CampText glossary text="ACME again" /></p></Wrap>);
    await new Promise(r => setTimeout(r, 20));
    expect(record.mock.calls.filter(c => (c[0] as { level: string }).level === 'debug')).toHaveLength(1);
  });
});
