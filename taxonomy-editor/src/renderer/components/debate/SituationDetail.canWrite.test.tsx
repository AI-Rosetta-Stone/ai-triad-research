// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1172: a reader who cannot write (anonymous, or a read-only principal) gets SituationDetail's reading view: no
// Regenerate button, and the label and description render as text, not inputs. Pins the useReadOnlyUnlessCanWrite
// guard in SituationDetail (Quality showed it was unpinned: swapping it for the caller's own prop passed every test).

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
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
vi.mock('../../utils/regeneratePlainDescription', () => ({ triggerSituationNodeRegeneration: vi.fn() }));
vi.mock('../../data/lineageLookup', () => ({ getLineageInfo: () => null }));

import { SituationDetail } from './SituationDetail';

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
