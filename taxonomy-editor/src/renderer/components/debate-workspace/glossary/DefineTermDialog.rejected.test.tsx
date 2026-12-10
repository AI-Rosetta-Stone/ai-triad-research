// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1783 (Design docs/ux/glossary-also-add-rejected-warning.md): the editor calls the rejected-name check on Save for 'Also add' + Entity, before the write,
// and shows the warning step; Back to the editor writes nothing, Add anyway saves as usual, a failed check saves with a WARN, other kinds skip the check.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DefineTermDialog } from './DefineTermDialog';
import { GlossaryProvider } from './GlossaryContext';

const record = vi.hoisted(() => vi.fn());
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record }) }));

const bridge = {
  loadDebateGlossary: vi.fn(), saveDebateGlossary: vi.fn(), draftGlossaryDefinition: vi.fn(),
  searchLinkTargets: vi.fn(), getLinkCapabilities: vi.fn(), entityName: vi.fn(), rejectedMatches: vi.fn(),
};
vi.mock('./glossaryBridge', () => ({ glossaryBridge: () => bridge }));

const MATCH = { entityId: 'ent-900', name: 'Smith', surface: 'Smith', matched: 'Smith', reason: 'a bare surname', rejectedAt: '2026-12-09' };

beforeEach(() => {
  Object.values(bridge).forEach(f => f.mockReset());
  record.mockClear();
  bridge.loadDebateGlossary.mockResolvedValue({ admin: null, version: 'v1' });
  bridge.getLinkCapabilities.mockResolvedValue({ nonEntityLinks: true, registryAdd: true });
  bridge.searchLinkTargets.mockResolvedValue({ groups: [], preselect: null });
  bridge.saveDebateGlossary.mockResolvedValue({ newVersion: 'v2', created: [{ entryId: 'g-smith', link: { kind: 'entity', id: 'ent-950' }, status: 'approved' }] });
});
afterEach(() => { vi.restoreAllMocks(); });

async function toSave(kind: 'entity' | 'organization' = 'entity') {
  const onClose = vi.fn(), onDone = vi.fn();
  render(
    <GlossaryProvider debateId="d1" generated={[]} community={false}>
      <DefineTermDialog initialTerm="Smith" turnTexts={[]} onClose={onClose} onDone={onDone} />
    </GlossaryProvider>,
  );
  await screen.findByText('No match.');
  await userEvent.click(screen.getByRole('button', { name: 'Write a definition instead' }));
  await userEvent.type(screen.getByLabelText('Definition'), 'A senator.');
  await userEvent.selectOptions(screen.getByLabelText('What kind of thing is it?'), kind);
  await userEvent.click(await screen.findByRole('checkbox', { name: /^Also add it to/ }));
  await userEvent.selectOptions(screen.getByLabelText('Type'), kind === 'entity' ? 'person' : 'standards_body');
  return { onClose, onDone };
}

describe('Also add an entity: the rejected-name warning', () => {
  it('checks the term and its aliases on Save, before any write, and shows the step instead of the footer', async () => {
    bridge.rejectedMatches.mockResolvedValue([MATCH]);
    await toSave();
    await userEvent.type(screen.getByLabelText('Also known as'), 'Sen. Smith{Enter}');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('heading', { name: /A rejected entity has this name/ })).toHaveFocus();
    expect(bridge.rejectedMatches).toHaveBeenCalledWith(['Smith', 'Sen. Smith']);
    expect(bridge.saveDebateGlossary).not.toHaveBeenCalled();
    expect(screen.getByText('Rejected 9 Dec 2026: a bare surname.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    expect(document.querySelector('.glossary-dialog-body')?.hasAttribute('inert')).toBe(true);
  });
  it('Back to the editor writes nothing, keeps the text and returns focus to Save; the next Save checks again', async () => {
    bridge.rejectedMatches.mockResolvedValue([MATCH]);
    await toSave();
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Back to the editor' }));
    expect(bridge.saveDebateGlossary).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Definition')).toHaveValue('A senator.');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toHaveFocus());
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByRole('button', { name: 'Back to the editor' });
    expect(bridge.rejectedMatches).toHaveBeenCalledTimes(2);
  });
  it('Esc closes the warning, not the editor', async () => {
    bridge.rejectedMatches.mockResolvedValue([MATCH]);
    const { onClose } = await toSave();
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByRole('button', { name: 'Back to the editor' });
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('button', { name: 'Back to the editor' })).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Save' })).toBeTruthy();
  });
  it('Add anyway saves exactly as without the warning: one registryAdd for the entity', async () => {
    bridge.rejectedMatches.mockResolvedValue([MATCH]);
    const { onDone } = await toSave();
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Add anyway' }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(bridge.saveDebateGlossary.mock.calls[0][3].registryAdd).toEqual([{ entryId: 'g-smith', kind: 'entity', fields: { entity_type: 'person' } }]);
  });
  it('no match: the save goes straight through with no extra step', async () => {
    bridge.rejectedMatches.mockResolvedValue([]);
    const { onDone } = await toSave();
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(screen.queryByRole('heading', { name: /rejected/i })).toBeNull();
  });
  it('a failed check never blocks the add: it saves, and logs a WARN', async () => {
    bridge.rejectedMatches.mockRejectedValue(new Error('offline'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { onDone } = await toSave();
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(bridge.saveDebateGlossary).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain('WARN fallback');
    const warns = record.mock.calls.map(c => c[0]).filter(r => r.component === 'debate-glossary-editor' && r.level === 'warn');
    expect(warns).toHaveLength(1);
    expect(warns[0]).toMatchObject({ type: 'system.error', error: { message: 'offline' } });
  });
  it('an organization add does not run the check (rejected status is for entities only)', async () => {
    const { onDone } = await toSave('organization');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(bridge.rejectedMatches).not.toHaveBeenCalled();
  });
  it('while the check runs Save reads Saving… and is disabled, until the check answers', async () => {
    let answer: (m: unknown[]) => void = () => {};
    bridge.rejectedMatches.mockReturnValue(new Promise(r => { answer = r; }));
    await toSave();
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    const busy = await screen.findByRole('button', { name: 'Saving…' });
    expect(busy).toBeDisabled();
    expect(bridge.saveDebateGlossary).not.toHaveBeenCalled();
    await act(async () => { answer([MATCH]); });
    expect(await screen.findByRole('button', { name: 'Back to the editor' })).toBeTruthy();
  });
});
