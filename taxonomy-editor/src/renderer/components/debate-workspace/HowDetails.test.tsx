// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1812: How (details): the theory page with real anchors and public links; a Diagnostics item mounted on demand with its explanation link.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import type { DebateSession } from '@lib/debate/types';

vi.mock('@bridge', () => ({
  api: {
    loadTaxonomyFile: vi.fn().mockResolvedValue(null), loadPolicyRegistry: vi.fn().mockResolvedValue(null), loadEdges: vi.fn().mockResolvedValue(null),
    onReloadTaxonomy: vi.fn().mockReturnValue(() => {}), onDiagnosticsStateUpdate: vi.fn().mockReturnValue(() => {}), clipboardWriteText: vi.fn(),
  },
  isElectronMode: () => true,
}));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => null }));
vi.mock('../../utils/scrollWithin', () => ({ scrollWithin: vi.fn() }));

import HowDetails from './HowDetails';
import { scrollWithin } from '../../utils/scrollWithin';
import { DIAGNOSTICS_SECTIONS } from '../debate-diagnostics/diagnosticsRegistry';

const debate = {
  id: 'd', title: 'T', topic: { original: 'q', refined: null, final: 'q' }, phase: 'debate', active_povers: ['accelerationist'], source_type: 'topic',
  transcript: [{ id: 'S1', timestamp: '2026-01-01T00:00:00.000Z', type: 'statement', speaker: 'accelerationist', content: 'Go.', taxonomy_refs: [] }], context_summaries: [],
} as unknown as DebateSession;

afterEach(cleanup);

describe('HowDetails: the theory page', () => {
  it('renders the page with one real element per Diagnostics anchor, and no raw anchor text', async () => {
    const { container } = render(<HowDetails debate={debate} item="theory" at={null} onOpen={() => {}} onSelectEntry={() => {}} />);
    await waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Theory and Mechanisms' })).toBeTruthy());
    expect(container.querySelectorAll('section[id^="how-"]')).toHaveLength(19);
    expect([...container.querySelectorAll('section[id^="how-"]')].map(s => s.id.slice(4)).sort()).toEqual(DIAGNOSTICS_SECTIONS.map(s => s.id).sort());
    expect(container.textContent).not.toContain('<a id=');
  });
  it('rewrites repo-root links to GitHub and opens them in a new tab', () => {
    const { container } = render(<HowDetails debate={debate} item="theory" at={null} onOpen={() => {}} onSelectEntry={() => {}} />);
    const a = container.querySelector('a[href$="/docs/theory-of-success.md"]') as HTMLAnchorElement;
    expect(a.href).toBe('https://github.com/AI-Rosetta-Stone/ai-triad-research/blob/main/docs/theory-of-success.md');
    // t/2480: the shared DocLink: same label + arrow style everywhere; it opens through the bridge (system browser / new tab), not target=_blank.
    expect(a.hasAttribute('data-theory-link')).toBe(true);
    expect(a.rel).toBe('noopener noreferrer');
    expect(container.querySelectorAll('a[href]:not([href^="https://"])')).toHaveLength(0);
  });
  it('scrolls to the heading named by `at`', () => {
    vi.mocked(scrollWithin).mockClear();
    render(<HowDetails debate={debate} item="theory" at="gaps" onOpen={() => {}} onSelectEntry={() => {}} />);
    expect(vi.mocked(scrollWithin).mock.calls[0][0]).toBe(document.getElementById('how-gaps'));
  });
});

describe('HowDetails: a Diagnostics item', () => {
  it('mounts that item only, names it, and offers its explanation by name', async () => {
    const onOpen = vi.fn();
    const { container } = render(<HowDetails debate={debate} item="transcript" at={null} onOpen={onOpen} onSelectEntry={() => {}} />);
    expect(screen.getByRole('heading', { name: 'Transcript' })).toBeTruthy();
    expect(container.querySelector('.how-page')).toBeNull(); // the theory page is not mounted
    fireEvent.click(screen.getByRole('button', { name: 'How the Transcript works ›' }));
    expect(onOpen).toHaveBeenCalledWith('theory', 'transcript');
    await waitFor(() => expect(container.querySelector('.how-loading')).toBeNull());
  });
  it.each(DIAGNOSTICS_SECTIONS.map(s => [s.id, s.label] as const))('%s: renders its title and the explanation link without throwing', async (id, label) => {
    render(<HowDetails debate={debate} item={id} at={null} onOpen={() => {}} onSelectEntry={() => {}} />);
    expect(screen.getByRole('heading', { name: label })).toBeTruthy();
    expect(screen.getByRole('button', { name: `How the ${label} works ›` })).toBeTruthy();
    await waitFor(() => expect(document.querySelector('.how-loading')).toBeNull(), { timeout: 4000 });
  });
});
