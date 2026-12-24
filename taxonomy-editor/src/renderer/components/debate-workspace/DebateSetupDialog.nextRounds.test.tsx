// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1378 (Quality, #6136): the Setup dialog carries the 'Next rounds' control in the Advanced view, and the control sits on the real
// store: unchecking a camp when 2+ take part, and the locked sole remaining camp.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent } from '@testing-library/react';
import { renderWithTopic as render } from '../../topic/testing';

vi.mock('@bridge', () => ({ api: { clipboardWriteText: vi.fn(), openExternal: vi.fn() } }));
vi.mock('../debate/DebateSourceViewer', () => ({ DebateSourceViewer: () => null }));

import { DebateSetupDialog } from './DebateSetupDialog';
import { useDebateStore } from '../../hooks/useDebateStore';
import { usePreferencesStore } from '../../store/preferencesStore';

const debate = (active: string[]) => ({
  id: 'dbt-1', phase: 'closed', created_at: '2026-12-01T19:36:00.000Z', audience: 'general_public',
  topic: { original: 'T', final: 'T', refined: null }, source_type: 'topic', source_ref: '', source_content: '',
  debate_model: 'm', exclude_greatest_hits: false, active_povers: active, transcript: [],
});
const togglePover = vi.fn(async () => {});
function open(active: string[]) {
  const d = debate(active) as never;
  useDebateStore.setState({ activeDebate: d, togglePover: togglePover as never, debateGenerating: false, communityReadOnly: false } as never);
  return render(<DebateSetupDialog activeDebate={d} title="Debate Setup" onClose={vi.fn()} />);
}

describe('Setup dialog: Next rounds (t/1378)', () => {
  beforeEach(() => { togglePover.mockClear(); usePreferencesStore.setState({ viewMode: 'advanced' }); });

  it('Advanced view: the dialog has the Next rounds control', () => {
    open(['accelerationist', 'safetyist', 'skeptic']);
    expect(screen.getByRole('group', { name: 'Next rounds: who takes part' })).toBeTruthy();
    expect(screen.getAllByRole('checkbox')).toHaveLength(3);
  });

  it('with 2+ camps taking part, a box can be unchecked: it is enabled and calls togglePover', () => {
    open(['accelerationist', 'safetyist']);
    const acc = screen.getByRole('checkbox', { name: /Accelerationist/ }) as HTMLInputElement;
    expect(acc.checked).toBe(true);
    expect(acc.matches(':disabled')).toBe(false);
    expect(acc.getAttribute('aria-disabled')).toBeNull();
    fireEvent.click(acc);
    expect(togglePover).toHaveBeenCalledWith('accelerationist');
  });

  it('with one camp left its box is aria-disabled (not disabled, so it keeps full contrast), says why, and does nothing', () => {
    open(['safetyist']);
    const saf = screen.getByRole('checkbox', { name: /Safetyist/ }) as HTMLInputElement;
    expect(saf.getAttribute('aria-disabled')).toBe('true');
    expect(saf.matches(':disabled')).toBe(false);
    expect(screen.getByText(/required: at least one camp must take part/)).toBeTruthy();
    fireEvent.click(saf);
    expect(togglePover).not.toHaveBeenCalled();
  });
});
