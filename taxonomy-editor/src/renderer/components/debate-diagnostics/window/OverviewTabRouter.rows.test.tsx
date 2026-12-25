// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1850 (#6622): the Transcript rows are keyboard controls: Tab reaches a row, Enter or Space selects it.
import { useState } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { screen, fireEvent } from '@testing-library/react';
import { renderWithTopic as render } from '../../../topic/testing';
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
function mount(setSelectedEntry: (id: string | null) => void, setLocalOverride = noop, d: DebateSession = debate) {
  return render(
    <OverviewTabRouter
      debate={d} an={undefined} commitments={undefined} effectiveOverviewTab="transcript" selectedEntry={null}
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

describe('a debate-written row is named by its role (t/2463)', () => {
  it('a system synthesis row reads Rapporteur in its name and text, never System', () => {
    const d = { ...debate, transcript: [{ id: 'y1', timestamp: T, type: 'synthesis', speaker: 'system', content: 'Summary text', taxonomy_refs: [] }, debate.transcript[0]] } as unknown as DebateSession;
    const { container } = mount(vi.fn(), noop, d);
    expect(screen.getByRole('button', { name: 'S1, Rapporteur, open details' })).toBeTruthy();
    expect(container.querySelector('.ovr-stmt-content strong')?.textContent).toBe('Rapporteur');
    expect(container.textContent).not.toContain('System');
  });
});

describe('the speaker filter chips follow the roles (Design p/86#45)', () => {
  const mixed = {
    ...debate,
    transcript: [
      { id: 'a1', timestamp: T, type: 'opening', speaker: 'safetyist', content: 'Open', taxonomy_refs: [] },
      { id: 'a2', timestamp: T, type: 'system', speaker: 'system', content: 'Round starts', taxonomy_refs: [] },
      { id: 'a3', timestamp: T, type: 'fact-check', speaker: 'system', content: 'Checked', taxonomy_refs: [] },
      { id: 'a4', timestamp: T, type: 'synthesis', speaker: 'system', content: 'Summary', taxonomy_refs: [] },
      { id: 'a5', timestamp: T, type: 'concluding', speaker: 'system', content: 'Final', taxonomy_refs: [] },
    ],
  } as unknown as DebateSession;
  const chips = (c: HTMLElement) => [...c.querySelectorAll('.ovr-filter-btn')].map(b => b.textContent);
  const rowNames = () => screen.getAllByRole('button', { name: /open details$/ }).map(r => r.getAttribute('aria-label')!.split(', ')[1]);

  it('one chip per role in first-appearance order, debater chips unchanged, counts per chip', () => {
    const { container } = mount(vi.fn(), noop, mixed);
    expect(chips(container)).toEqual(['All (1 stmts / 5)', 'Safetyist (1)', 'Moderator (1)', 'Fact-checker (1)', 'Rapporteur (2)']);
  });

  it('clicking a chip shows only rows that carry that name, and clicking it again clears it', () => {
    const Stateful = () => {
      const [filter, setFilter] = useState<string | null>(null);
      return (
        <OverviewTabRouter
          debate={mixed} an={undefined} commitments={undefined} effectiveOverviewTab="transcript" selectedEntry={null}
          setSelectedEntry={vi.fn()} setOverviewTab={noop} setLocalOverride={noop} focusedNodeId={null} setFocusedNodeId={noop}
          anFilterMode="all" anFilterNodeId="" setAnFilterMode={noop} setAnFilterNodeId={noop} handleUpdateSubScore={noop}
          transcriptSpeakerFilter={filter} setTranscriptSpeakerFilter={setFilter} perTurnUtilities={[]} nodeLabels={new Map()} searchQuery="" hideNoDiagnosticsNote
        />
      );
    };
    const { container } = render(<Stateful />);
    const chip = (name: RegExp) => [...container.querySelectorAll<HTMLElement>('.ovr-filter-btn')].find(b => name.test(b.textContent ?? ''))!;
    fireEvent.click(chip(/^Rapporteur/));
    expect(rowNames()).toEqual(['Rapporteur', 'Rapporteur']);
    fireEvent.click(chip(/^Fact-checker/));
    expect(rowNames()).toEqual(['Fact-checker']);
    fireEvent.click(chip(/^Moderator/));
    expect(rowNames()).toEqual(['Moderator']);
    fireEvent.click(chip(/^Safetyist/));
    expect(rowNames()).toEqual(['Safetyist']);
    fireEvent.click(chip(/^Safetyist/));
    expect(rowNames()).toHaveLength(5);
  });
});

describe('row description and key handling', () => {
  const withMod = {
    ...debate,
    transcript: [
      { ...debate.transcript[0], metadata: { moderator_trace: { selected: 'accelerationist', focus_point: 'FOCUSPT' } } },
      debate.transcript[1],
    ],
  } as unknown as DebateSession;

  it('describedby is "excerptId modId" with a moderator trace and only the excerpt id without one; every id exists', () => {
    mount(vi.fn(), noop, withMod);
    const [r1, r2] = screen.getAllByRole('button', { name: /open details$/ });
    const ids1 = r1.getAttribute('aria-describedby')!.split(' ');
    expect(ids1).toHaveLength(2);
    expect(ids1[0]).toMatch(/-excerpt$/);
    expect(ids1[1]).toMatch(/-mod$/);
    for (const id of ids1) expect(document.getElementById(id)).not.toBeNull();
    expect(document.getElementById(ids1[1])!.textContent).toContain('FOCUSPT');
    const ids2 = r2.getAttribute('aria-describedby')!.split(' ');
    expect(ids2).toHaveLength(1);
    expect(ids2[0]).toMatch(/-excerpt$/);
    expect(document.getElementById(ids2[0])).not.toBeNull();
  });

  it('Enter and Space on the row are default-prevented; a key inside a nested control is left alone', () => {
    const select = vi.fn();
    mount(select, noop, withMod);
    const row = screen.getAllByRole('button', { name: /open details$/ })[0];
    expect(fireEvent.keyDown(row, { key: 'Enter' })).toBe(false);
    expect(fireEvent.keyDown(row, { key: ' ' })).toBe(false);
    expect(select).toHaveBeenCalledTimes(2);
    const nested = row.querySelector('.ovr-mod-row')!;
    expect(fireEvent.keyDown(nested, { key: 'Enter' })).toBe(true);
    expect(select).toHaveBeenCalledTimes(2);
    expect(fireEvent.keyDown(row, { key: 'a' })).toBe(true);
  });
});
