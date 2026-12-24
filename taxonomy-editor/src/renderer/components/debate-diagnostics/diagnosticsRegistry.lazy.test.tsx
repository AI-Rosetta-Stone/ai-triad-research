// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1829: importing the registry pulls in no section code; a section's code loads when it first mounts.
import { describe, it, expect, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWithTopic as render } from '../../topic/testing';
import { BUILTIN_AI_CONTEXT as TOPIC } from '@lib/topic/browser';
import type { DebateSession } from '../../types/debate';

const loaded = vi.hoisted(() => ({ router: false, body: false }));
vi.mock('./window/OverviewTabRouter', () => {
  loaded.router = true;
  return { OverviewTabRouter: () => <p>router body</p> };
});
vi.mock('./diagnosticsSectionBody', async (orig) => {
  loaded.body = true;
  return orig();
});
vi.mock('@bridge', () => ({ api: { loadTaxonomyFile: vi.fn().mockResolvedValue(null) }, isElectronMode: () => true }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => null }));

const debate = {
  id: 'd', title: 'T', created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z', phase: 'debate',
  topic: { original: 'q', refined: null, final: 'q' },
  transcript: [{ id: 'S1', timestamp: '2026-01-01T00:00:00.000Z', type: 'statement', speaker: 'accelerationist', content: 'x', taxonomy_refs: [] }],
  context_summaries: [],
} as unknown as DebateSession;

describe('registry loads section code on demand', () => {
  it('imports no section module until a Component mounts, then loads the chunk once', async () => {
    const reg = await import('./diagnosticsRegistry');
    expect(reg.DIAGNOSTICS_SECTIONS.length).toBe(19);
    expect(reg.visibleDiagnosticsSections(debate, { hosted: true, topic: TOPIC }).length).toBeGreaterThan(0);
    expect(loaded.router).toBe(false);
    expect(loaded.body).toBe(false);

    const def = reg.getDiagnosticsSection('transcript');
    render(<def.Component debate={debate} host="workspace" />);
    expect(screen.getByText(/Loading Transcript/)).toBeTruthy(); // Suspense fallback while the chunk loads
    expect(await screen.findByText('router body', {}, { timeout: 10000 })).toBeTruthy();
    expect(loaded.body).toBe(true);
    expect(loaded.router).toBe(true);
  });
});
