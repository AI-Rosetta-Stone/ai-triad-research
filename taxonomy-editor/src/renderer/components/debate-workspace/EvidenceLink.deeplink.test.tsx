// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3262: a direct ?view=evidence link is kept while the debate loads, and falls back only once a loaded debate has no evidence.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, renderHook } from '@testing-library/react';
import { navHistory } from '../../navigation';
import { evidenceAvailability, useEvidenceState } from './EvidenceContext';
import { useDebateView } from './useDebateView';
import { resetCommunityDiagnosticsCache } from '../debate-diagnostics/community/useCommunityDiagnostics';

vi.mock('@bridge', () => ({ api: { loadCommunityDebateDiagnostics: vi.fn().mockResolvedValue({ published: true, file: { diagnostics: { entries: {}, overview: {} } } }) } }));

const KEY = 'debate:d1';
const transcript = [{ id: 'a', speaker: 'sentinel' }];
const published = { id: 'd1', community_metadata: {}, diagnostics_status: 'published', transcript };
const own = { id: 'd1', transcript };

function useLink(debate: object | null) {
  const evidence = evidenceAvailability(debate as never, useEvidenceState(debate as never));
  return useDebateView(debate ? 'd1' : '', true, true, evidence.available);
}

beforeEach(() => {
  cleanup();
  resetCommunityDiagnosticsCache();
  navHistory.push({ path: '/', placeKey: 'rosetta-stone', label: 'Rosetta Stone' });
  navHistory.push({ path: '/debate/d1?community=1&view=evidence', placeKey: KEY, label: 'Debate' });
});

describe('a direct link to the Evidence view', () => {
  it('is kept while the debate has not loaded, then stays for a published copy', () => {
    const { result, rerender } = renderHook(({ d }) => useLink(d), { initialProps: { d: null as object | null } });
    expect(result.current.view).toBe('evidence');
    rerender({ d: published });
    expect(result.current.view).toBe('evidence');
    expect(navHistory.current()?.path).toContain('view=evidence');
  });

  it('falls back to the Report once an own debate with no evidence has loaded', () => {
    const { result, rerender } = renderHook(({ d }) => useLink(d), { initialProps: { d: null as object | null } });
    rerender({ d: own });
    expect(result.current.view).toBe('report');
  });

  it('the availability is unknown (true) with no debate and false for a loaded debate without evidence', () => {
    const state = { evidence: { total: 0 }, published: false } as never;
    expect(evidenceAvailability(null, state).available).toBe(true);
    expect(evidenceAvailability(own as never, state).available).toBe(false);
  });
});
