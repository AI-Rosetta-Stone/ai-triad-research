// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2861: SituationDetail's Strongest objection lists the topic's camps from either stored form: the AI pack's from_<camp> names as before, a camp-map node of another topic with its own camps.

import { describe, it, expect, vi } from 'vitest';
import { screen } from '@testing-library/react';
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
  const camps = form.camps.slice(0, 2).map((c, i) => ({ ...c, key: i === 0 ? 'utilities' : 'regulators', prefix: i === 0 ? 'utl' : 'reg', label: i === 0 ? 'Utilities' : 'Regulators' }));
  return createPageTopicContext('energy-policy', { ...form, camps });
};

describe('SituationDetail Strongest objection (t/2861)', () => {
  it('the AI topic: from_<camp> names render with the camp labels, in the topic order, empty ones left out', () => {
    render(<SituationDetail node={withSv({ from_skeptic: 'Skp text', from_accelerationist: 'Acc text' })} readOnly />);
    expect(screen.getByText('Accelerationist:')).toBeInTheDocument();
    expect(screen.getByText(/Acc text/)).toBeInTheDocument();
    expect(screen.getByText(/Skp text/)).toBeInTheDocument();
    expect(screen.queryByText('Safetyist:')).toBeNull();
    const labels = [...document.querySelectorAll('.situation-detail-steelman-camp')].map(e => e.textContent);
    expect(labels).toEqual(['Accelerationist:', 'Skeptic:']);
  });

  it('a camp-map node of another topic renders the other topic camps, each with its own colour token', () => {
    render(<SituationDetail node={withSv({ utilities: 'Grid text', regulators: 'Rule text' })} readOnly />, otherTopic());
    const els = [...document.querySelectorAll<HTMLElement>('.situation-detail-steelman-camp')];
    expect(els.map(e => e.textContent)).toEqual(['Utilities:', 'Regulators:']);
    expect(els.map(e => e.style.getPropertyValue('--camp-name'))).toEqual(['var(--color-utl)', 'var(--color-reg)']);
    expect(screen.getByText(/Grid text/)).toBeInTheDocument();
    expect(screen.queryByText('Accelerationist:')).toBeNull();
  });

  it('a text value shows as text', () => {
    render(<SituationDetail node={withSv('Just a sentence.')} readOnly />);
    expect(screen.getByText('Just a sentence.')).toBeInTheDocument();
  });
});
