import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent } from '@testing-library/react';
import { renderWithTopic as render } from '../../topic/testing';
import { useDebateStore } from '../../hooks/useDebateStore';
import { NextRoundsSection } from './NextRoundsSection';
import { usePreferencesStore } from '../../store/preferencesStore';

const togglePover = vi.fn(async () => {});
function setup(active: string[], extra: Record<string, unknown> = {}) {
  useDebateStore.setState({
    activeDebate: { active_povers: active, transcript: [{ speaker: 'safetyist', type: 'statement' }] } as never,
    togglePover: togglePover as never,
    debateGenerating: false,
    communityReadOnly: false,
    ...extra,
  } as never);
}

describe('NextRoundsSection (t/1378)', () => {
  beforeEach(() => { togglePover.mockClear(); usePreferencesStore.setState({ viewMode: 'advanced' }); });

  it('one checkbox per camp, checked when taking part; a camp sitting out is marked', () => {
    setup(['accelerationist', 'safetyist']);
    render(<NextRoundsSection />);
    expect(screen.getByRole('group', { name: 'Next rounds: who takes part' })).toBeTruthy();
    const boxes = screen.getAllByRole('checkbox') as HTMLInputElement[];
    expect(boxes.map(b => b.checked)).toEqual([true, true, false]);
    expect(screen.getByText('sitting out')).toBeTruthy();
  });

  it('toggling a camp calls togglePover with its id', () => {
    setup(['accelerationist', 'safetyist']);
    render(<NextRoundsSection />);
    fireEvent.click(screen.getByRole('checkbox', { name: /Skeptic/ }));
    expect(togglePover).toHaveBeenCalledWith('skeptic');
  });

  it('the last remaining camp cannot be unchecked', () => {
    setup(['safetyist']);
    render(<NextRoundsSection />);
    expect(screen.getByRole('checkbox', { name: /Safetyist/ }).getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(screen.getByRole('checkbox', { name: /Safetyist/ }));
    expect(togglePover).not.toHaveBeenCalled();
    expect(screen.getByText(/required: at least one camp must take part/)).toBeTruthy();
    expect((screen.getByRole('checkbox', { name: /Skeptic/ }) as HTMLInputElement).disabled).toBe(false);
  });

  it('is disabled while a round generates, and absent on a community debate', () => {
    setup(['accelerationist', 'safetyist'], { debateGenerating: true });
    const { unmount } = render(<NextRoundsSection />);
    expect(screen.getAllByRole('checkbox').every(b => b.matches(':disabled'))).toBe(true);
    unmount();
    setup(['accelerationist', 'safetyist'], { communityReadOnly: true });
    render(<NextRoundsSection />);
    expect(screen.queryByRole('group')).toBeNull();
  });

  it('Simple view: a read-out with the sitting-out marker and no checkbox', () => {
    usePreferencesStore.setState({ viewMode: 'simple' });
    setup(['accelerationist', 'safetyist']);
    render(<NextRoundsSection />);
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
    expect(screen.getByText('Skeptic')).toBeTruthy();
    expect(screen.getByText('sitting out')).toBeTruthy();
  });
});
