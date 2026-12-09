// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1165 (t/1154 step 2): chips on a dispute row for the cruxes and open questions the model tied to it, the
// Cruxes / Open questions filter, and the 'no dispute' tag. Hand-made views: `disputeN` is added to the crux and
// question items by hand until the view builder (Debate Engine, t/1155) sets it.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { SynthesisPanelView } from './SynthesisPanel';
import { buildSynthesisView, type SynthesisView } from '@lib/debate/synthesisView';
import { synthesisFindOffsets } from './synthesisFind';
import { buildDisputeLinkIndex, cruxChipText, questionChipText } from './synthesisDisputeLinks';
vi.mock('../../utils/scrollWithin', async (orig) => {
  const actual = await orig<typeof import('../../utils/scrollWithin')>();
  return { ...actual, scrollWithin: vi.fn(actual.scrollWithin) };
});
import { scrollWithin } from '../../utils/scrollWithin';

const CAMPS = ['accelerationist', 'safetyist', 'skeptic'];
const synthesis = () => ({
  topic_resolution: { restated_question: 'Q?', where_it_landed: 'Landed.', what_would_resolve_it: 'Data.' },
  argument_map: [{ claim_id: 'C1', claimant: 'skeptic' }, { claim_id: 'C2', claimant: 'safetyist' }],
  areas_of_agreement: [{ point: 'agree one', povers: ['skeptic'] }],
  areas_of_disagreement: [
    { point: 'First dispute?', type: 'EMPIRICAL', positions: [] },
    { point: 'Second dispute?', type: 'VALUES', positions: [] },
  ],
  preferences: [],
  cruxes: ['crux alpha', 'crux beta', 'crux gamma'].map(question => ({ question, type: 'EMPIRICAL' })),
  unresolved_questions: ['Who pays?', 'When?', 'How?'],
});

/** A view with `disputeN` set by hand: cruxes [D1, D2, none], questions [D1, D1, none]. */
function linkedView(over?: (v: SynthesisView) => void): SynthesisView {
  const v = buildSynthesisView({ synthesis: synthesis(), debaters: CAMPS });
  const set = (items: object[], ns: (string | undefined)[]) => items.forEach((it, i) => { if (ns[i]) (it as { disputeN?: string }).disputeN = ns[i]; });
  set(v.cruxes, ['D1', 'D2', undefined]);
  set(v.openQuestionGroups.flatMap(g => g.questions), ['D1', 'D1', undefined]);
  over?.(v);
  return v;
}
const plainView = () => buildSynthesisView({ synthesis: synthesis(), debaters: CAMPS });
const mount = (view: SynthesisView, props: Partial<React.ComponentProps<typeof SynthesisPanelView>> = {}) => render(<SynthesisPanelView debateId="d1" view={view} {...props} />);
const row = (n: string) => document.querySelector(`[data-dispute="${n}"]`) as HTMLElement;
const chips = (n: string) => [...row(n).querySelectorAll('.syn-link-chip')].map(c => c.textContent);
const selectedTab = () => screen.getAllByRole('tab').find(t => t.getAttribute('aria-selected') === 'true')!;

beforeEach(() => { localStorage.clear(); HTMLElement.prototype.scrollIntoView = vi.fn(); });

describe('a chip scrolls the pane (t/1667)', () => {
  it('Crux C1 selects the Cruxes tab and scrolls its heading to the top of the pane', () => {
    vi.mocked(scrollWithin).mockClear();
    mount(linkedView());
    fireEvent.click(within(row('D1')).getByRole('button', { name: /Crux C1/ }));
    const heading = document.querySelector('[data-syn-heading="cruxes"]');
    expect(heading).not.toBeNull();
    expect(scrollWithin).toHaveBeenCalledWith(heading, { block: 'start' });
  });
});

describe('the link index', () => {
  it('counts only items whose D# is one of this synthesis\'s disputes', () => {
    const idx = buildDisputeLinkIndex(linkedView(v => { (v.cruxes[2] as { disputeN?: string }).disputeN = 'D9'; }));
    expect(idx.cruxesByDispute.get('D1')).toEqual(['C1']);
    expect(idx.cruxesByDispute.has('D9')).toBe(false);
    expect(idx.questionsByDispute.get('D1')).toBe(2);
    expect(idx.any).toBe(true);
    expect(buildDisputeLinkIndex(plainView()).any).toBe(false);
  });
  it('words the chips', () => {
    expect(cruxChipText(['C1'])).toBe('Crux C1');
    expect(cruxChipText(['C1', 'C3'])).toBe('Cruxes C1, C3');
    expect(questionChipText(1)).toBe('1 open question');
    expect(questionChipText(2)).toBe('2 open questions');
  });
});

describe('without the data (an old debate): step 1 as shipped', () => {
  it('shows no chips, no filter bar and no "no dispute" tag', () => {
    mount(plainView());
    expect(document.querySelector('.syn-link-chip')).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: /^Cruxes/ }));
    expect(screen.queryByRole('status')).toBeNull();
    expect(document.querySelector('.syn-no-dispute')).toBeNull();
    expect(screen.getByRole('tab', { name: 'Cruxes (3)' })).toBeTruthy();
  });
  it('ignores a D# that names no dispute here (no chip, no tag)', () => {
    mount(linkedView(v => v.cruxes.forEach(c => { (c as { disputeN?: string }).disputeN = 'D9'; v.openQuestionGroups.forEach(g => g.questions.forEach(q => { (q as { disputeN?: string }).disputeN = 'D9'; })); })));
    expect(document.querySelector('.syn-link-chip')).toBeNull();
    expect(document.querySelector('.syn-no-dispute')).toBeNull();
  });
});

describe('with the data', () => {
  it('a dispute row shows only the chips it has links for', () => {
    mount(linkedView());
    expect(chips('D1')).toEqual(['Crux C1', '2 open questions']);
    expect(chips('D2')).toEqual(['Crux C2']); // one link: one chip
  });

  it('the crux chip opens the Cruxes tab filtered to that dispute, with the bar, the tag and the count', () => {
    mount(linkedView());
    fireEvent.click(within(row('D1')).getByRole('button', { name: /Crux C1/ }));
    expect(selectedTab().textContent).toMatch(/^Cruxes/);
    expect(screen.getByRole('status').textContent).toContain('Showing items for D1');
    expect(screen.getByText('crux alpha')).toBeVisible();
    expect(screen.queryByText('crux beta')).toBeNull();
    expect(screen.queryByText('crux gamma')).toBeNull();
    expect(screen.getByRole('tab', { name: /^Cruxes.*\(1\)$/ })).toBeTruthy(); // the count follows the filter
    expect(document.activeElement?.getAttribute('data-syn-heading')).toBe('cruxes');
    fireEvent.click(screen.getByRole('button', { name: 'Show all' }));
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByText('crux gamma')).toBeVisible();
    expect(document.querySelectorAll('.syn-no-dispute')).toHaveLength(2); // gamma and the unlinked question (cruxes tab; questions pane too)
  });

  it('the questions chip opens Open questions filtered, and moving to Cruxes keeps the filter', () => {
    mount(linkedView());
    fireEvent.click(within(row('D1')).getByRole('button', { name: /2 open questions/ }));
    expect(selectedTab().textContent).toMatch(/^Open questions/);
    expect(screen.getByText('Who pays?')).toBeVisible();
    expect(screen.queryByText('How?')).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: /^Cruxes/ }));
    expect(screen.getByRole('status').textContent).toContain('Showing items for D1'); // Cruxes and Open questions share the filter
    expect(screen.queryByText('crux beta')).toBeNull();
  });

  it('selecting a tab that is never filtered clears the filter', () => {
    mount(linkedView());
    fireEvent.click(within(row('D1')).getByRole('button', { name: /Crux C1/ }));
    fireEvent.click(screen.getByRole('tab', { name: /^Common ground/ }));
    fireEvent.click(screen.getByRole('tab', { name: /^Cruxes/ }));
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByText('crux gamma')).toBeVisible();
  });

  it('marks an unlinked crux and question with "no dispute" when the debate has links', () => {
    mount(linkedView());
    const gamma = screen.getByText('crux gamma').closest('.syn-crux') as HTMLElement;
    expect(within(gamma).getByText('no dispute')).toBeTruthy();
    const alpha = screen.getByText('crux alpha').closest('.syn-crux') as HTMLElement;
    expect(within(alpha).queryByText('no dispute')).toBeNull();
  });

  it('a find shows every item, filtered or not, so every match has an element', () => {
    const view = linkedView();
    const { rerender } = render(<SynthesisPanelView debateId="d1" view={view} />);
    fireEvent.click(within(row('D1')).getByRole('button', { name: /Crux C1/ }));
    expect(screen.queryByText('crux beta')).toBeNull();
    rerender(<SynthesisPanelView debateId="d1" view={view} find={{ query: 'crux', current: 0, offsets: synthesisFindOffsets(view, 'crux').offsets }} />);
    expect(document.querySelectorAll('mark[data-find-index]').length).toBe(synthesisFindOffsets(view, 'crux').total);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('question links are labelled as the model judgement (chip title and filter note); crux links are not', () => {
    mount(linkedView());
    expect(within(row('D1')).getByRole('button', { name: /2 open questions/ }).getAttribute('title')).toBe('Linked by the model; some links may be missing or wrong.');
    expect(within(row('D1')).getByRole('button', { name: /Crux C1/ }).getAttribute('title')).toBeNull();
    fireEvent.click(within(row('D1')).getByRole('button', { name: /2 open questions/ }));
    expect(screen.getByRole('status').textContent).toContain('Linked by the model; some links may be missing or wrong.');
    fireEvent.click(screen.getByRole('tab', { name: /^Cruxes/ }));
    expect(screen.getByRole('status').textContent).not.toMatch(/by the model/i); // the Cruxes bar has no such note
  });

  it('the chips are buttons with names that say where they go', () => {
    mount(linkedView());
    expect(within(row('D1')).getByRole('button', { name: 'Crux C1: show it in the Cruxes tab, filtered to D1' })).toBeTruthy();
    expect(within(row('D1')).getByRole('button', { name: '2 open questions: show them in the Open questions tab, filtered to D1' })).toBeTruthy();
  });
});

describe('link chip stylesheet', () => {
  it('draws the chevron with a CSS escape, and the chip rule is plain ASCII (no stray control character)', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const css = readFileSync(join(__dirname, 'SynthesisPanel.css'), 'utf8');
    const rule = css.split('\n').find(l => l.includes('.syn-link-chip::after')) ?? '';
    expect(rule).toContain(String.raw`content: '\203A';`);
    expect([...rule].every(c => c.charCodeAt(0) <= 0x7f)).toBe(true);
  });
});
