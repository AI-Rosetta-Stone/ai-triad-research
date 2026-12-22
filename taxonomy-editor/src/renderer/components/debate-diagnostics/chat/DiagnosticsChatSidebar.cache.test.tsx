// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2020: the diagnostics chat sidebar reads the camp taxonomy files (the three POVs, one GET each) through the shared cache; reopening it costs none.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { waitFor } from '@testing-library/react';
import { renderWithTopic as render } from '../../../topic/testing';
import type { DebateSession } from '../../../types/debate';
import { makeCountingTaxonomy, type CountingTaxonomy } from '../../../bridge/__tests__/taxonomyCacheHarness';

const h = vi.hoisted(() => ({ load: (() => Promise.resolve(null)) as (pov: string, opts?: { fresh?: boolean }) => Promise<unknown> }));

vi.mock('react-markdown', () => ({ default: ({ children }: { children: string }) => <div data-testid="markdown">{children}</div> }));
vi.mock('remark-gfm', () => ({ default: {} }));
vi.mock('@bridge', () => ({
  api: {
    loadTaxonomyFile: (pov: string, opts?: { fresh?: boolean }) => h.load(pov, opts),
    hasApiKey: vi.fn().mockResolvedValue(false),
    startChatStream: vi.fn().mockResolvedValue(''),
    onChatStreamChunk: vi.fn().mockReturnValue(() => {}),
  },
  isElectronMode: () => true,
}));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => null }));
vi.mock('@lib/ai-client/defaults', () => ({ DEFAULT_MODEL: 'test-model' }));
vi.mock('../../../hooks/useTaxonomyStore', () => ({ getStoredModel: () => 'test-model', backendForModel: () => 'gemini' }));
vi.mock('@lib/debate/soul-docs/accelerationist.soul.json', () => ({ default: { label: 'Accelerationist', pov: 'accelerationist' } }));
vi.mock('@lib/debate/soul-docs/safetyist.soul.json', () => ({ default: { label: 'Safetyist', pov: 'safetyist' } }));
vi.mock('@lib/debate/soul-docs/skeptic.soul.json', () => ({ default: { label: 'Skeptic', pov: 'skeptic' } }));
vi.mock('@lib/debate/types', async (importOriginal) => {
  const original = await importOriginal<typeof import('@lib/debate/types')>();
  return { ...original, POVER_INFO: {
    accelerationist: { label: 'Accelerationist', pov: 'accelerationist' },
    safetyist: { label: 'Safetyist', pov: 'safetyist' },
    skeptic: { label: 'Skeptic', pov: 'skeptic' },
  } };
});

const { DiagnosticsChatSidebar } = await import('./DiagnosticsChatSidebar');

const debate = {
  id: 'debate-1', title: 'T', created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z', phase: 'debate',
  topic: { original: 'AI', refined: null, final: 'AI' }, source_type: 'topic', source_ref: '', source_content: '',
  active_povers: ['accelerationist', 'safetyist', 'skeptic'], user_is_pover: false,
  transcript: [{ id: 'S1', timestamp: '2026-01-01T00:00:00.000Z', type: 'statement', speaker: 'accelerationist', content: 'x', taxonomy_refs: [] }],
  context_summaries: [],
} as unknown as DebateSession;
const props = { debate, selectedEntry: null, currentTab: 'details', onNavigate: vi.fn(), embedded: true };

let tax: CountingTaxonomy;
beforeEach(() => {
  tax = makeCountingTaxonomy(); h.load = tax.loadTaxonomyFile;
  sessionStorage.clear();
  window.HTMLElement.prototype.scrollIntoView = vi.fn();
});

describe('DiagnosticsChatSidebar through the shared taxonomy cache', () => {
  it('mounting it twice costs one GET per camp file, and none for the situations file it does not read', async () => {
    const first = render(<DiagnosticsChatSidebar {...props} />);
    await waitFor(() => expect(tax.total()).toBe(3));
    first.unmount();
    render(<DiagnosticsChatSidebar {...props} />);
    await new Promise(r => setTimeout(r, 30));
    expect(tax.total()).toBe(3);
    expect(tax.gets('accelerationist')).toBe(1);
    expect(tax.gets('safetyist')).toBe(1);
    expect(tax.gets('skeptic')).toBe(1);
    expect(tax.gets('situations')).toBe(0);
  });
});
