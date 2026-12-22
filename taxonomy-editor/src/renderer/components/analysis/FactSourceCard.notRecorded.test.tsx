// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2775 (docs/ux/pilot-topic-reading-only.md section 3b): under a topic that is not the default one the source card SAYS what its source index does not carry, in the spec's words,
// and is never an error. The default topic's cards, and a failed load, keep their own wording.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

vi.mock('@bridge', () => ({ api: { getNodeSources: vi.fn(), openExternal: vi.fn() } }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
const topicState = vi.hoisted(() => ({ isDefault: false }));
vi.mock('../../lib/clientConfig', () => ({ getClientConfig: () => ({ topic: { id: 'orchard-trade', isDefault: topicState.isDefault, tools: [] } }) }));

import { api } from '@bridge';
import { FactSourceCard, __resetFactSourceCacheForTests } from './FactSourceCard';

const nothing = { sources: [{ docId: 'doc-a', canonicalDocId: 'doc-a', title: null, sourceType: null, datePublished: null, url: null }], cards: {} } as never;
const titleOnly = {
  sources: [{ docId: 'doc-a', canonicalDocId: 'doc-a', title: 'Grading Rules', sourceType: 'report', datePublished: '2026-09-21', url: null }],
  cards: { 'doc-a': { title: 'Grading Rules', url: null, authors: [], datePublished: '2026-09-21', topicTags: [], oneLiner: null } },
} as never;

const open = async () => { fireEvent.click(screen.getByRole('button', { name: /Source:/ })); };

beforeEach(() => { __resetFactSourceCacheForTests(); vi.clearAllMocks(); topicState.isDefault = false; });

describe('FactSourceCard under a topic whose index lacks fields (t/2775)', () => {
  it('null title, authors and address: the id with its note, the authors note, one sentence, no button', async () => {
    vi.mocked(api.getNodeSources).mockResolvedValue(nothing);
    render(<FactSourceCard nodeId="n1" docId="doc-a" period={null} />);
    await open();
    expect(await screen.findByText('Title not recorded')).toBeInTheDocument();
    expect(screen.getByText('Authors not recorded')).toBeInTheDocument();
    expect(screen.getByText('No title or link is recorded for this document in this topic.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Search for it|Open document/ })).toBeNull();
    expect(screen.queryByText(/could not be loaded/)).toBeNull();
    expect(document.querySelector('.fsc-title-id')).not.toBeNull(); // the id is set in mono
  });

  it('a title but no address and no authors: the authors note joined with date and type, Search for it and the stored-link note', async () => {
    vi.mocked(api.getNodeSources).mockResolvedValue(titleOnly);
    render(<FactSourceCard nodeId="n1" docId="doc-a" period={null} />);
    await open();
    expect(await screen.findByRole('button', { name: /Search for it/ })).toBeInTheDocument();
    expect(screen.getByText(/No link is stored for this document/)).toBeInTheDocument();
    expect(document.querySelector('.fsc-meta')?.textContent).toBe('Authors not recorded · 2026-09-21 · report');
    expect(screen.queryByText('Title not recorded')).toBeNull();
  });

  it('a failed load keeps its own message and says nothing is not recorded', async () => {
    vi.mocked(api.getNodeSources).mockRejectedValue(new Error('boom'));
    render(<FactSourceCard nodeId="n1" docId="some-slug" period={null} />);
    await open();
    expect(await screen.findByText('Details could not be loaded.')).toBeInTheDocument();
    expect(screen.queryByText('Title not recorded')).toBeNull();
    expect(screen.queryByText('Authors not recorded')).toBeNull();
  });

  it("the default topic's card is unchanged: no 'not recorded' wording", async () => {
    topicState.isDefault = true;
    vi.mocked(api.getNodeSources).mockResolvedValue(titleOnly);
    render(<FactSourceCard nodeId="n1" docId="doc-a" period={null} />);
    await open();
    expect(await screen.findByRole('button', { name: /Search for it/ })).toBeInTheDocument();
    expect(screen.queryByText(/not recorded/)).toBeNull();
  });
});
