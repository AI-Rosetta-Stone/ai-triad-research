// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1172: the Situations list's '+ New' is shown only to a reader who can write. An anonymous or read-only reader
// would only get a 403 (the server refuses PUT /api/situations).

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

const writeState = vi.hoisted(() => ({ canWrite: true, tools: 'all' as 'all' | string[] }));
vi.mock('../../hooks/useCanWrite', () => ({ useCanWrite: () => writeState.canWrite }));
vi.mock('../../hooks/useOfferedTools', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../hooks/useOfferedTools')>()),
  useTopicOffers: (toolId: string) => writeState.tools === 'all' || writeState.tools.includes(toolId), // t/2791: which tools the topic offers
}));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
vi.mock('@bridge', () => ({ api: {} }));
vi.mock('../../hooks/useTaxonomyStore', () => ({ useTaxonomyStore: () => ({}) }));
vi.mock('../../hooks/useDebateStore', () => ({ useDebateStore: () => ({}) }));
vi.mock('./SituationDetail', () => ({ SituationDetail: () => null }));
vi.mock('../analysis/FallacyPanel', () => ({ FallacyDetailPanel: () => null }));
vi.mock('../shared/PinnedPanel', () => ({ PinnedPanel: () => null }));
vi.mock('../shared/TheoryLink', () => ({ DocLink: () => null }));
vi.mock('../shared/ExternalEmbed', () => ({ ExternalEmbed: () => null }));
vi.mock('../edge-browser/SearchPreview', () => ({ SearchPreview: () => null }));
vi.mock('../edge-browser/EdgeDetailPanel', () => ({ EdgeDetailPanel: () => null }));
vi.mock('../shared/ToolbarPaneRenderer', () => ({ ToolbarPaneRenderer: () => null, isFullWidthPanel: () => false, PhoneToolClose: () => null }));
vi.mock('../chat/PromptsPanel', () => ({ PromptDetailPanel: () => null }));
vi.mock('./SituationListItem', () => ({ SituationListItem: () => null }));

import { NewSituationButton } from './SituationsTab';

describe('NewSituationButton (t/1172)', () => {
  beforeEach(() => { writeState.canWrite = true; writeState.tools = 'all'; });

  it('shows + New and calls onCreate when the reader can write', () => {
    const onCreate = vi.fn();
    render(<NewSituationButton onCreate={onCreate} />);
    fireEvent.click(screen.getByRole('button', { name: '+ New' }));
    expect(onCreate).toHaveBeenCalledTimes(1);
  });

  it('renders nothing when the reader cannot write', () => {
    writeState.canWrite = false;
    render(<NewSituationButton onCreate={vi.fn()} />);
    expect(screen.queryByRole('button', { name: '+ New' })).toBeNull();
  });

  it('renders nothing for a reader who can write when the topic does not offer edit (t/2791)', () => {
    writeState.tools = [];
    render(<NewSituationButton onCreate={vi.fn()} />);
    expect(screen.queryByRole('button', { name: '+ New' })).toBeNull();
  });

  it('shows + New when the topic offers edit', () => {
    writeState.tools = ['edit'];
    render(<NewSituationButton onCreate={vi.fn()} />);
    expect(screen.getByRole('button', { name: '+ New' })).toBeInTheDocument();
  });
});
