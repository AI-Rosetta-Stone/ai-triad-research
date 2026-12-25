// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1625 (t/1616 G): the reader card of a term linked to an organization / vocabulary / lineage item, the unresolved fallback, and the Terms rows.
import { renderWithTopic as render } from '../../../topic/testing';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { GlossaryProvider } from './GlossaryContext';
import { GlossaryTermView } from './GlossaryTermView';
import { buildTermRows, groupOf } from './termsSection';
import { sourceLabel } from './editorLogic';
import type { DebateGlossaryEntry } from './types';

const bridge = { loadDebateGlossary: vi.fn() };
vi.mock('./glossaryBridge', () => ({ glossaryBridge: () => bridge }));
const opened = vi.fn();
const getEntity = vi.fn();
vi.mock('@bridge', () => ({ api: { getEntity: (ref: string) => getEntity(ref) } }));
vi.mock('../../../utils/openLinkTarget', () => ({ openLinkTarget: (...a: unknown[]) => opened(...a) }));

const entry = (id: string, term: string, link: DebateGlossaryEntry['link'], over: Partial<DebateGlossaryEntry> = {}): DebateGlossaryEntry => ({
  id, term, aliases: [], kind: 'entity', link, origin: 'admin', source_turns: [1], updated_at: '2026-12-08T00:00:00Z', ...over,
});
const NIST = entry('g-nist', 'NIST', { kind: 'organization', id: 'org-014' }, { added_to_registry: 'organization' });

beforeEach(() => { bridge.loadDebateGlossary.mockReset(); opened.mockReset(); getEntity.mockReset(); });

function renderTerm(e: DebateGlossaryEntry, cards: Record<string, unknown>) {
  bridge.loadDebateGlossary.mockResolvedValue({ admin: { schema_version: 1, debate_id: 'd1', entries: [e] }, version: 'v1', cards });
  render(<GlossaryProvider debateId="d1" generated={[]} community={false}><p><GlossaryTermView entryId={e.id}>{e.term}</GlossaryTermView></p></GlossaryProvider>);
}

describe('reader card of a linked term', () => {
  it('shows the resolved card (name, kind chip, one description) and Open organization opens the target', async () => {
    renderTerm(NIST, { 'g-nist': { kind: 'organization', id: 'org-014', label: 'NIST', summary: 'US standards body.', found: true } });
    const btn = await screen.findByRole('button', { name: 'NIST' });
    await waitFor(() => expect(btn).toBeEnabled());
    await userEvent.click(btn);
    await waitFor(() => expect(screen.getAllByText('US standards body.').length).toBeGreaterThan(0));
    expect(screen.getAllByText('Organization').length).toBeGreaterThan(0);
    await userEvent.click(await screen.findByRole('button', { name: 'Open organization' }));
    expect(opened).toHaveBeenCalledWith({ kind: 'organization', id: 'org-014' }, expect.any(Object));
  });
  it.each([
    ['organization', 'g-nist', 'NIST', { kind: 'organization', id: 'org-014' }, 'Open organization'],
    ['vocabulary', 'g-v', 'standards', { kind: 'vocabulary', id: 'term:standards' }, 'Open vocabulary'],
    ['lineage', 'g-l', 'doom', { kind: 'lineage', id: 'Doomerism' }, 'Open lineage'],
  ] as const)('a %s link has no entity_ref: no entity fetch and no Open entity button on the pinned card (t/1616 2b)', async (kind, id, term, link, openName) => {
    const e = entry(id, term, link as DebateGlossaryEntry['link']);
    expect(e.entity_ref).toBeUndefined();
    renderTerm(e, { [id]: { ...link, label: term, summary: 'A card.', found: true } });
    await userEvent.click(await screen.findByRole('button', { name: term }));
    expect(await screen.findByRole('button', { name: openName })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Open entity' })).toBeNull();
    expect(getEntity).not.toHaveBeenCalled();
  });
  it('says the item no longer exists when the card is not found', async () => {
    renderTerm(entry('g-v', 'standards', { kind: 'vocabulary', id: 'term:standards' }), { 'g-v': { kind: 'vocabulary', id: 'term:standards', label: 'standards', found: false } });
    await userEvent.click(await screen.findByRole('button', { name: 'standards' }));
    expect(await screen.findAllByText('This vocabulary no longer exists.')).not.toHaveLength(0);
  });
  it('draws only the allowlisted fields: an extra field on the card is not shown', async () => {
    renderTerm(NIST, { 'g-nist': { kind: 'organization', id: 'org-014', label: 'NIST', summary: 'US standards body.', found: true, fields: { secret: 'LEAK' }, extra: 'LEAK2' } });
    await userEvent.click(await screen.findByRole('button', { name: 'NIST' }));
    await screen.findAllByText('US standards body.');
    expect(document.body.textContent).not.toContain('LEAK');
  });
});

describe('Terms rows and Source for linked entries', () => {
  it('groups an organization link under Organizations and vocabulary or lineage under Coined terms, named by the card', () => {
    const voc = entry('g-v', 'standards', { kind: 'vocabulary', id: 'term:standards' });
    const lin = entry('g-l', 'doom', { kind: 'lineage', id: 'Doomerism' });
    expect(groupOf(NIST, undefined)).toBe('organizations');
    expect(groupOf(voc, undefined)).toBe('coined');
    expect(groupOf(lin, undefined)).toBe('coined');
    const rows = buildTermRows([NIST], [], new Map(), { 'g-nist': { kind: 'organization', id: 'org-014', label: 'National Institute of Standards and Technology', found: true } });
    expect(rows[0]).toMatchObject({ name: 'National Institute of Standards and Technology', asTerm: 'NIST' });
  });
  it('says Admin, added to Organizations for an entry the save created', () => {
    expect(sourceLabel(NIST)).toBe('Admin, added to Organizations');
    expect(sourceLabel({ ...NIST, added_to_registry: undefined })).toBe('Admin');
  });
});
