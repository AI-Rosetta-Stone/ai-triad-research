// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1625 (t/1616 G): the link picker across kinds, the kind select and Also add, and the save outcomes (created, refused, rejected).
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { orderGroups, shownGroups, safePreselect, rowAccessibleName } from './linkPickerLogic';
import { buildAdminEntry, buildRegistryAdd, EMPTY_ADD_FIELDS, formFromEntry, isDirty, validateForm } from './editorLogic';
import { DefineTermDialog } from './DefineTermDialog';
import { GlossaryProvider, useGlossary } from './GlossaryContext';
import type { LinkTargetGroup, LinkTargetRow } from '../../../bridge/debateGlossaryTypes';

const bridge = {
  loadDebateGlossary: vi.fn(), saveDebateGlossary: vi.fn(), draftGlossaryDefinition: vi.fn(),
  searchLinkTargets: vi.fn(), getLinkCapabilities: vi.fn(), entityName: vi.fn(),
};
vi.mock('./glossaryBridge', () => ({ glossaryBridge: () => bridge }));

const row = (kind: LinkTargetRow['kind'], id: string, label: string, matchReason: LinkTargetRow['matchReason'] = 'exact', more: Partial<LinkTargetRow> = {}): LinkTargetRow => ({ kind, id, label, matchReason, ...more });
const many = (kind: LinkTargetRow['kind'], n: number): LinkTargetRow[] => Array.from({ length: n }, (_, i) => row(kind, `${kind}-${i}`, `${kind} ${i}`, 'similar'));

describe('linkPickerLogic', () => {
  it('orders groups by their best hit, ties Organizations, Entities, Vocabulary, Lineage, and drops empty ones', () => {
    const groups: LinkTargetGroup[] = [
      { kind: 'lineage', rows: [row('lineage', 'l', 'L', 'similar')] }, { kind: 'vocabulary', rows: [row('vocabulary', 'v', 'V', 'exact')] },
      { kind: 'entity', rows: [row('entity', 'e', 'E', 'exact')] }, { kind: 'organization', rows: [row('organization', 'o', 'O', 'alias')] },
      { kind: 'organization', error: 'x' }, { kind: 'entity', rows: [] },
    ];
    expect(orderGroups(groups).map(g => g.kind)).toEqual(['entity', 'vocabulary', 'organization', 'lineage']);
  });
  it('shows 5 rows per group and 12 in all, and Show more lifts the cap for that group', () => {
    const g = orderGroups([{ kind: 'organization', rows: many('organization', 8) }, { kind: 'entity', rows: many('entity', 8) }, { kind: 'vocabulary', rows: many('vocabulary', 8) }]);
    const shown = shownGroups(g, new Set());
    expect(shown.map(s => s.rows.length)).toEqual([5, 5, 2]);
    expect(shown.map(s => s.hidden)).toEqual([3, 3, 6]);
    expect(shownGroups(g, new Set(['entity'])).find(s => s.kind === 'entity')?.rows.length).toBe(8);
  });
  it('does not hide a group because earlier small groups used up the 12: only the rows shown count', () => {
    const g = orderGroups([{ kind: 'organization', rows: many('organization', 2) }, { kind: 'vocabulary', rows: many('vocabulary', 1) }, { kind: 'entity', rows: many('entity', 1) }, { kind: 'lineage', rows: many('lineage', 1) }]);
    const shown = shownGroups(g, new Set());
    expect(shown.map(s => s.rows.length)).toEqual([2, 1, 1, 1]);
    expect(shown.every(s => s.hidden === 0)).toBe(true);
  });
  it('an expanded group does not use up the 12-row budget of the groups after it', () => {
    const g = orderGroups([{ kind: 'organization', rows: many('organization', 8) }, { kind: 'entity', rows: many('entity', 8) }, { kind: 'vocabulary', rows: many('vocabulary', 8) }]);
    expect(shownGroups(g, new Set(['organization'])).map(s => s.rows.length)).toEqual([8, 5, 5]);
  });
  it('preselects only an exact or alias hit', () => {
    const groups: LinkTargetGroup[] = [{ kind: 'entity', rows: [row('entity', 'e1', 'A', 'similar'), row('entity', 'e2', 'B', 'alias')] }];
    expect(safePreselect({ kind: 'entity', id: 'e1' }, groups)).toBeNull();
    expect(safePreselect({ kind: 'entity', id: 'e2' }, groups)).toEqual({ kind: 'entity', id: 'e2' });
    expect(safePreselect(null, groups)).toBeNull();
  });
  it('names a row with its kind and reason', () => {
    expect(rowAccessibleName(row('organization', 'org-014', 'NIST'))).toBe('NIST, Organization, exact match');
  });
});

describe('editorLogic for links', () => {
  const f = formFromEntry(undefined, 'NIST');
  it('writes link plus entity_ref for an entity, link only for the others', () => {
    const o = { id: 'g-n', turns: [], now: 'n' };
    expect(buildAdminEntry({ ...f, link: { kind: 'entity', id: 'ent-1' } }, o)).toMatchObject({ kind: 'entity', link: { kind: 'entity', id: 'ent-1' }, entity_ref: 'ent-1' });
    const org = buildAdminEntry({ ...f, link: { kind: 'organization', id: 'org-014' } }, o);
    expect(org).toMatchObject({ kind: 'entity', link: { kind: 'organization', id: 'org-014' } });
    expect(org.entity_ref).toBeUndefined();
  });
  it('builds one registryAdd only for a ticked kind on Write a definition', () => {
    const t = { ...f, choice: 'text' as const, termKind: 'organization' as const, alsoAdd: true, addFields: { ...EMPTY_ADD_FIELDS, orgType: 'standards_body' as const, founded: '1901', url: ' ' } };
    expect(buildRegistryAdd(t, 'g-n')).toEqual({ entryId: 'g-n', kind: 'organization', fields: { type: 'standards_body', founded: 1901 } });
    expect(buildRegistryAdd({ ...t, alsoAdd: false }, 'g-n')).toBeNull();
    expect(buildRegistryAdd({ ...t, termKind: 'lineage' }, 'g-n')).toBeNull();
    expect(buildRegistryAdd({ ...t, termKind: 'vocabulary' }, 'g-n')).toEqual({ entryId: 'g-n', kind: 'vocabulary' });
    expect(buildRegistryAdd({ ...t, addFields: EMPTY_ADD_FIELDS }, 'g-n')).toBeNull();
  });
});

function open(term = 'NIST') {
  const onClose = vi.fn(), onDone = vi.fn();
  render(
    <GlossaryProvider debateId="d1" generated={[]} community={false}>
      <DefineTermDialog initialTerm={term} turnTexts={[]} onClose={onClose} onDone={onDone} />
    </GlossaryProvider>,
  );
  return { onClose, onDone };
}
const nist = row('organization', 'org-014', 'NIST', 'exact', { description: 'US standards body.' });
beforeEach(() => {
  Object.values(bridge).forEach(f => f.mockReset());
  bridge.loadDebateGlossary.mockResolvedValue({ admin: null, version: 'v1' });
  bridge.getLinkCapabilities.mockResolvedValue({ nonEntityLinks: true, registryAdd: true });
  bridge.searchLinkTargets.mockResolvedValue({ groups: [], preselect: null });
});

describe('the picker in the dialog', () => {
  it('finds an organization, preselects it, and saves link {organization, org-014}', async () => {
    bridge.searchLinkTargets.mockResolvedValue({ groups: [{ kind: 'organization', rows: [nist] }, { kind: 'entity', rows: [row('entity', 'ent-2', 'Nist Corp', 'similar')] }], preselect: { kind: 'organization', id: 'org-014' } });
    bridge.saveDebateGlossary.mockResolvedValue({ newVersion: 'v2' });
    const { onClose } = open();
    const radio = await screen.findByRole('radio', { name: 'NIST, Organization, exact match' });
    await waitFor(() => expect(radio).toBeChecked());
    expect(screen.getAllByRole('radio', { name: /Nist Corp/ })).toHaveLength(1); // one radio group across both kinds
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(bridge.saveDebateGlossary.mock.calls[0][1].entries[0]).toMatchObject({ kind: 'entity', link: { kind: 'organization', id: 'org-014' } });
    expect(bridge.saveDebateGlossary.mock.calls[0][3]).toBeUndefined();
  });
  it('labels the preview Preview for a link, and says what readers will see for a definition', async () => {
    bridge.searchLinkTargets.mockResolvedValue({ groups: [{ kind: 'organization', rows: [nist] }], preselect: { kind: 'organization', id: 'org-014' } });
    open();
    await waitFor(() => expect(screen.getByRole('radio', { name: 'NIST, Organization, exact match' })).toBeChecked());
    expect(screen.getByText('Preview', { exact: true })).toBeInTheDocument();
    expect(screen.queryByText('Preview: this is what readers will see')).toBeNull();
    await userEvent.click(screen.getByRole('radio', { name: 'Write a definition' }));
    expect(screen.getByText('Preview: this is what readers will see', { exact: true })).toBeInTheDocument();
    expect(screen.queryByText('Preview', { exact: true })).toBeNull();
  });
  it('does not preselect a merely similar hit: Save stays disabled until one is chosen', async () => {
    bridge.searchLinkTargets.mockResolvedValue({ groups: [{ kind: 'entity', rows: [row('entity', 'ent-2', 'Nist Corp', 'similar')] }], preselect: { kind: 'entity', id: 'ent-2' } });
    open();
    const radio = await screen.findByRole('radio', { name: /Nist Corp/ });
    expect(radio).not.toBeChecked();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    await userEvent.click(radio);
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
  });
  it('shows the other registries when one fails, with Try again, and records nothing as a pick', async () => {
    bridge.searchLinkTargets.mockResolvedValue({ groups: [{ kind: 'organization', error: 'down' }, { kind: 'entity', rows: [nist && row('entity', 'ent-2', 'Nist Corp', 'alias')] }], preselect: null });
    open();
    expect(await screen.findByText(/Couldn.t search organizations\./)).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /Nist Corp/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });
  it('says there is no match and offers to write a definition', async () => {
    open();
    expect(await screen.findByText('No match.')).toBeInTheDocument();
    expect(screen.getByText(/Try the full name or a short form/)).toBeInTheDocument();
  });
});

async function toAddForm(caps = { nonEntityLinks: true, registryAdd: true } as { nonEntityLinks: boolean; registryAdd: boolean; registryAddReason?: string }) {
  bridge.getLinkCapabilities.mockResolvedValue(caps);
  const r = open();
  await screen.findByText('No match.');
  await userEvent.click(screen.getByRole('button', { name: 'Write a definition instead' }));
  await userEvent.type(screen.getByLabelText('Definition'), 'A US standards body.');
  await userEvent.selectOptions(screen.getByLabelText('What kind of thing is it?'), 'organization');
  return r;
}

describe('kind select and Also add', () => {
  it('on the desktop: tick adds the live sentence and the Type; Save sends one registryAdd and toasts', async () => {
    bridge.saveDebateGlossary.mockResolvedValue({ newVersion: 'v2', created: [{ entryId: 'g-nist', link: { kind: 'organization', id: 'org-099' }, status: 'approved' }] });
    const { onDone } = await toAddForm();
    await userEvent.click(await screen.findByRole('checkbox', { name: 'Also add it to Organizations' }));
    expect(screen.getByText('This adds “NIST” to Organizations and is available at once.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled(); // an organization needs its Type
    await userEvent.selectOptions(screen.getByLabelText('Type'), 'standards_body');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    const opts = bridge.saveDebateGlossary.mock.calls[0][3];
    expect(opts.registryAdd).toEqual([{ entryId: 'g-nist', kind: 'organization', fields: { type: 'standards_body' } }]);
    expect(bridge.saveDebateGlossary.mock.calls[0][1].entries[0]).toMatchObject({ kind: 'text', term_kind: 'organization' });
    expect(onDone.mock.calls[0][0]).toBe('Defined “NIST”. Added to Organizations.');
  });
  it('on the web the checkbox is disabled with the reason', async () => {
    await toAddForm({ nonEntityLinks: true, registryAdd: false, registryAddReason: 'Adding to a registry needs the desktop app.' });
    expect(await screen.findByRole('checkbox', { name: 'Also add it to Organizations' })).toBeDisabled();
    expect(screen.getByText('Adding to a registry needs the desktop app.')).toBeInTheDocument();
  });
  it('lineage has no registry: a muted line, no checkbox', async () => {
    await toAddForm();
    await userEvent.selectOptions(screen.getByLabelText('What kind of thing is it?'), 'lineage');
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.getByText(/can.t be added from here/)).toBeInTheDocument();
  });
  it('an exact duplicate in that registry replaces the checkbox with a banner; Link to it instead switches the radio', async () => {
    bridge.searchLinkTargets.mockImplementation(async (r: { term: string }) => ({ groups: r.term === 'NIST' ? [{ kind: 'organization', rows: [nist] }] : [], preselect: null }));
    open();
    await userEvent.click(await screen.findByRole('radio', { name: 'Write a definition' }));
    await userEvent.type(screen.getByLabelText('Definition'), 'x');
    await userEvent.selectOptions(screen.getByLabelText('What kind of thing is it?'), 'organization');
    expect(await screen.findByText(/“NIST” is already in Organizations\./)).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: /Also add/ })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Link to it instead' }));
    expect(screen.getByRole('radio', { name: 'Link to an existing item' })).toBeChecked();
    expect(await screen.findByRole('radio', { name: 'NIST, Organization, exact match' })).toBeChecked();
  });
});

describe('save outcomes', () => {
  it('a refusal RESOLVES: the dialog stays open, shows it inline, marks the rejected alias, keeps the text', async () => {
    bridge.saveDebateGlossary.mockResolvedValue({ newVersion: 'v1', refused: [{ entryId: 'g-nist', kind: 'organization', reason: 'name', message: '“the” is a common word that can’t be used as a name.', rejectedAliases: ['NIST Inc'], existing: { kind: 'organization', id: 'org-014', label: 'NIST' } }] });
    const { onClose } = await toAddForm();
    await userEvent.type(screen.getByLabelText('Also known as'), 'NIST Inc{Enter}');
    await userEvent.click(await screen.findByRole('checkbox', { name: 'Also add it to Organizations' }));
    await userEvent.selectOptions(screen.getByLabelText('Type'), 'standards_body');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    const alert = await screen.findByText(/common word that can/);
    expect(within(alert.closest('[role=alert]') as HTMLElement).getByRole('button', { name: 'Link to it instead' })).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Definition')).toHaveValue('A US standards body.');
    expect(screen.getByText('NIST Inc').closest('.glossary-chip')).toHaveAttribute('aria-invalid', 'true');
  });
  it('a rejected registry add keeps the text and says nothing was saved', async () => {
    bridge.saveDebateGlossary.mockRejectedValue(new Error('disk full'));
    const { onClose } = await toAddForm();
    await userEvent.click(await screen.findByRole('checkbox', { name: 'Also add it to Organizations' }));
    await userEvent.selectOptions(screen.getByLabelText('Type'), 'standards_body');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/Couldn.t add “NIST” to Organizations: disk full\. Nothing was saved\. Untick the box/)).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Definition')).toHaveValue('A US standards body.');
  });
});

describe('live name check on Also add (aliasBlockReason)', () => {
  it('blocks Save and says why next to the alias chip, in the write-time wording, only while Also add is ticked', async () => {
    await toAddForm();
    await userEvent.type(screen.getByLabelText('Also known as'), 'the{Enter}');
    await userEvent.click(await screen.findByRole('checkbox', { name: 'Also add it to Organizations' }));
    await userEvent.selectOptions(screen.getByLabelText('Type'), 'standards_body');
    expect(await screen.findByText('“the” is a common word that can\'t be used as a name')).toBeInTheDocument();
    expect(screen.getByText('the').closest('.glossary-chip')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Also add it to Organizations' }));
    expect(screen.queryByText(/common word/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
  });
});

describe('editor gaps pinned (Quality, #6368 review)', () => {
  const base = { ...formFromEntry(undefined, 'NIST'), choice: 'text' as const, definition: 'A body.' };
  it("'Also add' needs the type of an entity or an organization, not of a vocabulary term", () => {
    expect(validateForm({ ...base, termKind: 'entity', alsoAdd: true })).toMatchObject({ field: 'type' });
    expect(validateForm({ ...base, termKind: 'organization', alsoAdd: true })).toMatchObject({ field: 'type' });
    expect(validateForm({ ...base, termKind: 'vocabulary', alsoAdd: true })).toBeNull();
    expect(validateForm({ ...base, termKind: 'entity', alsoAdd: true, addFields: { ...EMPTY_ADD_FIELDS, entityType: 'person' } })).toBeNull();
  });
  it('the dirty check sees a changed kind, link and Also add', () => {
    expect(isDirty(base, base)).toBe(false);
    expect(isDirty({ ...base, termKind: 'entity' }, base)).toBe(true);
    expect(isDirty({ ...base, alsoAdd: true }, base)).toBe(true);
    expect(isDirty({ ...base, link: { kind: 'organization', id: 'org-1' } }, base)).toBe(true);
    expect(isDirty({ ...base, link: { kind: 'organization', id: 'org-2' } }, { ...base, link: { kind: 'organization', id: 'org-1' } })).toBe(true);
  });
  it('after a save that created an item the glossary reloads; after a plain save the admin layer is the saved entries and no reload happens', async () => {
    let api: ReturnType<typeof useGlossary> = null;
    const Probe = () => { api = useGlossary(); return <p data-testid="n">{api?.admin.length ?? -1}</p>; };
    render(<GlossaryProvider debateId="d1" generated={[]} community={false}><Probe /></GlossaryProvider>);
    await waitFor(() => expect(bridge.loadDebateGlossary).toHaveBeenCalledTimes(1));
    const entry = { id: 'g-a', term: 'A', aliases: [], kind: 'text' as const, definition: 'd', origin: 'admin' as const, source_turns: [], updated_at: 'n' };
    bridge.saveDebateGlossary.mockResolvedValueOnce({ newVersion: 'v2' });
    await (await import('@testing-library/react')).act(async () => { await api!.saveAdmin([entry]); });
    expect(screen.getByTestId('n').textContent).toBe('1');
    expect(bridge.loadDebateGlossary).toHaveBeenCalledTimes(1);
    bridge.saveDebateGlossary.mockResolvedValueOnce({ newVersion: 'v3', created: [{ entryId: 'g-a', link: { kind: 'organization', id: 'org-9' }, status: 'approved' }] });
    await (await import('@testing-library/react')).act(async () => { await api!.saveAdmin([entry], { registryAdd: [{ entryId: 'g-a', kind: 'vocabulary' }] }); });
    expect(bridge.loadDebateGlossary).toHaveBeenCalledTimes(2);
    expect(bridge.saveDebateGlossary.mock.calls[1][3]).toEqual({ registryAdd: [{ entryId: 'g-a', kind: 'vocabulary' }] });
  });
});
