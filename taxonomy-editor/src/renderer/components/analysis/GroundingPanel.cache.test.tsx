// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2020: the Grounding panel remounts on every section switch; the four files are fetched once, not on every mount.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { renderWithTopic as render } from '../../topic/testing';
import type { DebateSession } from '../../types/debate';
import { makeCountingTaxonomy, type CountingTaxonomy } from '../../bridge/__tests__/taxonomyCacheHarness';

const h = vi.hoisted(() => ({ load: (() => Promise.resolve(null)) as (pov: string, opts?: { fresh?: boolean }) => Promise<unknown> }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => null }));
vi.mock('@bridge', () => ({ api: { loadTaxonomyFile: (pov: string, opts?: { fresh?: boolean }) => h.load(pov, opts) } }));

const { GroundingPanel } = await import('./GroundingPanel');

const debate = { id: 'd1', transcript: [
  { id: 'e1', speaker: 'system', type: 'statement', taxonomy_refs: [{ node_id: 'acc-beliefs-001', relevance: 'because' }], metadata: {} },
] } as unknown as DebateSession;

let tax: CountingTaxonomy;
beforeEach(() => { tax = makeCountingTaxonomy(); h.load = tax.loadTaxonomyFile; });

describe('GroundingPanel through the shared taxonomy cache', () => {
  it('mount, unmount, mount again: four GETs in all, and the label resolves both times', async () => {
    const first = render(<GroundingPanel debate={debate} />);
    await waitFor(() => expect(screen.getByText('Growth belief')).toBeInTheDocument());
    expect(tax.total()).toBe(4);
    first.unmount();

    render(<GroundingPanel debate={debate} />);
    await waitFor(() => expect(screen.getByText('Growth belief')).toBeInTheDocument());
    expect(tax.total()).toBe(4);
  });
});
