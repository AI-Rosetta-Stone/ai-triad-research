// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3934: ticks and edited text in Post-Debate Reflections survive the screen crossing the phone width.
// The real DebateTab and the real ReflectionsPanel; the workspace is a stand-in that holds "is it open" in its
// own state, as DebateActionBar does, so a rebuilt workspace would close the panel and fail this.

import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest';
import { useState } from 'react';
import { screen, cleanup, fireEvent } from '@testing-library/react';
import { renderWithTopic } from '../../topic/testing';
import { DebateTab } from './DebateTab';

beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false, media: query, onchange: null, addListener: vi.fn(), removeListener: vi.fn(),
      addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: vi.fn(),
    })),
  });
});

let width = 'desktop';
vi.mock('../../hooks/useBreakpoint', () => ({ useBreakpoint: () => width }));
vi.mock('../../hooks/useAuthStatus', () => ({ useAuthStatus: () => ({ anonymous: false }), useUserProfile: () => null }));

const OLD = 'Releasing weights widens access.\nEncompasses: audits.';
const idea = { id: 'acc-beliefs-010', label: 'Open weights', description: OLD };
const session = {
  id: 'debate-1', title: 'Test Debate', phase: 'debate', turn_count: 3, model: 'gemini-flash-lite-latest',
  updated_at: '2026-01-01T00:00:00Z', created_at: '2026-01-01T00:00:00Z',
  topic: { original: 'AI governance', refined: null, final: 'AI governance' },
  active_povers: ['accelerationist', 'safetyist'], source_type: 'topic', transcript: [],
};

const debateStore: Record<string, unknown> = {
  sessions: [session], sessionsLoading: false, loadSessions: vi.fn().mockResolvedValue(undefined),
  activeDebateId: session.id, activeDebate: session, loadDebate: vi.fn(), deleteDebate: vi.fn(), renameDebate: vi.fn(),
  setActiveCommunityDebate: vi.fn(), closeCommunityDebateSignal: 0, pendingOpenCommunityId: null, clearPendingOpenCommunity: vi.fn(),
  newItemProposalStatus: {}, debateGenerating: null, enrichmentStatus: {},
  requestReflections: vi.fn(), applyReflectionEdit: vi.fn(), dismissReflectionEdit: vi.fn(), noteMeaningWarning: vi.fn(),
  reflections: [{
    pover: 'accelerationist', label: 'Accelerationist', reflection_summary: '',
    edits: [{
      edit_type: 'qualify', status: 'pending', category: 'Beliefs', node_id: idea.id, current_label: idea.label, proposed_label: idea.label,
      current_description: OLD, proposed_description: 'Releasing weights widens access.\nEncompasses: audits; licensing.', rationale: 'r', evidence_entries: [],
    }],
  }],
};
vi.mock('../../hooks/useDebateStore', () => ({
  useDebateStore: Object.assign((selector: (s: unknown) => unknown) => selector(debateStore), { getState: () => debateStore, setState: vi.fn() }),
}));

const taxStore = vi.hoisted(() => ({ toolbarPanel: null, navigateToNode: () => {}, campKeys: [], loadEdges: async () => {}, edgesFile: { edges: [] }, accelerationist: { nodes: [] as object[] } }));
vi.mock('../../hooks/useTaxonomyStore', () => ({
  useTaxonomyStore: Object.assign((selector?: (s: unknown) => unknown) => (selector ? selector(taxStore) : taxStore), { getState: () => taxStore }),
}));
vi.mock('zustand/react/shallow', () => ({ useShallow: (fn: unknown) => fn }));
vi.mock('../../types/debate', () => ({ POVER_INFO: { accelerationist: { label: 'Accelerationist', color: 'var(--color-acc)' } } }));
vi.mock('../../hooks/useCommunityStore', () => ({
  useCommunityStore: () => ({ debates: [], loading: false, fetchDebates: vi.fn().mockResolvedValue(undefined), copyItem: vi.fn() }),
}));
vi.mock('../../hooks/useFeatureFlags', () => ({ useFlag: () => false }));
vi.mock('../../store/preferencesStore', () => ({ usePreferencesStore: () => 'full' }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => null }));
vi.mock('../../utils/regeneratePlainDescription', () => ({ generatePlainPreview: vi.fn().mockResolvedValue('Plain.') }));
vi.mock('@bridge', async original => {
  const real = await original<{ api: Record<string, unknown> }>();
  return {
    ...real,
    api: {
      ...real.api,
      getDebateQuotaStatus: vi.fn().mockResolvedValue({ allowed: true, current: 0, limit: 5 }),
      computeEmbeddings: vi.fn().mockResolvedValue({ vectors: [[1, 0], [1, 0]] }),
      getNodeSources: vi.fn().mockResolvedValue({ sources: [] }),
    },
    isElectronMode: () => false,
  };
});

vi.mock('../shared/LibraryListPage', () => ({ LibraryListPage: () => null }));
vi.mock('./NewDebateDialog', () => ({ NewDebateDialog: () => null }));
vi.mock('../debate-workspace', async () => {
  const { ReflectionsPanel } = await import('../shared/ReflectionsPanel');
  return {
    DebateWorkspace: function Workspace() {
      const [open, setOpen] = useState(false);
      return (
        <div className="debate-workspace-row">
          <button type="button" onClick={() => setOpen(true)}>Open reflections</button>
          {open && <ReflectionsPanel onClose={() => setOpen(false)} />}
        </div>
      );
    },
  };
});
vi.mock('../shared/TheoryLink', () => ({ TheoryLink: () => null }));
vi.mock('../edge-browser/SearchPreview', () => ({ SearchPreview: () => null }));
vi.mock('../chat/PromptsPanel', () => ({ PromptDetailPanel: () => null }));
vi.mock('../shared/ToolbarPaneRenderer', () => ({ ToolbarPaneRenderer: () => null, isFullWidthPanel: () => false, PhoneToolClose: () => null }));
vi.mock('../shared/LineageDetailView', () => ({ LineageDetailView: () => null }));
vi.mock('../analysis/ParameterHistoryPanel', () => ({ ParameterHistoryPanel: () => null }));
vi.mock('./DebateBriefExports', () => ({
  useDebateBriefExports: () => ({ openBrief: vi.fn(), node: null }),
  useRowBriefExport: () => ({ openRowBrief: vi.fn(), rowBriefNode: null }),
}));
vi.mock('./ExportDropdown', () => ({ ExportDropdown: () => null }));

describe('Post-Debate Reflections when the screen crosses the phone width (t/3934)', () => {
  afterEach(() => { cleanup(); vi.clearAllMocks(); });

  const box = () => screen.getByLabelText<HTMLTextAreaElement>('Text');
  const tick = () => screen.getByRole<HTMLInputElement>('checkbox', { name: /Add “licensing”/ });

  it.each([['desktop', 'phone'], ['phone', 'desktop']])('keeps the tick and the edited text from %s to %s and back', async (from, to) => {
    taxStore.accelerationist = { nodes: [idea] };
    width = from;
    const { rerender } = renderWithTopic(<DebateTab />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open reflections' }));
    fireEvent.click(tick());
    fireEvent.click(screen.getByRole('button', { name: 'Edit text' }));
    fireEvent.change(box(), { target: { value: 'My own wording.' } });

    for (const next of [to, from]) {
      width = next;
      rerender(<DebateTab />);
      expect(box().value).toBe('My own wording.');
      expect(tick().checked).toBe(true);
    }
  });
});
