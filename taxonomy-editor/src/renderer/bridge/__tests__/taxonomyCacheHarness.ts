// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2020: a REAL createTaxonomyVersions over a counting fetch, so a consumer test can say how many GETs a user action cost, per file.
import { vi } from 'vitest';
import { createTaxonomyVersions, type TaxonomyVersions } from '../taxonomyVersions';

export const POVS = ['accelerationist', 'safetyist', 'skeptic', 'situations'] as const;

export interface CountingTaxonomy {
  versions: TaxonomyVersions;
  fetchMock: ReturnType<typeof vi.fn>;
  /** GET count for one POV's file. */
  gets: (pov: string) => number;
  /** GET count over every file. */
  total: () => number;
  /** The loadTaxonomyFile the mocked bridge exposes: (pov, opts) routed to the real cache. */
  loadTaxonomyFile: (pov: string, opts?: { fresh?: boolean }) => Promise<unknown>;
}

const NODES: Record<string, Array<Record<string, unknown>>> = {
  accelerationist: [{ id: 'acc-beliefs-001', label: 'Growth belief', category: 'Beliefs', description: 'Growth.', graph_attributes: { debate_tested: { tier: 'tested' } } }],
  safetyist: [{ id: 'saf-desires-001', label: 'Safety desire', category: 'Desires', description: 'Safe.' }],
  skeptic: [{ id: 'skp-intentions-001', label: 'Skeptic intention', category: 'Intentions', description: 'Doubt.' }],
  situations: [{ id: 'sit-001', label: 'A situation', category: 'Situations', description: 'Context.' }],
};

export function makeCountingTaxonomy(): CountingTaxonomy {
  const fetchMock = vi.fn(async (path: string, init: RequestInit) => {
    const pov = decodeURIComponent(path.replace('/api/taxonomy/', ''));
    void init;
    return {
      ok: true, status: 200,
      headers: { get: (name: string) => (name.toLowerCase() === 'etag' ? `"${pov}-1"` : name.toLowerCase() === 'content-type' ? 'application/json' : null) },
      json: async () => ({ pov, nodes: NODES[pov] ?? [] }),
      text: async () => '',
    } as unknown as Response;
  });
  const versions = createTaxonomyVersions(fetchMock as never);
  const getsOf = (pov: string) => fetchMock.mock.calls.filter(c => c[0] === `/api/taxonomy/${pov}` && (c[1] as RequestInit).method === 'GET').length;
  return {
    versions,
    fetchMock,
    gets: getsOf,
    total: () => POVS.reduce((n, p) => n + getsOf(p), 0),
    loadTaxonomyFile: (pov, opts) => versions.load(pov, opts),
  };
}
