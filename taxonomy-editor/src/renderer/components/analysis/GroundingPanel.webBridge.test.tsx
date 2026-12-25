// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1999: the Grounding table through the REAL web bridge (taxonomyVersions + fetch), not a stubbed `api`, with
// files shaped like GET /api/taxonomy/:pov returns them. Pins that labels resolve end to end for published-format ids,
// including ids from three different files, and that a load that never answers leaves raw ids (no throw).

import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { renderWithTopic as render } from '../../topic/testing';
import type { DebateSession } from '../../types/debate';

vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: () => {}, intern: (x: unknown) => x }) }));
vi.mock('@bridge', async () => await import('../../bridge/web-bridge'));

const FILES: Record<string, unknown> = {
  accelerationist: { nodes: [{ id: 'acc-beliefs-001', label: 'Acc belief' }] },
  safetyist: { nodes: [{ id: 'saf-desires-001', label: "Humanity's Survival Above All Else" }] },
  skeptic: { nodes: [{ id: 'skp-beliefs-249', label: 'Bootlegger and Baptist Regulatory Strategy' }] },
  situations: { nodes: [{ id: 'sit-177', label: 'Allocation of Legal Liability in Multi-Tiered AI Lifecycles' }] },
};

const { GroundingPanel } = await import('./GroundingPanel');
const { __resetTaxonomyReadCacheForTests } = await import('../../bridge/web-bridge');

const debate = (...ids: string[]) => ({
  id: 'd1',
  transcript: [{ id: 'e1', speaker: 'system', type: 'statement', taxonomy_refs: ids.map((node_id) => ({ node_id })), metadata: {} }],
}) as unknown as DebateSession;

describe('GroundingPanel through the web bridge (t/1999)', () => {
  // t/2097: the web bridge keeps a shared read cache for the life of the module; start each test as a fresh page load, whatever the order.
  beforeEach(() => { __resetTaxonomyReadCacheForTests(); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('shows raw ids, without throwing, when every taxonomy request fails', async () => {
    vi.stubGlobal('fetch', async () => new Response('no', { status: 403 }));
    render(<GroundingPanel debate={debate('saf-desires-001')} />);
    expect(screen.getAllByText('saf-desires-001').length).toBeGreaterThan(0);
    await new Promise((r) => setTimeout(r, 300));
    expect(screen.queryByText("Humanity's Survival Above All Else")).toBeNull();
  });

  it('labels ids from all four taxonomy files', async () => {
    vi.stubGlobal('fetch', async (url: string) => {
      const pov = String(url).match(/\/api\/taxonomy\/([a-z]+)/)?.[1] ?? '';
      return pov in FILES
        ? new Response(JSON.stringify(FILES[pov]), { status: 200, headers: { 'Content-Type': 'application/json', ETag: '"v"' } })
        : new Response('{}', { status: 404 });
    });
    render(<GroundingPanel debate={debate('acc-beliefs-001', 'saf-desires-001', 'skp-beliefs-249', 'sit-177')} />);
    await waitFor(() => expect(screen.getByText('Bootlegger and Baptist Regulatory Strategy')).toBeInTheDocument());
    for (const label of ['Acc belief', "Humanity's Survival Above All Else", 'Allocation of Legal Liability in Multi-Tiered AI Lifecycles']) {
      expect(screen.getByText(label)).toBeInTheDocument();
    }
  });
});
