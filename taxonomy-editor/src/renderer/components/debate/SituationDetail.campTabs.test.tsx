// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3345: the camp tabs of SituationDetail follow the open topic.

import { describe, it, expect, vi } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { BUILTIN_AI_CONTEXT, createPageTopicContext, toPublicTopic } from '@lib/topic/browser';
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
vi.mock('../shared/LinkedChip', () => ({ LinkedChip: ({ id }: { id: string }) => <span>{id}</span> }));
vi.mock('../shared/DeleteConfirmDialog', () => ({ DeleteConfirmDialog: () => null }));
vi.mock('../taxonomy/GraphAttributesPanel', () => ({ GraphAttributesPanel: () => null }));
vi.mock('../policy/SourcesPanel', () => ({ SourcesPanel: () => null }));
vi.mock('./SituationDebatePanel', () => ({ SituationDebatePanel: () => null }));
vi.mock('../organizations/StakeholderSection', () => ({ StakeholderSection: () => null }));
vi.mock('../../utils/regeneratePlainDescription', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../utils/regeneratePlainDescription')>()), triggerSituationNodeRegeneration: vi.fn() }));
vi.mock('../../data/lineageLookup', () => ({ getLineageInfo: () => null }));

import { SituationDetail } from './SituationDetail';


const base = { id: 'cc-001', label: 'A situation', description: 'A situation that happens.', plain_description: 'Plain words.', linked_nodes: [], conflict_ids: [], interpretations: {} };
const withSv = (sv: unknown) => ({ ...base, graph_attributes: { steelman_vulnerability: sv } }) as unknown as SituationNode;
const otherTopic = () => {
  const { compat: _aiCompat, ...form } = toPublicTopic(BUILTIN_AI_CONTEXT) as ReturnType<typeof toPublicTopic> & { compat?: unknown };
  const camps = form.camps.slice(0, 2).map((c, i) => ({ ...c, key: i === 0 ? 'utilities' : 'regulators', nodePrefix: i === 0 ? 'utl-' : 'reg-', prefix: i === 0 ? 'utl' : 'reg', label: i === 0 ? 'Utilities' : 'Regulators' }));
  return createPageTopicContext('energy-policy', { ...form, camps });
};

describe('SituationDetail camp tabs (t/3345)', () => {
  const node = {
    ...base,
    linked_nodes: ['utl-beliefs-001', 'reg-beliefs-002'],
    interpretations: { utilities: 'Grid reading', regulators: 'Rule reading' },
  } as unknown as SituationNode;
  const tabs = () => [...document.querySelectorAll('.sit-detail-tab')].map(e => e.textContent);

  it('a camp keyed like a fixed tab gets its own tab (camp:<key> ids)', () => {
    const { compat: _aiCompat, ...form } = toPublicTopic(BUILTIN_AI_CONTEXT) as ReturnType<typeof toPublicTopic> & { compat?: unknown };
    const camps = form.camps.slice(0, 2).map((c, i) => ({ ...c, key: i === 0 ? 'sources' : 'regulators', nodePrefix: i === 0 ? 'src-' : 'reg-', prefix: i === 0 ? 'src' : 'reg', label: i === 0 ? 'Water Sources' : 'Regulators' }));
    const odd = { ...base, interpretations: { sources: 'River reading' } } as unknown as SituationNode;
    render(<SituationDetail node={odd} readOnly />, createPageTopicContext('water', { ...form, camps }));
    fireEvent.click(screen.getByText('Water Sources'));
    expect(screen.getByText('River reading')).toBeInTheDocument();
    expect(document.querySelectorAll('.sit-detail-tab-active')).toHaveLength(1);
    fireEvent.click(screen.getByText('Sources'));
    expect(screen.queryByText('River reading')).toBeNull();
  });

  it('the AI topic keeps its three camp tabs and heading', () => {
    render(<SituationDetail node={withSv(undefined)} readOnly />);
    expect(tabs()).toEqual(['Overview', 'Attributes', 'Accelerationist', 'Safetyist', 'Skeptic', 'Debate', 'Sources', 'Research']);
    fireEvent.click(screen.getByText('Safetyist'));
    expect(screen.getByText('Safetyist View: The Case for Caution')).toBeInTheDocument();
  });

  it('another topic has a tab for each of its own camps, with that camp\'s reading and linked nodes', () => {
    render(<SituationDetail node={node} readOnly />, otherTopic());
    expect(tabs()).toEqual(['Overview', 'Utilities', 'Regulators', 'Debate', 'Sources', 'Research']);
    fireEvent.click(screen.getByText('Regulators'));
    expect(screen.getByText('Regulators View')).toBeInTheDocument();
    expect(screen.getByText('Rule reading')).toBeInTheDocument();
    expect(screen.queryByText('Grid reading')).toBeNull();
    const chips = document.querySelector('.sit-pov-evidence-list')!.textContent;
    expect(chips).toContain('reg-beliefs-002');
    expect(chips).not.toContain('utl-beliefs-001');
  });
});
