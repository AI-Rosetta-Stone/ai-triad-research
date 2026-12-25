// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2526 (Design t/2526#2, t/2525 step A): Report > Common ground shows which camps share each point, the Converged and Conceded flags,
// the 'Began as a disagreement' disclosure, and an intro worked out from the data.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render as rtlRender, screen, fireEvent, within } from '@testing-library/react';
import { SynthesisPanelView } from './SynthesisPanel';
import { expandAllSections } from './expandAllSections.test-util';
import { buildSynthesisView } from '@lib/debate/synthesisView';
import { CommonGroundSaid } from './CommonGroundSaid';
import { campsShown, commonGroundIntro, concededLabel, warnFewCampsOnce, INTRO_ALL_THREE, INTRO_MIXED } from './commonGroundPoints';

import { topicWrapper } from '../../topic/testing';
import { BUILTIN_AI_CONTEXT } from '@lib/topic/browser';   // t/2778: the synthesis view takes the topic's camps (condition 1)
// t/2778: the Why-tab hooks (whyGrounding) read useTopic(), so every render here runs inside a TopicProvider with the built-in AI context.
const render = ((ui: Parameters<typeof rtlRender>[0], options?: Parameters<typeof rtlRender>[1]) => rtlRender(ui, { ...options, wrapper: topicWrapper() })) as typeof rtlRender;

const { record } = vi.hoisted(() => ({ record: vi.fn() }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record }) }));

const CAMPS = ['accelerationist', 'safetyist', 'skeptic'];
const THREE = ['accelerationist', 'safetyist', 'skeptic'];

function mount(points: unknown[]) {
  const synthesis = {
    topic_resolution: { restated_question: 'Q?', where_it_landed: 'Landed.', what_would_resolve_it: 'Data.' },
    argument_map: [], areas_of_agreement: points, areas_of_disagreement: [], preferences: [], cruxes: [], unresolved_questions: [],
  };
  const rendered = render(<SynthesisPanelView debateId="d1" view={buildSynthesisView({ camps: BUILTIN_AI_CONTEXT, synthesis, debaters: CAMPS })} />); expandAllSections(); return rendered;
}
const section = () => screen.getByRole('region', { name: 'Common ground' });

beforeEach(() => { localStorage.clear(); record.mockClear(); });

describe('Common ground meta line (t/2526)', () => {
  it('a two-camp point shows one chip per camp, by name', () => {
    mount([{ point: 'P1', povers: ['safetyist', 'skeptic'] }]);
    const chips = [...section().querySelectorAll('.syn-cg-chip')].map(c => c.textContent);
    expect(chips).toEqual(['Safetyist', 'Skeptic']);
    expect(within(section()).queryByText('All three camps')).toBeNull();
  });

  it('a three-camp point shows ONE neutral "All three camps" chip and no camp chips', () => {
    mount([{ point: 'P1', povers: THREE }]);
    expect(within(section()).getAllByText('All three camps')).toHaveLength(1);
    expect(section().querySelectorAll('.syn-cg-chip')).toHaveLength(0);
  });

  it('a one-camp point shows its chip and logs one WARN for the debate; a no-camp point shows no chip', () => {
    mount([{ point: 'P1', povers: ['skeptic'] }, { point: 'P2', povers: [] }]);
    expect([...section().querySelectorAll('.syn-cg-chip')].map(c => c.textContent)).toEqual(['Skeptic']);
    expect(within(section()).queryByText('All three camps')).toBeNull();
    const warns = record.mock.calls.filter(c => c[0].level === 'warn');
    expect(warns).toHaveLength(1);
    expect(warns[0][0].message).toContain('2 of 2');
  });

  it('flags render only when the data sets them, with their tooltips', () => {
    mount([{ point: 'P1', povers: THREE, converged: true, conceded_by: 'skeptic' }, { point: 'P2', povers: THREE }]);
    const items = section().querySelectorAll('.syn-agree-item');
    const first = items[0] as HTMLElement;
    expect(within(first).getByText('Converged').getAttribute('title')).toBe('The camps started apart and came to this point during the debate.');
    expect(within(first).getByText('Conceded by Skeptic').getAttribute('title')).toBe('This camp gave up an earlier position to reach the point.');
    expect(first.querySelectorAll('[aria-describedby]')).toHaveLength(2);
    const second = items[1] as HTMLElement;
    expect(second.querySelector('.syn-cg-flag')).toBeNull();
    expect(second.querySelector('.syn-cg-began')).toBeNull();
  });

  it('"Began as a disagreement" is collapsed, then opens the stored text; it names what it controls', () => {
    mount([{ point: 'P1', povers: THREE, original_disagreement: 'They first split on cost.' }]);
    const btn = screen.getByRole('button', { name: 'Began as a disagreement' });
    expect(btn.getAttribute('aria-expanded')).toBe('false');
    expect(btn.hasAttribute('aria-controls')).toBe(false); // no reference to a block that is not in the page
    expect(screen.queryByText('They first split on cost.')).toBeNull();
    fireEvent.click(btn);
    expect(btn.getAttribute('aria-expanded')).toBe('true');
    const quote = screen.getByText('They first split on cost.');
    expect(quote.id).toBe(btn.getAttribute('aria-controls'));
    fireEvent.click(btn);
    expect(screen.queryByText('They first split on cost.')).toBeNull();
  });

  it('chips and badges are not buttons: the only control in a point is the Began-as button', () => {
    mount([{ point: 'P1', povers: ['safetyist', 'skeptic'], converged: true, conceded_by: 'safetyist', original_disagreement: 'Split.' }]);
    const item = section().querySelector('.syn-agree-item') as HTMLElement;
    expect(within(item).getAllByRole('button').map(b => b.textContent)).toEqual(['Began as a disagreement']);
  });

  it('the intro says "all three" only when every point has three camps', () => {
    const { unmount } = mount([{ point: 'P1', povers: THREE }, { point: 'P2', povers: THREE }]);
    expect(within(section()).getByText(INTRO_ALL_THREE)).toBeTruthy();
    unmount();
    mount([{ point: 'P1', povers: THREE }, { point: 'P2', povers: ['safetyist', 'skeptic'] }]);
    expect(within(section()).getByText(INTRO_MIXED)).toBeTruthy();
    expect(within(section()).queryByText(INTRO_ALL_THREE)).toBeNull();
  });

  it('with no points there is no intro and the existing unreadable line stays', () => {
    const synthesis = {
      topic_resolution: { where_it_landed: 'L.' }, argument_map: [], areas_of_agreement: [], unreadable_lists: ['areas_of_agreement'],
      areas_of_disagreement: [], preferences: [], cruxes: [], unresolved_questions: [],
    };
    render(<SynthesisPanelView debateId="d1" view={buildSynthesisView({ camps: BUILTIN_AI_CONTEXT, synthesis, debaters: CAMPS })} />); expandAllSections();
    expect(section().querySelector('.syn-intro')).toBeNull();
    expect(within(section()).getByText("Agreements couldn't be read for this synthesis.")).toBeTruthy();
  });

  it('the "What they said" seam renders nothing', () => {
    const { container } = render(<CommonGroundSaid point={{ text: 'P', povers: THREE, converged: false, concededBy: null }} />);
    expect(container.innerHTML).toBe('');
  });
});

describe('commonGroundPoints (t/2526)', () => {
  const p = (povers: string[]) => ({ text: 't', povers, converged: false, concededBy: null });

  it('campsShown: three or more distinct camps is "all", one or two are chips, none is none', () => {
    expect(campsShown(p(THREE), 3)).toEqual({ kind: 'all' });
    expect(campsShown(p(['skeptic', 'skeptic', 'safetyist']), 3)).toEqual({ kind: 'camps', camps: ['skeptic', 'safetyist'] });
    expect(campsShown(p([]), 3)).toEqual({ kind: 'none' });
  });

  it('commonGroundIntro is null without points', () => {
    expect(commonGroundIntro([], 3)).toBeNull();
  });

  it('concededLabel joins one, two and three camps and is null for nobody', () => {
    expect(concededLabel(null, BUILTIN_AI_CONTEXT.camps)).toBeNull();
    expect(concededLabel('', BUILTIN_AI_CONTEXT.camps)).toBeNull();
    expect(concededLabel('skeptic', BUILTIN_AI_CONTEXT.camps)).toBe('Conceded by Skeptic');
    expect(concededLabel('safetyist and skeptic', BUILTIN_AI_CONTEXT.camps)).toBe('Conceded by Safetyist and Skeptic');
    expect(concededLabel('accelerationist, safetyist, skeptic', BUILTIN_AI_CONTEXT.camps)).toBe('Conceded by Accelerationist, Safetyist and Skeptic');
  });

  it('warnFewCampsOnce logs once per points list and not at all when every point has two camps or more', () => {
    const ok = [p(THREE), p(['safetyist', 'skeptic'])];
    warnFewCampsOnce(ok);
    expect(record).not.toHaveBeenCalled();
    const few = [p(['skeptic'])];
    warnFewCampsOnce(few);
    warnFewCampsOnce(few);
    expect(record).toHaveBeenCalledTimes(1);
  });
});
