// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1850 (#6622): the Transcript rows are keyboard controls: Tab reaches a row, Enter or Space selects it.
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { DebateSession } from '../../../types/debate';
import { OverviewTabRouter } from './OverviewTabRouter';

vi.mock('@bridge', () => ({ api: { loadTaxonomyFile: vi.fn().mockResolvedValue(null), clipboardWriteText: vi.fn() }, isElectronMode: () => true }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => null }));

const T = '2026-01-01T00:00:00.000Z';
const debate = {
  id: 'd1', title: 'T', created_at: T, updated_at: T, phase: 'debate', topic: { original: 'q', refined: null, final: 'q' },
  transcript: [
    { id: 'e1', timestamp: T, type: 'statement', speaker: 'accelerationist', content: 'Move fast.', taxonomy_refs: [] },
    { id: 'e2', timestamp: T, type: 'statement', speaker: 'safetyist', content: 'Slow down.', taxonomy_refs: [] },
  ],
  context_summaries: [],
} as unknown as DebateSession;

const noop = () => {};
function mount(setSelectedEntry: (id: string | null) => void, setLocalOverride = noop) {
  return render(
    <OverviewTabRouter
      debate={debate} an={undefined} commitments={undefined} effectiveOverviewTab="transcript" selectedEntry={null}
      setSelectedEntry={setSelectedEntry} setOverviewTab={noop} setLocalOverride={setLocalOverride} focusedNodeId={null} setFocusedNodeId={noop}
      anFilterMode="all" anFilterNodeId="" setAnFilterMode={noop} setAnFilterNodeId={noop} handleUpdateSubScore={noop}
      transcriptSpeakerFilter={null} setTranscriptSpeakerFilter={noop} perTurnUtilities={[]} nodeLabels={new Map()} searchQuery="" hideNoDiagnosticsNote
    />,
  );
}

async function tabTo(user: ReturnType<typeof userEvent.setup>, name: string) {
  for (let i = 0; i < 12; i++) {
    await user.tab();
    if (document.activeElement?.getAttribute('aria-label') === name) return document.activeElement as HTMLElement;
  }
  throw new Error(`Tab never reached "${name}"`);
}

describe('Transcript rows are keyboard controls', () => {
  it('each row is a button with an accessible name like "S2, Safetyist, open details"', () => {
    mount(vi.fn());
    const rows = screen.getAllByRole('button', { name: /open details$/ });
    expect(rows.map(r => r.getAttribute('aria-label'))).toEqual(['S1, Accelerationist, open details', 'S2, Safetyist, open details']);
    for (const r of rows) expect(r.getAttribute('tabindex')).toBe('0');
  });

  it('each row is described by its excerpt, so a screen reader hears more than the name', () => {
    mount(vi.fn());
    for (const r of screen.getAllByRole('button', { name: /open details$/ })) {
      const ids = (r.getAttribute('aria-describedby') ?? '').split(' ').filter(Boolean);
      expect(ids.length).toBeGreaterThan(0);
      const text = ids.map(id => document.getElementById(id)?.textContent ?? '').join(' ');
      expect(text.length).toBeGreaterThan(0);
      expect(r.textContent).toContain(text.slice(0, 10));
    }
  });

  it('Tab reaches a row and Enter selects it', async () => {
    const select = vi.fn(); const override = vi.fn();
    const user = userEvent.setup();
    mount(select, override);
    const row = await tabTo(user, 'S2, Safetyist, open details');
    expect(row.getAttribute('role')).toBe('button');
    await user.keyboard('{Enter}');
    expect(select).toHaveBeenLastCalledWith('e2');
    expect(override).toHaveBeenCalledWith(true);
  });

  it('Space selects it too, and a click still does', async () => {
    const select = vi.fn();
    const user = userEvent.setup();
    mount(select);
    await tabTo(user, 'S1, Accelerationist, open details');
    await user.keyboard(' ');
    expect(select).toHaveBeenLastCalledWith('e1');
    await user.click(screen.getByRole('button', { name: 'S2, Safetyist, open details' }));
    expect(select).toHaveBeenLastCalledWith('e2');
    expect(select).toHaveBeenCalledTimes(2);
  });
});
