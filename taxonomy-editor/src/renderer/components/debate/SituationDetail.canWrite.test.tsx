// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1172: a reader who cannot write (anonymous, or a read-only principal) gets SituationDetail's reading view: no
// Regenerate button, and the label and description render as text, not inputs. Pins the useReadOnlyUnlessCanWrite
// guard in SituationDetail (Quality showed it was unpinned: swapping it for the caller's own prop passed every test).

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent } from '@testing-library/react';
import { renderWithTopic as render } from '../../topic/testing';
import type { SituationNode } from '../../types/taxonomy';

const writeState = vi.hoisted(() => ({ canWrite: true }));
vi.mock('../../hooks/useCanWrite', () => ({
  useReadOnlyUnlessCanWrite: (ro?: boolean) => !!ro || !writeState.canWrite,
}));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
vi.mock('@bridge', () => ({ api: { clipboardWriteText: vi.fn() } }));
vi.mock('../../hooks/useTaxonomyStore', () => ({
  useTaxonomyStore: () => ({
    updateSituationNode: vi.fn(), deleteSituationNode: vi.fn(), validationErrors: {},
    getAllNodeIds: () => [], getAllConflictIds: () => [], runAttributeFilter: vi.fn(), showAttributeInfo: vi.fn(),
    getLabelForId: () => '', edgesFile: null, accelerationist: null, safetyist: null, skeptic: null, situations: null,
    conflicts: [], setSelectedNodeId: vi.fn(), setActiveTab: vi.fn(), navigateToLineage: vi.fn(),
  }),
}));
vi.mock('../../hooks/useAuthStatus', () => ({ useAuthStatus: () => null }));
vi.mock('../../store/preferencesStore', () => ({
  usePreferencesStore: (sel: (s: { viewMode: string }) => unknown) => sel({ viewMode: 'simple' }),
}));
vi.mock('../shared/MentionField', () => ({ useMentionRenderer: () => (_f: string, text: string) => text, MentionField: () => null }));
vi.mock('../shared/DescriptionToggle', () => ({
  useDescriptionMode: () => ['plain', vi.fn()],
  DescriptionToggle: () => null,
}));
vi.mock('../shared/DeleteConfirmDialog', () => ({ DeleteConfirmDialog: () => null }));
vi.mock('../taxonomy/GraphAttributesPanel', () => ({ GraphAttributesPanel: () => null }));
vi.mock('../policy/SourcesPanel', () => ({ SourcesPanel: () => null }));
vi.mock('./SituationDebatePanel', () => ({ SituationDebatePanel: () => null }));
vi.mock('../organizations/StakeholderSection', () => ({ StakeholderSection: () => null }));
vi.mock('../../data/lineageLookup', () => ({ getLineageInfo: () => null }));

import { SituationDetail } from './SituationDetail';
import { requestPlainDescriptions, usePlainDescriptionStore } from '../../utils/plainDescriptionQueue';
vi.mock('../../utils/plainDescriptionQueue', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../utils/plainDescriptionQueue')>()), requestPlainDescriptions: vi.fn() }));

const node = {
  id: 'cc-001', label: 'A situation', description: 'A situation that happens.', plain_description: 'Plain words.',
  linked_nodes: [], conflict_ids: [], interpretations: {},
} as unknown as SituationNode;

describe('SituationDetail editing controls for a reader who cannot write (t/1172)', () => {
  beforeEach(() => { writeState.canWrite = true; });

  it('shows Regenerate when the reader can write', () => {
    render(<SituationDetail node={node} />);
    expect(screen.getByRole('button', { name: /regenerate/i })).toBeInTheDocument();
  });

  it.each(['human-edited', 'agent-corrected'] as const)('Regenerate is disabled with the reason for a %s plain description (t/1898)', (provenance) => {
    render(<SituationDetail node={{ ...node, plain_description: 'Plain.', plain_description_provenance: provenance } as never} />);
    const button = screen.getByRole('button', { name: /regenerate/i });
    expect(button).not.toBeDisabled(); // aria-disabled keeps it focusable, so keyboard and touch users reach the reason
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(document.getElementById(button.getAttribute('aria-describedby') ?? '')).toHaveTextContent('Fixed by hand. Edit the formal description to replace it.');
    button.focus();
    expect(button).toHaveFocus();
    fireEvent.click(button);
    expect(requestPlainDescriptions).not.toHaveBeenCalled();
  });

  // t/1898 (Quality p/57#806): generating (plain_description null) is natively disabled with no reason line; a hand-fixed node with a
  // null plain text is aria-disabled only.
  it('Regenerate is natively disabled with no reason line while the plain description is being written', () => {
    usePlainDescriptionStore.setState({ jobs: { [node.id]: { state: 'queued' } } });
    render(<SituationDetail node={{ ...node, plain_description: null } as never} />);
    const button = screen.getByRole('button', { name: /regenerate/i });
    expect(button).toBeDisabled();
    expect(button).not.toHaveAttribute('aria-disabled');
    expect(button).not.toHaveAttribute('aria-describedby');
    expect(screen.queryByText(/Fixed by hand/)).toBeNull();
    usePlainDescriptionStore.setState({ jobs: {} });
  });

  it('a hand-fixed node whose plain text is null is aria-disabled with the reason, not natively disabled', () => {
    render(<SituationDetail node={{ ...node, plain_description: null, plain_description_provenance: 'human-edited' } as never} />);
    const button = screen.getByRole('button', { name: /regenerate/i });
    expect(button).not.toBeDisabled();
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText(/Fixed by hand/)).toBeInTheDocument();
  });

  it('hides Regenerate when the reader cannot write', () => {
    writeState.canWrite = false;
    render(<SituationDetail node={node} />);
    expect(screen.queryByRole('button', { name: /regenerate/i })).toBeNull();
  });

  it('a caller\'s own readOnly still hides it for a reader who can write', () => {
    render(<SituationDetail node={node} readOnly />);
    expect(screen.queryByRole('button', { name: /regenerate/i })).toBeNull();
  });
});

describe('SituationDetail Strongest objection note (t/1209, t/1221)', () => {
  it('shows the AI-generated note as visible text under the label, not only a tooltip', () => {
    const withSteelman = { ...node, graph_attributes: { steelman_vulnerability: 'The strongest case against this.' } } as unknown as SituationNode;
    render(<SituationDetail node={withSteelman} />);
    expect(screen.getByText('Generated by AI during enrichment and not individually checked by a person.')).toBeInTheDocument();
    expect(screen.getByText('The strongest case against this.')).toBeInTheDocument();
  });

  it('shows no note when the situation has no Strongest objection', () => {
    render(<SituationDetail node={node} />);
    expect(screen.queryByText(/not individually checked by a person/)).toBeNull();
  });
});
