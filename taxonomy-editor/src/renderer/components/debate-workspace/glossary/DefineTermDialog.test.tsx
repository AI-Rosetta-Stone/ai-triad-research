// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1532: editor logic, and the editor's flows against a mocked bridge (t/1531 not landed).

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { formatTurns, appearsInLine, validateForm, mapSaveError, wordTone, buildAdminEntry, entryId } from './editorLogic';
import { DefineTermDialog } from './DefineTermDialog';
import { GlossaryProvider } from './GlossaryContext';
import { termRows, TermsListDialog } from './TermsListDialog';
import type { DebateGlossaryEntry } from './types';

const bridge = {
  loadDebateGlossary: vi.fn(),
  saveDebateGlossary: vi.fn(),
  draftGlossaryDefinition: vi.fn(),
  searchLinkTargets: vi.fn(),
  getLinkCapabilities: vi.fn(),
  entityName: vi.fn(),
};
vi.mock('./glossaryBridge', () => ({ glossaryBridge: () => bridge }));

const gen: DebateGlossaryEntry = {
  id: 'g-merged', term: 'the merged design', aliases: [], kind: 'text', definition: 'Generated text.',
  origin: 'ai', source_turns: [22, 30], updated_at: '2026-12-07T00:00:00Z',
};
const turnTexts = [{ turn: 30, text: 'the merged design is good' }, { turn: 35, text: 'about the merged design again' }];

beforeEach(() => {
  Object.values(bridge).forEach(f => f.mockReset());
  bridge.loadDebateGlossary.mockResolvedValue({ admin: null, version: 'v3' });
  bridge.searchLinkTargets.mockResolvedValue({ groups: [], preselect: null });
  bridge.getLinkCapabilities.mockResolvedValue({ nonEntityLinks: true, registryAdd: true });
});

function open(initialTerm: string, over: { existing?: DebateGlossaryEntry; generated?: DebateGlossaryEntry[] } = {}) {
  const onClose = vi.fn(), onDone = vi.fn();
  render(
    <GlossaryProvider debateId="d1" generated={over.generated ?? []} community={false}>
      <DefineTermDialog initialTerm={initialTerm} existing={over.existing} turnTexts={turnTexts} onClose={onClose} onDone={onDone} />
    </GlossaryProvider>,
  );
  return { onClose, onDone };
}

describe('editorLogic', () => {
  it('collapses runs of turns and words the Appears-in line', () => {
    expect(formatTurns([22, 23, 24, 25, 30])).toBe('S23-S26, S31');
    expect(formatTurns([22, 25])).toBe('S23, S26');
    expect(appearsInLine([30, 35, 40, 41, 42, 43])).toBe('Appears in turns S31, S36 and 4 more.');
    expect(appearsInLine([])).toBe('');
  });
  it('validates term length, entity choice and the 60-word limit', () => {
    const f = { term: 'x', aliases: [], choice: 'text' as const, link: null, termKind: null, alsoAdd: false, addFields: { entityType: '' as const, orgType: '' as const, shortName: '', url: '', headquarters: '', founded: '' }, definition: 'one two', draftedByAi: false };
    expect(validateForm(f)).toBeNull();
    expect(validateForm({ ...f, term: ' ' })?.field).toBe('term');
    expect(validateForm({ ...f, definition: Array(61).fill('w').join(' ') })?.message).toBe('The limit is 60 words.');
    expect(validateForm({ ...f, definition: '' })?.field).toBe('definition');
    expect(validateForm({ ...f, choice: 'link' })?.field).toBe('link');
    expect(wordTone(50)).toBe('muted'); expect(wordTone(51)).toBe('warn'); expect(wordTone(61)).toBe('danger');
  });
  it('maps save errors to the spec outcomes', () => {
    expect(mapSaveError({ status: 409 }).kind).toBe('conflict');
    expect(mapSaveError({ status: 403 }).kind).toBe('forbidden');
    expect(mapSaveError({ status: 400, field: 'definition', message: 'Definition: 64 words, the limit is 60.' })).toMatchObject({ kind: 'field', field: 'definition' });
    expect(mapSaveError(new Error('boom')).message).toContain('Your text is still here');
  });
  it('keeps drafted_by_ai only for a draft, and gives unique ids', () => {
    const base = { term: 'T', aliases: [], choice: 'text' as const, link: null, termKind: null, alsoAdd: false, addFields: { entityType: '' as const, orgType: '' as const, shortName: '', url: '', headquarters: '', founded: '' }, definition: 'd', draftedByAi: false };
    const o = { id: 'g-t', turns: [3], now: 'n' };
    expect(buildAdminEntry(base, o).drafted_by_ai).toBeUndefined();
    expect(buildAdminEntry({ ...base, draftedByAi: true }, o).drafted_by_ai).toBe(true);
    expect(entryId('The Merged Design', new Set(['g-the-merged-design']))).toBe('g-the-merged-design-2');
    const long = 'x'.repeat(80);
    const first = entryId(long, new Set());
    const second = entryId(long, new Set([first]));
    expect(second).not.toBe(first);
    expect(second).toMatch(/^g-[a-z0-9-]{1,60}$/);
  });
  it('lists a suppressed admin entry as hidden and drops the generated twin', () => {
    const hid = { ...gen, id: 'g-h', origin: 'admin' as const, suppressed: true };
    const rows = termRows([gen], [hid]);
    expect(rows).toHaveLength(1);
    expect(rows[0].hidden).toBe(true);
  });
});

describe('DefineTermDialog', () => {
  it('preselects the best entity and saves it as kind entity', async () => {
    bridge.searchLinkTargets.mockResolvedValue({
      groups: [{ kind: 'entity', rows: [
        { kind: 'entity', id: 'ent-467', label: 'California Privacy Protection Agency', matchReason: 'exact', entityType: 'institution', description: 'The state agency.' },
        { kind: 'entity', id: 'ent-9', label: 'Other', matchReason: 'similar' },
      ] }],
      preselect: { kind: 'entity', id: 'ent-467' },
    });
    bridge.saveDebateGlossary.mockResolvedValue({ newVersion: 'v4' });
    const { onDone, onClose } = open('California Privacy Protection Agency');
    const radio = await screen.findByRole('radio', { name: /California Privacy Protection Agency, Entity/ });
    await waitFor(() => expect(radio).toBeChecked());
    expect(screen.getByRole('radio', { name: 'Link to an existing item' })).toBeChecked();
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const [id, glossary, base] = bridge.saveDebateGlossary.mock.calls[0];
    expect(id).toBe('d1'); expect(base).toBe('v3');
    expect(glossary.entries[0]).toMatchObject({ kind: 'entity', entity_ref: 'ent-467', link: { kind: 'entity', id: 'ent-467' }, origin: 'admin' });
    expect(onDone.mock.calls[0][0]).toContain('Defined');
  });

  it('offers Draft with AI when no entity passes, and marks a kept draft drafted_by_ai', async () => {
    bridge.draftGlossaryDefinition.mockResolvedValue({ definition: 'A shared plan.', source_turns: [22, 30], model: 'm', prompt_version: 'v1' });
    bridge.saveDebateGlossary.mockResolvedValue({ newVersion: 'v4' });
    const { onClose } = open('the merged design');
    expect(await screen.findByText('No match.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Write a definition instead' }));
    expect(screen.getByText('Appears in turns S31 and S36.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Draft with AI' }));
    await waitFor(() => expect(screen.getByLabelText('Definition')).toHaveValue('A shared plan.'));
    expect(screen.getByText('AI draft: read it and edit before saving.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(bridge.saveDebateGlossary.mock.calls[0][1].entries[0]).toMatchObject({ kind: 'text', drafted_by_ai: true, definition: 'A shared plan.', model: 'm' });
  });

  it('keeps the text and offers Reload on a 409, and shows 403 without a retry path', async () => {
    const err = Object.assign(new Error('conflict'), { status: 409 });
    bridge.saveDebateGlossary.mockRejectedValueOnce(err);
    open('x term');
    await screen.findByText('No match.');
    await userEvent.click(screen.getByRole('button', { name: 'Write a definition instead' }));
    await userEvent.type(screen.getByLabelText('Definition'), 'my text');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/Someone else changed this debate/)).toBeInTheDocument();
    expect(screen.getByLabelText('Definition')).toHaveValue('my text');
    expect(screen.getByRole('button', { name: 'Reload glossary' })).toBeInTheDocument();
    bridge.saveDebateGlossary.mockRejectedValueOnce(Object.assign(new Error('no'), { status: 403 }));
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('You no longer have permission to edit this glossary.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  });

  it('renders the definition preview as text, never HTML', async () => {
    open('t');
    await screen.findByText('No match.');
    await userEvent.click(screen.getByRole('button', { name: 'Write a definition instead' }));
    await userEvent.type(screen.getByLabelText('Definition'), '<b>bold</b> **x**');
    const preview = screen.getByLabelText('Preview: this is what readers will see');
    expect(preview.textContent).toContain('<b>bold</b> **x**');
    expect(preview.querySelector('b')).toBeNull();
  });

  it('blocks Save above 60 words and says why', async () => {
    open('t');
    await screen.findByText('No match.');
    await userEvent.click(screen.getByRole('button', { name: 'Write a definition instead' }));
    await userEvent.click(screen.getByLabelText('Definition'));
    await userEvent.paste(Array(61).fill('w').join(' '));
    expect(screen.getByText(/61 \/ 60 words · The limit is 60 words\./)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  });

  it('hides a generated term by saving a suppressed admin entry', async () => {
    bridge.saveDebateGlossary.mockResolvedValue({ newVersion: 'v4' });
    const { onClose } = open('the merged design', { existing: gen, generated: [gen] });
    await userEvent.click(screen.getByRole('button', { name: 'Hide this term' }));
    expect(screen.getByText('Readers will no longer see a popup for this term.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Hide' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(bridge.saveDebateGlossary.mock.calls[0][1].entries[0]).toMatchObject({ id: 'g-merged', origin: 'admin', suppressed: true });
  });
});

describe('layout and names (Design t/1532#6)', () => {
  it('nests the candidate list under the Link radio, before the Write radio', async () => {
    bridge.searchLinkTargets.mockResolvedValue({ groups: [{ kind: 'organization', rows: [{ kind: 'organization', id: 'org-1', label: 'One', matchReason: 'exact' }] }], preselect: { kind: 'organization', id: 'org-1' } });
    open('One');
    const group = await screen.findByRole('radiogroup', { name: 'Link targets' });
    const nested = group.closest('.glossary-nested')!;
    const link = screen.getByRole('radio', { name: 'Link to an existing item' }).closest('label')!;
    const write = screen.getByRole('radio', { name: 'Write a definition' }).closest('label')!;
    expect(link.compareDocumentPosition(nested) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(nested.compareDocumentPosition(write) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
  it('keeps the footer outside the scrolling body', async () => {
    open('x');
    await screen.findByText('Define this term');
    const footer = document.querySelector('.glossary-footer')!;
    expect(footer.closest('.glossary-dialog-body')).toBeNull();
    expect(footer.parentElement?.classList.contains('glossary-dialog')).toBe(true);
  });
  it('shows the linked entity name in the Terms list, and Edit and Hide in separate controls', async () => {
    bridge.entityName.mockResolvedValue('METR');
    const ent: DebateGlossaryEntry = { ...gen, id: 'g-e', term: 'evals', kind: 'entity', definition: undefined, entity_ref: 'ent-355', origin: 'admin' };
    render(
      <GlossaryProvider debateId="d1" generated={[ent]} community={false}>
        <TermsListDialog onClose={() => {}} onEdit={() => {}} onAdd={() => {}} onDone={() => {}} />
      </GlossaryProvider>,
    );
    expect(await screen.findByText(/Entity:\s*METR/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Edit' }).nextElementSibling).toBe(screen.getByRole('button', { name: 'Hide' }));
    expect(screen.getByRole('button', { name: 'Edit' }).parentElement?.classList.contains('glossary-terms-actions-row')).toBe(true);
  });
});
