// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2775 (docs/ux/pilot-topic-reading-only.md section 3b): under a topic that is not the default one, the Sources tab says what its source index does not carry: one muted line at the top when
// titles, authors and links are null for EVERY row (rows then show the id and the quote only), and a note on a row only when SOME rows have the field. Never red, never an error.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent } from '@testing-library/react';
import { renderWithTopic as render } from '../../topic/testing';
import type { SourceReference, SourceCardMeta } from '../../../../../lib/sourceIndex/types';

vi.mock('@bridge', () => ({ api: { getNodeSources: vi.fn(), openExternal: vi.fn() } }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
const topicState = vi.hoisted(() => ({ isDefault: false }));
vi.mock('../../lib/clientConfig', () => ({ getClientConfig: () => ({ topic: { id: 'orchard-trade', isDefault: topicState.isDefault, tools: [] } }) }));

const { SourcesPanel, __resetSourcesCacheForTests } = await import('./SourcesPanel');
const { __resetGroupingWarnForTests } = await import('./sourceGrouping');

const bare = (docId: string): SourceReference => ({
  docId, canonicalDocId: docId, title: null, pov: 'grower', stance: null, point: null, verbatim: 'Grading should be light.', excerptContext: '',
  url: null, sourceType: null, datePublished: null,
} as unknown as SourceReference);
const full = (docId: string): SourceReference => ({ ...bare(docId), title: 'Grading Rules', point: 'It says so', stance: 'aligned', url: 'https://example.org/g', datePublished: '2025-06-01' } as SourceReference);
const CARD: SourceCardMeta = { title: 'Grading Rules', url: 'https://example.org/g', authors: ['A. Author'], datePublished: '2025-06-01', topicTags: [], oneLiner: null };
const payload = (sources: SourceReference[], cards: Record<string, SourceCardMeta> = {}) => ({ sources, cards, indexVersion: 1 });

beforeEach(() => { __resetSourcesCacheForTests(); __resetGroupingWarnForTests(); topicState.isDefault = false; });

describe('SourcesPanel under a topic whose index lacks fields (t/2775)', () => {
  it('every field null for every row: one top note with the point sentence, rows show the id and the quote, no per-row notes', () => {
    render(<SourcesPanel nodeId="n1" sources={payload([bare('doc-a'), bare('doc-b')])} />);
    expect(screen.getByText("This topic's sources show the quoted passage only. Titles, authors and links are not recorded. The point each source makes is not recorded.")).toBeInTheDocument();
    expect(screen.getByText('doc-a')).toBeInTheDocument();
    expect(screen.getByText('doc-b')).toBeInTheDocument();
    expect(screen.getByText(/Grading should be light/)).toBeInTheDocument(); // the first row opens by default
    expect(screen.queryByText('Title not recorded')).toBeNull();
    expect(screen.queryByText('Authors not recorded')).toBeNull();
    expect(screen.queryByText('No link recorded')).toBeNull();
    expect(screen.queryByText('What the document says (AI summary)')).toBeNull();
    expect(document.body.textContent).not.toContain('null');
  });

  it('some rows have the fields: the row that lacks them says so, the others do not', () => {
    render(<SourcesPanel nodeId="n1" sources={payload([full('doc-a'), bare('doc-b')], { 'doc-a': CARD })} />);
    expect(screen.queryByText(/show the quoted passage only/)).toBeNull();
    expect(screen.getAllByText('Title not recorded')).toHaveLength(1);
    expect(screen.getAllByText('Authors not recorded')).toHaveLength(1);
    const bareRow = screen.getByRole('button', { name: /doc-b/ });
    if (bareRow.getAttribute('aria-expanded') === 'false') fireEvent.click(bareRow); // one row is open at a time: make it the one that lacks a link, whichever opened first
    expect(screen.getAllByText('No link recorded')).toHaveLength(1);
  });

  it("the default topic's Sources tab says nothing of the kind", () => {
    topicState.isDefault = true;
    render(<SourcesPanel nodeId="n1" sources={payload([bare('doc-a')])} />);
    expect(screen.queryByText(/not recorded|quoted passage only/)).toBeNull();
  });
});
