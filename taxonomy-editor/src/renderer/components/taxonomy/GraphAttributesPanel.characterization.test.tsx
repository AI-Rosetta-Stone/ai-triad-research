// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1878 characterization: pins GraphAttributesPanel's render + interaction sequences BEFORE the CC refactor
// (open/close, assumptions editing, BDI cells per category, policy picker/edit/remove, edge lookup, context menu).

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, cleanup, within } from '@testing-library/react';
import { renderWithTopic as render } from '../../topic/testing';
import { GraphAttributesPanel } from './GraphAttributesPanel';
import { usePreferencesStore } from '../../store/preferencesStore';
import type { GraphAttributes } from '@lib/debate/taxonomyTypes';
import { FALLACY_CATALOG } from '../../data/fallacyInfo';

const openExternal = vi.fn().mockResolvedValue(undefined);
vi.mock('@bridge', () => ({ api: { openExternal: (...args: unknown[]) => openExternal(...args) } }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => null }));
const mockStore = vi.hoisted(() => vi.fn());
vi.mock('../../hooks/useTaxonomyStore', () => ({ useTaxonomyStore: () => mockStore() }));

const REGISTRY = [
  { id: 'pol-001', action: 'Alpha action', member_count: 3, source_povs: ['accelerationist', 'safetyist'] },
  { id: 'pol-002', action: 'Beta action', member_count: 1, source_povs: ['skeptic'] },
  { id: 'pol-003', action: 'Gamma thing', member_count: 2, source_povs: ['safetyist'] },
];
const EDGES = { edges: [
  { source: 'pol-001', target: 'pol-002', type: 'CONTRADICTS' },
  { source: 'acc-B-001', target: 'pol-001', type: 'COMPLEMENTS' },
  { source: 'pol-001', target: 'zzz-unknown', type: 'TENSION_WITH' },
  { source: 'acc-B-001', target: 'acc-B-002', type: 'CONTRADICTS' },
] };

beforeEach(() => {
  cleanup();
  openExternal.mockClear();
  usePreferencesStore.setState({ viewMode: 'advanced' });
  mockStore.mockReturnValue({ policyRegistry: REGISTRY, edgesFile: EDGES });
});

const pa = (id: string, action: string, framing = '') => ({ policy_id: id, action, framing });

describe('open/close', () => {
  it('starts closed with a toggle; the toggle opens and closes the grid', () => {
    const { container } = render(<GraphAttributesPanel attrs={{}} />);
    expect(container.querySelector('.ga-grid-3col')).toBeNull();
    const toggle = screen.getByRole('button', { name: /graph attributes/i });
    fireEvent.click(toggle);
    expect(container.querySelector('.ga-grid-3col')).not.toBeNull();
    expect(container.querySelector('.ga-chevron-open')).not.toBeNull();
    fireEvent.click(toggle);
    expect(container.querySelector('.ga-grid-3col')).toBeNull();
  });
  it('defaultOpen renders the grid and no toggle', () => {
    const { container } = render(<GraphAttributesPanel attrs={{}} defaultOpen />);
    expect(container.querySelector('.ga-grid-3col')).not.toBeNull();
    expect(container.querySelector('.ga-toggle')).toBeNull();
  });
});

describe('plain cells', () => {
  it('shows em-dash placeholders for empty attrs and no policy/fallacy sections', () => {
    const { container } = render(<GraphAttributesPanel attrs={{}} defaultOpen />);
    expect(container.querySelectorAll('.ga-empty').length).toBe(6); // assumptions, epistemic, rhetorical, audience, register, policy summary
    expect(container.querySelector('.ga-cell-full')).toBeNull();
    expect(container.querySelector('.ga-fallacy-list')).toBeNull();
  });
  it('renders badges: rhetorical split on comma, audience sorted, epistemic, scope, falsifiability meter, register', () => {
    const attrs: GraphAttributes = {
      epistemic_type: 'empirical_claim', node_scope: 'claim', falsifiability: 'high',
      rhetorical_strategy: 'framing, appeal_to_authority', audience: 'zebras, apes ,monkeys', emotional_register: 'urgent',
    } as GraphAttributes;
    const { container } = render(<GraphAttributesPanel attrs={attrs} defaultOpen />);
    const texts = [...container.querySelectorAll('.ga-badge')].map(b => b.textContent);
    expect(texts).toEqual(['empirical claim', 'claim', 'framing', 'appeal to authority', 'apes', 'monkeys', 'zebras', 'urgent']);
    expect(container.querySelector('.ga-meter-label')!.textContent).toBe('High');
    expect(container.querySelectorAll('.ga-meter-filled').length).toBe(5);
  });
  it('badge click reports field/value; meter click too; clickable class set', () => {
    const onBadgeClick = vi.fn();
    const { container } = render(<GraphAttributesPanel attrs={{ audience: 'devs', falsifiability: 'low' } as GraphAttributes} defaultOpen onBadgeClick={onBadgeClick} />);
    fireEvent.click(screen.getByText('devs'));
    expect(onBadgeClick).toHaveBeenLastCalledWith('audience', 'devs');
    fireEvent.click(container.querySelector('.ga-meter-clickable')!);
    expect(onBadgeClick).toHaveBeenLastCalledWith('falsifiability', 'low');
    expect(container.querySelector('.ga-badge-clickable')).not.toBeNull();
  });
  it('fallacies: label from catalog/fallback, tier text, missing tier, confidence, About opens the wiki', () => {
    const attrs = { possible_fallacies: [
      { fallacy: 'ad_hominem', confidence: 'likely', explanation: 'attacks person', type: 'informal' },
      { fallacy: 'totally_unknown_thing', confidence: 'possible', explanation: 'x' },
    ] } as unknown as GraphAttributes;
    const { container } = render(<GraphAttributesPanel attrs={attrs} defaultOpen />);
    const items = container.querySelectorAll('.ga-fallacy-item');
    expect(items.length).toBe(2);
    expect(items[1].querySelector('.ga-fallacy-badge')!.textContent!.trim()).toBe('totally unknown thing');
    expect(items[1].querySelector('.ga-fallacy-type-missing')!.textContent!.trim()).toBe('no tier');
    expect(items[1].querySelector('.ga-fallacy-about')).toBeNull();
    expect(items[1].querySelector('.ga-fallacy-details')).toBeNull();
    expect(items[0].querySelector('.ga-fallacy-type')!.textContent!.trim()).toBe('informal');
    const about = items[0].querySelector('.ga-fallacy-about');
    if (about) { fireEvent.click(about); expect(openExternal).toHaveBeenCalledTimes(1); expect(items[0].querySelector('.ga-fallacy-details')).not.toBeNull(); }
  });
});

describe('weighted BDI cells by node category', () => {
  it('Beliefs → confidence slider (default 0.5) with anchor + evidential note + history; edits report', () => {
    const onUpdateWeightedBdi = vi.fn();
    const { container } = render(<GraphAttributesPanel attrs={{}} defaultOpen nodeCategory="Beliefs" doctrinallyAnchored evidentialConfidence={0.2}
      confidenceHistory={[{ reason: 'r1' }, { reason: 'r2' }]} onUpdateWeightedBdi={onUpdateWeightedBdi} />);
    expect(screen.getByText('0.50', { selector: '.ga-confidence-value' })).toBeTruthy();
    expect(container.querySelector('.ga-doctrinal-anchor-badge')).not.toBeNull();
    expect(container.querySelector('.ga-evidential-confidence')!.textContent).toContain('0.20');
    expect(container.querySelector('.ga-history-note')!.textContent).toContain('2 update(s) — latest: r2');
    fireEvent.change(container.querySelector('input[type=range]')!, { target: { value: '0.75' } });
    expect(onUpdateWeightedBdi).toHaveBeenCalledWith({ confidence: 0.75 });
  });
  it('Beliefs with explicit confidence and readOnly disables the slider', () => {
    const { container } = render(<GraphAttributesPanel attrs={{}} defaultOpen nodeCategory="Beliefs" confidence={0.9} readOnly onUpdateWeightedBdi={vi.fn()} />);
    expect(screen.getByText('0.90', { selector: '.ga-confidence-value' })).toBeTruthy();
    expect((container.querySelector('input[type=range]') as HTMLInputElement).disabled).toBe(true);
  });
  it('Desires → priority select (default 3), pinned badge only at 5, update reports priority', () => {
    const onUpdateWeightedBdi = vi.fn();
    const { container, rerender } = render(<GraphAttributesPanel attrs={{}} defaultOpen nodeCategory="Desires" onUpdateWeightedBdi={onUpdateWeightedBdi} />);
    const sel = container.querySelector('select.ga-ranked-select') as HTMLSelectElement;
    expect(sel.value).toBe('3');
    expect(container.querySelector('.ga-ranked-badge')).toBeNull();
    fireEvent.change(sel, { target: { value: '4' } });
    expect(onUpdateWeightedBdi).toHaveBeenCalledWith({ priority: 4 });
    rerender(<GraphAttributesPanel attrs={{}} defaultOpen nodeCategory="Desires" priority={5} priorityHistory={[{ reason: 'p' }]} />);
    expect(container.querySelector('.ga-ranked-badge')!.textContent).toBe('Doctrinally Pinned');
    expect((container.querySelector('select.ga-ranked-select') as HTMLSelectElement).disabled).toBe(true);
    expect(container.querySelector('.ga-history-note')!.textContent).toContain('1 update(s) — latest: p');
  });
  it('Intentions → operationality select (default 3); update reports operationality', () => {
    const onUpdateWeightedBdi = vi.fn();
    const { container } = render(<GraphAttributesPanel attrs={{}} defaultOpen nodeCategory="Intentions" operationality={2} operationalityHistory={[{ reason: 'o' }]} onUpdateWeightedBdi={onUpdateWeightedBdi} />);
    const sel = container.querySelector('select.ga-ranked-select') as HTMLSelectElement;
    expect(sel.value).toBe('2');
    expect(screen.getByText('Operationality')).toBeTruthy();
    fireEvent.change(sel, { target: { value: '5' } });
    expect(onUpdateWeightedBdi).toHaveBeenCalledWith({ operationality: 5 });
  });
  it('other/no category renders no weighted cell', () => {
    const { container } = render(<GraphAttributesPanel attrs={{}} defaultOpen nodeCategory="Other" />);
    expect(container.querySelector('.ga-ranked-select')).toBeNull();
    expect(container.querySelector('.ga-confidence-slider')).toBeNull();
  });
});

describe('assumptions editing sequence', () => {
  it('Edit/Done toggles; edit, remove and add report the full array; hidden when readOnly or no handler', () => {
    const onUpdateAssumptions = vi.fn();
    const attrs = { assumes: ['a', 'b'] } as GraphAttributes;
    const { container, rerender } = render(<GraphAttributesPanel attrs={attrs} defaultOpen onUpdateAssumptions={onUpdateAssumptions} />);
    expect([...container.querySelectorAll('.ga-list li')].map(l => l.textContent)).toEqual(['a', 'b']);
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    const areas = container.querySelectorAll('textarea.nd-assumption-input');
    expect(areas.length).toBe(2);
    fireEvent.change(areas[1], { target: { value: 'B2' } });
    expect(onUpdateAssumptions).toHaveBeenLastCalledWith(['a', 'B2']);
    fireEvent.click(container.querySelectorAll('.nd-remove-btn')[0]);
    expect(onUpdateAssumptions).toHaveBeenLastCalledWith(['b']);
    fireEvent.click(screen.getByText('+ Add Assumption'));
    expect(onUpdateAssumptions).toHaveBeenLastCalledWith(['a', 'b', '']);
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(container.querySelector('textarea.nd-assumption-input')).toBeNull();
    rerender(<GraphAttributesPanel attrs={attrs} defaultOpen onUpdateAssumptions={onUpdateAssumptions} readOnly />);
    expect(screen.queryByRole('button', { name: /^(Edit|Done)$/ })).toBeNull();
    rerender(<GraphAttributesPanel attrs={attrs} defaultOpen />);
    expect(screen.queryByRole('button', { name: /^(Edit|Done)$/ })).toBeNull();
  });
  it('editing with empty assumes lists nothing; static empty shows placeholder', () => {
    const onUpdateAssumptions = vi.fn();
    const { container } = render(<GraphAttributesPanel attrs={{}} defaultOpen onUpdateAssumptions={onUpdateAssumptions} />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect(container.querySelectorAll('textarea.nd-assumption-input').length).toBe(0);
    fireEvent.click(screen.getByText('+ Add Assumption'));
    expect(onUpdateAssumptions).toHaveBeenCalledWith(['']);
  });
});

describe('policy actions', () => {
  const attrs = (): GraphAttributes => ({ policy_actions: [pa('pol-001', 'Alpha action', 'fr1'), pa('pol-002', 'Beta action', 'fr2')] } as GraphAttributes);

  it('summary counts with plural; singular for one; full list with registry reuse and edge counts', () => {
    const { container, rerender } = render(<GraphAttributesPanel attrs={attrs()} nodeId="n1" defaultOpen readOnly />);
    expect(container.querySelector('.ga-policy-actions-compact')!.textContent).toBe('2 actions');
    const reuse = container.querySelector('.ga-policy-action-reuse')!;
    expect(reuse.textContent).toContain('3 nodes');
    expect(reuse.textContent).toContain('acc, saf');
    expect(reuse.getAttribute('title')).toBe('Used by 3 nodes across accelerationist, safetyist');
    // pol-001 has 3 edges (CONTRADICTS pol-002, COMPLEMENTS acc-B-001, TENSION zzz), pol-002 has 1
    const toggles = [...container.querySelectorAll('.ga-policy-edges-toggle')].map(t => t.textContent!.replace(/\s+/g, ' ').trim());
    expect(toggles).toEqual(['▼ 3 edges', '▶ 1 edge']);
    rerender(<GraphAttributesPanel attrs={{ policy_actions: [pa('pol-003', 'Gamma thing')] } as GraphAttributes} nodeId="n1" defaultOpen readOnly />);
    expect(container.querySelector('.ga-policy-actions-compact')!.textContent).toBe('1 action');
  });

  it('expanded edge groups render grouped lists with target action lookup or the raw id', () => {
    const { container } = render(<GraphAttributesPanel attrs={attrs()} nodeId="n1" defaultOpen readOnly />);
    const groups = [...container.querySelectorAll('.ga-policy-edge-group')];
    expect(groups.map(g => g.querySelector('.ga-policy-edge-type')!.textContent)).toEqual(['Contradicts', 'Complements', 'Tension With']);
    const items = [...container.querySelectorAll('.ga-policy-edge-item')].map(i => i.textContent);
    expect(items).toEqual(['pol-002 Beta action', 'acc-B-001 acc-B-001', 'zzz-unknown zzz-unknown']);
    // toggle collapse then expand the other
    fireEvent.click(screen.getByText(/3 edges/).closest('button')!);
    expect(container.querySelector('.ga-policy-edges')).toBeNull();
    fireEvent.click(screen.getByText(/1 edge/).closest('button')!);
    expect([...container.querySelectorAll('.ga-policy-edge-item')].map(i => i.textContent)).toEqual(['pol-001 Alpha action']);
  });

  it('no store edgesFile → no edge toggles; no registry → no reuse note, no picker', () => {
    mockStore.mockReturnValue({ policyRegistry: undefined, edgesFile: undefined });
    const { container } = render(<GraphAttributesPanel attrs={attrs()} nodeId="n1" defaultOpen onUpdatePolicyActions={vi.fn()} />);
    expect(container.querySelector('.ga-policy-edges-toggle')).toBeNull();
    expect(container.querySelector('.ga-policy-action-reuse')).toBeNull();
    expect(screen.queryByText('+ Add Policy Action')).toBeNull();
  });

  it('framing is a textarea when editable (reports index+text), static text when readOnly or no handler; remove reports filtered list', () => {
    const onUpdatePolicyActions = vi.fn();
    const { container, rerender } = render(<GraphAttributesPanel attrs={attrs()} nodeId="n1" defaultOpen onUpdatePolicyActions={onUpdatePolicyActions} />);
    const tas = container.querySelectorAll('textarea.ga-policy-action-framing-input');
    expect(tas.length).toBe(2);
    fireEvent.change(tas[1], { target: { value: 'new framing' } });
    expect(onUpdatePolicyActions).toHaveBeenLastCalledWith([pa('pol-001', 'Alpha action', 'fr1'), pa('pol-002', 'Beta action', 'new framing')]);
    fireEvent.click(container.querySelectorAll('.ga-policy-action-remove')[0]);
    expect(onUpdatePolicyActions).toHaveBeenLastCalledWith([pa('pol-002', 'Beta action', 'fr2')]);
    rerender(<GraphAttributesPanel attrs={attrs()} nodeId="n1" defaultOpen onUpdatePolicyActions={onUpdatePolicyActions} readOnly />);
    expect(container.querySelector('textarea.ga-policy-action-framing-input')).toBeNull();
    expect(container.querySelector('.ga-policy-action-remove')).toBeNull();
    expect([...container.querySelectorAll('.ga-policy-action-framing')].map(f => f.textContent)).toEqual(['fr1', 'fr2']);
    rerender(<GraphAttributesPanel attrs={attrs()} nodeId="n1" defaultOpen />);
    expect(container.querySelector('textarea.ga-policy-action-framing-input')).toBeNull();
    expect(container.querySelector('.ga-policy-action-remove')).toBeNull();
  });

  it('an action without policy_id has no header/edges and renders text only', () => {
    const { container } = render(<GraphAttributesPanel attrs={{ policy_actions: [{ action: 'orphan', framing: 'f' }] } as GraphAttributes} nodeId="n1" defaultOpen readOnly />);
    expect(container.querySelector('.ga-policy-action-header')).toBeNull();
    expect(container.querySelector('.ga-policy-action-text')!.textContent).toBe('orphan');
  });

  it('picker sequence: open, search filters (id or text, case-insensitive, excludes current), empty message, add closes+resets, cancel resets', () => {
    const onUpdatePolicyActions = vi.fn();
    const { container } = render(<GraphAttributesPanel attrs={{ policy_actions: [pa('pol-001', 'Alpha action')] } as GraphAttributes} nodeId="n1" defaultOpen onUpdatePolicyActions={onUpdatePolicyActions} />);
    fireEvent.click(screen.getByText('+ Add Policy Action'));
    const input = screen.getByPlaceholderText(/Search policies/) as HTMLInputElement;
    expect(container.querySelector('.ga-policy-picker-results')).toBeNull();
    expect(container.querySelector('.ga-policy-picker-empty')).toBeNull();
    fireEvent.change(input, { target: { value: '   ' } });
    expect(container.querySelector('.ga-policy-picker-results')).toBeNull();
    fireEvent.change(input, { target: { value: 'POL-' } });
    expect([...container.querySelectorAll('.ga-policy-picker-id')].map(e => e.textContent)).toEqual(['pol-002', 'pol-003']); // pol-001 already present
    expect([...container.querySelectorAll('.ga-policy-picker-reuse')].map(e => e.textContent)).toEqual(['2 nodes']);
    fireEvent.change(input, { target: { value: 'gamma' } });
    expect([...container.querySelectorAll('.ga-policy-picker-id')].map(e => e.textContent)).toEqual(['pol-003']);
    fireEvent.change(input, { target: { value: 'nothing-matches' } });
    expect(container.querySelector('.ga-policy-picker-empty')!.textContent).toBe('No matching policies');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByPlaceholderText(/Search policies/)).toBeNull();
    fireEvent.click(screen.getByText('+ Add Policy Action'));
    expect((screen.getByPlaceholderText(/Search policies/) as HTMLInputElement).value).toBe('');
    fireEvent.change(screen.getByPlaceholderText(/Search policies/), { target: { value: 'beta' } });
    fireEvent.click(within(container.querySelector('.ga-policy-picker-results') as HTMLElement).getByRole('button'));
    expect(onUpdatePolicyActions).toHaveBeenLastCalledWith([pa('pol-001', 'Alpha action'), pa('pol-002', 'Beta action')]);
    expect(screen.queryByPlaceholderText(/Search policies/)).toBeNull();
    fireEvent.click(screen.getByText('+ Add Policy Action'));
    expect((screen.getByPlaceholderText(/Search policies/) as HTMLInputElement).value).toBe('');
  });

  it('picker caps results at 20', () => {
    const many = Array.from({ length: 30 }, (_, i) => ({ id: `pol-x${i}`, action: `act ${i}`, member_count: 1, source_povs: [] }));
    mockStore.mockReturnValue({ policyRegistry: many, edgesFile: undefined });
    const { container } = render(<GraphAttributesPanel attrs={{}} defaultOpen onUpdatePolicyActions={vi.fn()} />);
    fireEvent.click(screen.getByText('+ Add Policy Action'));
    fireEvent.change(screen.getByPlaceholderText(/Search policies/), { target: { value: 'pol-x' } });
    expect(container.querySelectorAll('.ga-policy-picker-item').length).toBe(20);
  });

  it('add with no existing actions starts a new list', () => {
    const onUpdatePolicyActions = vi.fn();
    render(<GraphAttributesPanel attrs={{}} defaultOpen onUpdatePolicyActions={onUpdatePolicyActions} />);
    fireEvent.click(screen.getByText('+ Add Policy Action'));
    fireEvent.change(screen.getByPlaceholderText(/Search policies/), { target: { value: 'alpha' } });
    fireEvent.click(screen.getByText('Alpha action').closest('button')!);
    expect(onUpdatePolicyActions).toHaveBeenCalledWith([{ policy_id: 'pol-001', action: 'Alpha action', framing: '' }]);
  });
});

describe('context menu', () => {
  const attrs = { epistemic_type: 'empirical_claim', audience: 'devs', rhetorical_strategy: 'framing' } as GraphAttributes;

  it('right-click on an info field opens the menu at the click point; About reports and closes', () => {
    const onShowAttributeInfo = vi.fn();
    const { container } = render(<GraphAttributesPanel attrs={attrs} defaultOpen onShowAttributeInfo={onShowAttributeInfo} />);
    fireEvent.contextMenu(screen.getByText('empirical claim'), { clientX: 12, clientY: 34 });
    const menu = container.querySelector('.context-menu') as HTMLElement;
    expect(menu).not.toBeNull();
    expect(menu.style.left).toBe('12px');
    expect(menu.style.top).toBe('34px');
    expect(within(menu).queryByText(/Find nodes with this/)).toBeNull(); // no onBadgeClick
    fireEvent.click(within(menu).getByText('About empirical claim'));
    expect(onShowAttributeInfo).toHaveBeenCalledWith('epistemic_type', 'empirical_claim');
    expect(container.querySelector('.context-menu')).toBeNull();
  });

  it('with onBadgeClick, the Find item reports field/value and closes', () => {
    const onBadgeClick = vi.fn();
    const { container } = render(<GraphAttributesPanel attrs={attrs} defaultOpen onShowAttributeInfo={vi.fn()} onBadgeClick={onBadgeClick} />);
    fireEvent.contextMenu(screen.getByText('framing'), { clientX: 1, clientY: 2 });
    fireEvent.click(screen.getByText('Find nodes with this rhetorical strategy'));
    expect(onBadgeClick).toHaveBeenCalledWith('rhetorical_strategy', 'framing');
    expect(container.querySelector('.context-menu')).toBeNull();
  });

  it('no menu for a non-info field (audience) or without onShowAttributeInfo', () => {
    const { container, rerender } = render(<GraphAttributesPanel attrs={attrs} defaultOpen onShowAttributeInfo={vi.fn()} />);
    fireEvent.contextMenu(screen.getByText('devs'));
    expect(container.querySelector('.context-menu')).toBeNull();
    rerender(<GraphAttributesPanel attrs={attrs} defaultOpen />);
    fireEvent.contextMenu(screen.getByText('empirical claim'));
    expect(container.querySelector('.context-menu')).toBeNull();
  });

  it('Escape and outside click close it; other keys and clicks after close do not break; listeners removed on close', () => {
    const { container } = render(<GraphAttributesPanel attrs={attrs} defaultOpen onShowAttributeInfo={vi.fn()} />);
    const open = () => fireEvent.contextMenu(screen.getByText('empirical claim'), { clientX: 5, clientY: 5 });
    open();
    fireEvent.keyDown(document, { key: 'Enter' });
    expect(container.querySelector('.context-menu')).not.toBeNull();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(container.querySelector('.context-menu')).toBeNull();
    open();
    fireEvent.click(document.body);
    expect(container.querySelector('.context-menu')).toBeNull();
    const removeSpy = vi.spyOn(document, 'removeEventListener');
    open();
    cleanup();
    expect(removeSpy.mock.calls.map(c => c[0]).sort()).toEqual(expect.arrayContaining(['click', 'keydown']));
    removeSpy.mockRestore();
  });
});

describe('survivor-closing cases (t/1878)', () => {
  it('Intentions defaults operationality to 3 and Desires pinned badge keeps its styling/title', () => {
    const { container, rerender } = render(<GraphAttributesPanel attrs={{}} defaultOpen nodeCategory="Intentions" />);
    expect((container.querySelector('select.ga-ranked-select') as HTMLSelectElement).value).toBe('3');
    rerender(<GraphAttributesPanel attrs={{}} defaultOpen nodeCategory="Desires" priority={5} />);
    const badge = container.querySelector('.ga-ranked-badge') as HTMLElement;
    expect(badge.getAttribute('title')).toBe('Priority 5 = Core doctrinal boundary — non-negotiable commitment for this POV');
    expect(badge.style.color).toBe('rgb(239, 68, 68)');
    expect(badge.style.background).toContain('rgba(239, 68, 68, 0.12)');
  });
  it('framing textarea has 2 rows', () => {
    const { container } = render(<GraphAttributesPanel attrs={{ policy_actions: [pa('pol-001', 'A')] } as GraphAttributes} nodeId="n" defaultOpen onUpdatePolicyActions={vi.fn()} />);
    expect(container.querySelector('textarea.ga-policy-action-framing-input')!.getAttribute('rows')).toBe('2');
  });
  it('reuse note belongs to the matching registry entry only (lookup is by id)', () => {
    const { container } = render(<GraphAttributesPanel attrs={{ policy_actions: [pa('pol-001', 'A'), pa('pol-002', 'B')] } as GraphAttributes} nodeId="n" defaultOpen readOnly />);
    const items = container.querySelectorAll('.ga-policy-action-item');
    expect(items[0].querySelector('.ga-policy-action-reuse')).not.toBeNull();
    expect(items[1].querySelector('.ga-policy-action-reuse')).toBeNull();
  });
  it('a null registry with edges present falls back to the raw target id', () => {
    mockStore.mockReturnValue({ policyRegistry: null, edgesFile: EDGES });
    const { container } = render(<GraphAttributesPanel attrs={{ policy_actions: [pa('pol-001', 'A')] } as GraphAttributes} nodeId="n" defaultOpen readOnly />);
    expect([...container.querySelectorAll('.ga-policy-edge-item')].map(i => i.textContent)).toContain('pol-002 pol-002');
  });
  it('an empty possible_fallacies array renders no section', () => {
    const { container } = render(<GraphAttributesPanel attrs={{ possible_fallacies: [] } as unknown as GraphAttributes} defaultOpen />);
    expect(container.querySelector('.ga-fallacy-list')).toBeNull();
  });
});

// #6755 mutation-gate pins (t/1878): class hooks and labels the structure tests did not touch.
describe('#6755 pins: structure hooks and labels', () => {
  it('the toggle button, the field labels and the assumptions edit button carry their class hooks', () => {
    const { container } = render(<GraphAttributesPanel attrs={{ assumes: ["a1"] } as GraphAttributes} nodeId="n1" onUpdateAssumptions={vi.fn()} />);
    expect(container.querySelector('button.ga-toggle')).not.toBeNull();
    fireEvent.click(container.querySelector('button.ga-toggle')!);
    expect(container.querySelector('.ga-cell')!.querySelector(':scope > .ga-label')).not.toBeNull();
    expect(container.querySelector('button.ga-edit-toggle-btn')!.textContent).toBe('Edit');
    expect(container.querySelector('button.ga-edit-toggle-btn')!.className).toBe('btn btn-ghost btn-sm ga-edit-toggle-btn');
    fireEvent.click(container.querySelector('button.ga-edit-toggle-btn')!);
    expect(container.querySelector('ul.ga-list')).not.toBeNull();
  });

  it('a catalogued fallacy shows its catalog label, not the humanised id', () => {
    const attrs = { possible_fallacies: [{ fallacy: 'ad_hominem', confidence: 'likely', explanation: 'x', type: 'informal' }] } as unknown as GraphAttributes;
    const { container } = render(<GraphAttributesPanel attrs={attrs} defaultOpen />);
    expect(container.querySelector('.ga-fallacy-badge')!.textContent!.trim()).toBe(FALLACY_CATALOG.ad_hominem.label);
    expect(container.querySelector('.ga-fallacy-badge')!.textContent!.trim()).not.toBe('ad hominem');
    expect(container.querySelector('.ga-fallacy-confidence')!.textContent).toBe('likely');
    expect(container.querySelector('.ga-fallacy-badge')!.className).toContain('ga-fallacy-likely');
  });

  it('the node-scope badge reports the node_scope field when clicked', () => {
    const onBadgeClick = vi.fn();
    render(<GraphAttributesPanel attrs={{ node_scope: 'claim' } as GraphAttributes} defaultOpen onBadgeClick={onBadgeClick} />);
    fireEvent.click(screen.getByText('claim'));
    expect(onBadgeClick).toHaveBeenCalledWith('node_scope', 'claim');
  });

  it('the policy picker panel and the context menu items carry their class hooks', () => {
    const { container } = render(<GraphAttributesPanel attrs={{ epistemic_type: 'empirical_claim' } as GraphAttributes} nodeId="n1" defaultOpen
      onUpdatePolicyActions={vi.fn()} onShowAttributeInfo={vi.fn()} onBadgeClick={vi.fn()} />);
    fireEvent.click(screen.getByText('+ Add Policy Action'));
    expect(container.querySelector('.ga-policy-picker')).not.toBeNull();
    fireEvent.contextMenu(screen.getByText('empirical claim'), { clientX: 1, clientY: 2 });
    expect(container.querySelectorAll('.context-menu .context-menu-item')).toHaveLength(2);
  });
});
