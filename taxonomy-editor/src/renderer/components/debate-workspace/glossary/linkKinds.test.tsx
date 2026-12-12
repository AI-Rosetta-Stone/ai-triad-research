// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1885 (PI bug t/1883): the glossary editor offers only the link kinds the build accepts, and a desktop ActionableError shows its own
// reason (no 'Try again'); only a real transport failure keeps the retry wording.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { mapSaveError } from './editorLogic';
import { actionableReason } from './actionableReason';
import { offeredGroups } from './useLinkEditor';
import { DefineTermDialog } from './DefineTermDialog';
import { GlossaryProvider } from './GlossaryContext';

const { scrollWithinMock } = vi.hoisted(() => ({ scrollWithinMock: vi.fn() }));
vi.mock('../../../utils/scrollWithin', () => ({ scrollWithin: scrollWithinMock }));

const bridge = {
  loadDebateGlossary: vi.fn(), saveDebateGlossary: vi.fn(), draftGlossaryDefinition: vi.fn(),
  searchLinkTargets: vi.fn(), getLinkCapabilities: vi.fn(), entityName: vi.fn(),
};
vi.mock('./glossaryBridge', () => ({ glossaryBridge: () => bridge }));

const ipc = (problem: string) =>
  new Error(`Error invoking remote method 'debate:saveGlossary': ActionableError: \n  Goal:     Save the glossary\n  Error:    ${problem}\n  Location: glossarySave\n  Resolve:\n  1. Turn the flag on`);
const ORG = 'linking to organizations and vocabulary is not enabled (GLOSSARY_LINK_KINDS is off)';
const groups = [
  { kind: 'entity', rows: [{ kind: 'entity', id: 'e1', label: 'Ent', matchReason: 'exact' }] },
  { kind: 'organization', rows: [{ kind: 'organization', id: 'o1', label: 'NIST', matchReason: 'exact' }] },
  { kind: 'vocabulary', rows: [{ kind: 'vocabulary', id: 'v1', label: 'Voc', matchReason: 'exact' }] },
];

describe('mapSaveError with a desktop ActionableError (t/1885)', () => {
  it('maps the flag-off refusal to a refused outcome with its own reason and no retry wording', () => {
    const f = mapSaveError(ipc(ORG));
    expect(f).toEqual({ kind: 'refused', message: "Linking to organizations and vocabulary isn't available in this version of the app." });
    expect(f.message).not.toMatch(/try again/i);
    expect(f.message).not.toMatch(/Location|glossarySave|GLOSSARY_LINK_KINDS/);
  });
  it('shows another ActionableError problem as its first sentence only', () => {
    expect(mapSaveError(ipc('the entry is too long. Shorten it and save again')).message).toBe('The entry is too long.');
  });
  it('a fetch or network failure stays the retry wording', () => {
    expect(mapSaveError(new TypeError('Failed to fetch')).kind).toBe('network');
    expect(mapSaveError(new Error('NetworkError when attempting to fetch resource')).message).toContain('Try again');
  });
  it('a status still wins over the ActionableError shape', () => {
    expect(mapSaveError(Object.assign(ipc(ORG), { status: 403 })).kind).toBe('forbidden');
  });
  it('actionableReason is null when the error is not an ActionableError', () => {
    expect(actionableReason('boom')).toBeNull();
  });
  it('a refusal with no reason, or code or stack text, reads the plain fallback with no Try again', () => {
    const fb = "Couldn't save this term. Your text is still here.";
    expect(actionableReason('ActionableError: no fields here')).toBe(fb);
    expect(mapSaveError(ipc('see src/main/glossarySave.ts line 4')).message).toBe(fb);
    expect(mapSaveError(ipc('Error: nested boom')).message).toBe(fb);
    expect(mapSaveError(ipc('x')).kind).toBe('refused');
  });
  it('a plain-language reason gets a full stop when it lacks one', () => {
    expect(actionableReason(ipc('the entry is too long').message)).toBe('The entry is too long.');
  });
});

describe('offeredGroups (t/1885)', () => {
  it('keeps only entity groups while the capabilities are unknown or refuse other kinds', () => {
    const g = groups as never;
    expect(offeredGroups(g, null).map(x => x.kind)).toEqual(['entity']);
    expect(offeredGroups(g, { nonEntityLinks: false, registryAdd: true }).map(x => x.kind)).toEqual(['entity']);
    expect(offeredGroups(g, { nonEntityLinks: true, registryAdd: true }).map(x => x.kind)).toEqual(['entity', 'organization', 'vocabulary']);
  });
});

describe('the dialog (t/1885)', () => {
  beforeEach(() => {
    Object.values(bridge).forEach(f => f.mockReset());
    bridge.loadDebateGlossary.mockResolvedValue({ admin: null, version: 'v3' });
    bridge.searchLinkTargets.mockResolvedValue({ groups, preselect: { kind: 'organization', id: 'o1' } });
  });
  const open = () => render(
    <GlossaryProvider debateId="d1" generated={[]} community={false}>
      <DefineTermDialog initialTerm="NIST" turnTexts={[]} onClose={vi.fn()} onDone={vi.fn()} />
    </GlossaryProvider>,
  );

  it('with nonEntityLinks false no organization or vocabulary row renders', async () => {
    bridge.getLinkCapabilities.mockResolvedValue({ nonEntityLinks: false, registryAdd: true });
    open();
    await screen.findByText('Ent');
    await waitFor(() => expect(bridge.getLinkCapabilities).toHaveBeenCalled());
    const list = within(screen.getByRole('radiogroup', { name: 'Link targets' }));
    expect(list.queryByText('NIST')).toBeNull();
    expect(list.queryByText('Voc')).toBeNull();
  });

  it('with nonEntityLinks true the organization row shows', async () => {
    bridge.getLinkCapabilities.mockResolvedValue({ nonEntityLinks: true, registryAdd: true });
    open();
    expect(await within(await screen.findByRole('radiogroup', { name: 'Link targets' })).findByText('NIST')).toBeInTheDocument();
  });

  it('the link choice the user checked (not the first row) is the one focused after a refusal', async () => {
    bridge.getLinkCapabilities.mockResolvedValue({ nonEntityLinks: true, registryAdd: true });
    bridge.saveDebateGlossary.mockRejectedValueOnce(ipc(ORG));
    open();
    const list = within(await screen.findByRole('radiogroup', { name: 'Link targets' }));
    await list.findByText('NIST');
    await userEvent.click(list.getByRole('radio', { name: /Ent/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByRole('alert');
    expect(document.activeElement).toBe(list.getByRole('radio', { name: /Ent/ }));
  });

  it('with the capabilities refusing other kinds the search preselect of an organization is not applied', async () => {
    bridge.getLinkCapabilities.mockResolvedValue({ nonEntityLinks: false, registryAdd: true });
    open();
    const list = within(await screen.findByRole('radiogroup', { name: 'Link targets' }));
    await list.findByText('Ent');
    expect(list.queryAllByRole('radio').filter(r => (r as HTMLInputElement).checked)).toHaveLength(0);
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled(); // no organization link was chosen behind the hidden group
  });

  it('a saved link refused by the desktop shows its reason and not Try again', async () => {
    bridge.getLinkCapabilities.mockResolvedValue({ nonEntityLinks: true, registryAdd: true });
    bridge.saveDebateGlossary.mockRejectedValueOnce(ipc(ORG));
    open();
    await within(await screen.findByRole('radiogroup', { name: 'Link targets' })).findByText('NIST');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText("Linking to organizations and vocabulary isn't available in this version of the app.")).toBeInTheDocument();
    expect(screen.queryByText(/Try again/)).toBeNull();
    expect(screen.getByRole('alert')).toHaveTextContent('Linking to organizations');
    expect(screen.getByRole('alert').closest('.glossary-dialog-body')).toBeNull(); // always on screen: outside the scrolling body
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
    expect(document.activeElement).toBe(screen.getByRole('radio', { name: /NIST/ }));
    expect(scrollWithinMock).toHaveBeenCalledWith(screen.getByRole('radio', { name: /NIST/ }), { block: 'nearest' });
  });
});
