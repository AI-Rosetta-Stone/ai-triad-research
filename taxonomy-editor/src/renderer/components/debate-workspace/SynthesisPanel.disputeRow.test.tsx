// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1679 (docs/ux/debate-dispute-row-layout.md): the qualifier sits beside the type chip; in an open row the verdict is on the winning position's pill, which
// opens the reason as a popover (a bottom sheet under 640px); a collapsed, Unresolved or No-verdict row keeps the header chip.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { SynthesisPanelView, type PanelFind } from './SynthesisPanel';
import { buildSynthesisView } from '@lib/debate/synthesisView';
import { synthesisFindOffsets } from './synthesisFind';
import { reasonBody, reasonHeading } from './disputeReasonText';

const CAMPS = ['accelerationist', 'safetyist', 'skeptic'];
const synthesis = (over: Record<string, unknown> = {}) => ({
  topic_resolution: { restated_question: 'Q?', where_it_landed: 'Landed.', what_would_resolve_it: 'Data.' },
  argument_map: [{ claim_id: 'C1', claimant: 'safetyist' }, { claim_id: 'C2', claimant: 'skeptic' }],
  areas_of_agreement: [{ point: 'agree one', povers: ['skeptic'] }],
  areas_of_disagreement: [
    { point: 'Won row?', type: 'VALUES', bdi_layer: 'desire', positions: [{ pover: 'safetyist', stance: 'Safe stance.' }, { pover: 'skeptic', stance: 'Skep stance.' }] },
    { point: 'Unresolved row?', type: 'EMPIRICAL', positions: [{ pover: 'safetyist', stance: 'A.' }] },
    { point: 'No verdict row?', type: 'EMPIRICAL', positions: [{ pover: 'skeptic', stance: 'B.' }] },
    { point: 'No reason row?', type: 'EMPIRICAL', positions: [{ pover: 'skeptic', stance: 'C.' }] },
    { point: 'Camp without a position?', type: 'EMPIRICAL', positions: [{ pover: 'skeptic', stance: 'D.' }] },
  ],
  preferences: [
    { conflict: 'Won row?', prevails: 'C1', criterion: 'logical_validity', rationale: 'r' },
    { conflict: 'Unresolved row?', prevails: 'neither', criterion: 'empirical_evidence', rationale: 'r' },
    { conflict: 'No reason row?', prevails: 'C2', rationale: 'r' },
    { conflict: 'Camp without a position?', prevails: 'C1', criterion: 'empirical_evidence', rationale: 'r' },
  ],
  cruxes: [], unresolved_questions: [],
  ...over,
});
const mount = (props: Partial<React.ComponentProps<typeof SynthesisPanelView>> = {}, s = synthesis()) =>
  render(<SynthesisPanelView debateId="d1" view={buildSynthesisView({ synthesis: s, debaters: CAMPS })} {...props} />);
const row = (q: string) => screen.getByRole('heading', { name: new RegExp(q) }).closest('article') as HTMLElement;
const openRow = (q: string) => { const r = row(q); if (!r.hasAttribute('data-open')) fireEvent.click(within(r).getAllByRole('button')[0]); return row(q); };
const setNarrow = (narrow: boolean) => { window.matchMedia = vi.fn().mockImplementation((q: string) => ({ matches: narrow && q.includes('639'), addEventListener: vi.fn(), removeEventListener: vi.fn() })) as never; };

beforeEach(() => { localStorage.clear(); setNarrow(false); });

describe('reason text', () => {
  it('drops the subject and prefix; the heading supplies the subject', () => {
    expect(reasonBody("Why: the Safetyist's argument had fewer logical gaps.")).toBe('Its argument had fewer logical gaps.');
    expect(reasonBody('Why: some unlisted criterion')).toBe('some unlisted criterion');
    expect(reasonHeading('Safetyist')).toBe("Why the Safetyist's argument was stronger");
  });
});

describe('the qualifier (§2)', () => {
  it('sits after the type chip on the chip line, in the row header, collapsed or open', () => {
    mount();
    const collapsedOrOpen = row('Won row\\?');
    const chips = collapsedOrOpen.querySelector('.syn-dispute-chips') as HTMLElement;
    const qual = chips.querySelector('.syn-dispute-qual') as HTMLElement;
    expect([...qual.children].map(c => c.className)).toEqual(['syn-type-chip', 'syn-about-inline']);
    expect(qual.textContent).toBe('Valuesabout what matters more');
    expect(collapsedOrOpen.querySelector('.syn-dispute-body .syn-about')).toBeNull();
    // the toggle's accessible name now includes the qualifier (it is inside the button)
    expect(within(collapsedOrOpen).getAllByRole('button')[0].textContent).toContain('about what matters more');
  });
});

describe('the verdict (§3)', () => {
  it('open row with a camp verdict: no header chip; exactly one pill says Stronger and is a button', () => {
    mount();
    const r = openRow('Won row\\?');
    expect(r.querySelector('.syn-verdict-chip')).toBeNull();
    const pills = r.querySelectorAll('.syn-stronger-pill');
    expect(pills).toHaveLength(1);
    const btn = within(r).getByRole('button', { name: 'Safetyist · Stronger ▾' });
    expect(btn).toHaveAttribute('aria-haspopup', 'dialog');
    expect(btn).toHaveAttribute('aria-expanded', 'false');
    expect(within(r).queryByText(/Skeptic · Stronger/)).toBeNull();
  });
  it('a collapsed row keeps the header chip, and opening it moves the verdict onto the pill', () => {
    mount();
    const collapsed = row('Won row\\?');
    if (collapsed.hasAttribute('data-open')) fireEvent.click(within(collapsed).getAllByRole('button')[0]); // close it
    expect(row('Won row\\?').querySelector('.syn-verdict-chip')?.textContent).toBe('Safetyist stronger');
    fireEvent.click(within(row('Won row\\?')).getAllByRole('button')[0]);
    expect(row('Won row\\?').querySelector('.syn-verdict-chip')).toBeNull();
    expect(row('Won row\\?').querySelector('.syn-stronger-pill')).not.toBeNull();
  });
  it('Unresolved and No-verdict rows keep the header chip, open or not, and no pill says Stronger', () => {
    mount();
    for (const [q, text] of [['Unresolved row\\?', 'Unresolved'], ['No verdict row\\?', 'No verdict']] as const) {
      const r = openRow(q);
      expect(r.querySelector('.syn-verdict-chip')?.textContent).toBe(text);
      expect(r.querySelector('.syn-stronger-pill')).toBeNull();
    }
  });
  it('a verdict camp with no position in the row keeps the header chip and marks no pill', () => {
    mount();
    const r = openRow('Camp without a position\\?');
    expect(r.querySelector('.syn-verdict-chip')?.textContent).toBe('Safetyist stronger');
    expect(r.querySelector('.syn-stronger-pill')).toBeNull();
  });
  it('with no reason text the pill still says Stronger but is plain text, not a button, no arrow', () => {
    mount();
    const r = openRow('No reason row\\?');
    const pill = r.querySelector('.syn-stronger-pill') as HTMLElement;
    expect(pill.textContent).toBe('Skeptic · Stronger');
    expect(pill.tagName).toBe('SPAN');
    expect(r.querySelector('.syn-verdict-chip')).toBeNull();
  });
});

describe('the reason popover (§4)', () => {
  it('opens on click with the heading and reason, closes on Escape and returns focus to the pill', () => {
    mount();
    const r = openRow('Won row\\?');
    const btn = within(r).getByRole('button', { name: 'Safetyist · Stronger ▾' });
    fireEvent.click(btn);
    expect(btn).toHaveAttribute('aria-expanded', 'true');
    const dialog = screen.getByRole('dialog', { name: "Why the Safetyist's argument was stronger" });
    expect(btn.getAttribute('aria-controls')).toBe(dialog.id);
    expect(dialog.textContent).toContain('Its argument had fewer logical gaps.');
    expect(dialog.textContent).not.toContain('Why: the');
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(btn);
  });
  it('closes on a click outside and when focus leaves; does not open on hover', () => {
    mount();
    const r = openRow('Won row\\?');
    const btn = within(r).getByRole('button', { name: 'Safetyist · Stronger ▾' });
    fireEvent.mouseEnter(btn); fireEvent.mouseOver(btn);
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(btn);
    expect(screen.getByRole('dialog')).toBeTruthy();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(btn);
    btn.focus();
    fireEvent.blur(btn, { relatedTarget: document.body });
    expect(screen.queryByRole('dialog')).toBeNull();
  });
  it('a click inside the popover keeps it open', () => {
    mount();
    const r = openRow('Won row\\?');
    fireEvent.click(within(r).getByRole('button', { name: 'Safetyist · Stronger ▾' }));
    const dialog = screen.getByRole('dialog');
    dialog.focus();
    fireEvent.blur(within(r).getByRole('button', { name: 'Safetyist · Stronger ▾' }), { relatedTarget: dialog });
    expect(screen.getByRole('dialog')).toBeTruthy();
  });
  it('under 640px it is a bottom sheet with a backdrop and a Close button', () => {
    setNarrow(true);
    mount();
    const r = openRow('Won row\\?');
    const btn = within(r).getByRole('button', { name: 'Safetyist · Stronger ▾' });
    fireEvent.click(btn);
    const dialog = screen.getByRole('dialog');
    expect(dialog.classList.contains('syn-reason-sheet')).toBe(true);
    expect(document.querySelector('.syn-sheet-backdrop')).not.toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(btn);
    fireEvent.click(btn);
    fireEvent.click(document.querySelector('.syn-sheet-backdrop') as HTMLElement);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('find in the debate (§4)', () => {
  const findFor = (query: string): PanelFind => {
    const view = buildSynthesisView({ synthesis: synthesis(), debaters: CAMPS });
    return { query, current: 0, offsets: synthesisFindOffsets(view, query).offsets };
  };
  it('counts the reason text the popover shows, and opens the popover for a match in it', () => {
    const view = buildSynthesisView({ synthesis: synthesis(), debaters: CAMPS });
    expect(synthesisFindOffsets(view, 'logical gaps').total).toBe(1);
    expect(synthesisFindOffsets(view, 'Why: the').total).toBe(0); // the prefix is no longer on screen
    mount({ find: findFor('logical gaps') });
    const dialog = screen.getByRole('dialog', { name: "Why the Safetyist's argument was stronger" });
    expect(dialog.querySelector('mark, .find-match, [data-find-current]')).not.toBeNull();
  });
  it('a match elsewhere leaves the popover closed', () => {
    mount({ find: findFor('Safe stance') });
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('survivors pinned (t/1679, Quality on #6427)', () => {
  const openPill = () => {
    const r = openRow('Won row\?');
    const btn = within(r).getByRole('button', { name: 'Safetyist · Stronger ▾' });
    return { r, btn };
  };
  it('a second click on the pill closes the popover', () => {
    mount();
    const { btn } = openPill();
    fireEvent.click(btn);
    expect(screen.getByRole('dialog')).toBeTruthy();
    fireEvent.click(btn);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(btn).toHaveAttribute('aria-expanded', 'false');
  });
  it('a mousedown inside the popover does not close it, one outside does', () => {
    mount();
    const { btn } = openPill();
    fireEvent.click(btn);
    const dialog = screen.getByRole('dialog');
    fireEvent.mouseDown(dialog.querySelector('.syn-reason-body') as HTMLElement);
    expect(screen.getByRole('dialog')).toBeTruthy();
    fireEvent.mouseDown(btn); // the pill itself is inside the wrapper too: its own click toggles
    expect(screen.getByRole('dialog')).toBeTruthy();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
  it('Escape closes the popover and does not reach outer handlers (the dialogs behind it keep their own Escape)', () => {
    mount();
    const { btn } = openPill();
    fireEvent.click(btn);
    const outer = vi.fn();
    document.addEventListener('keydown', outer);
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    document.removeEventListener('keydown', outer);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(outer).not.toHaveBeenCalled();
  });
  it('Escape with the popover closed is left alone', () => {
    mount();
    const { btn } = openPill();
    const outer = vi.fn();
    document.addEventListener('keydown', outer);
    fireEvent.keyDown(btn, { key: 'Escape' });
    document.removeEventListener('keydown', outer);
    expect(outer).toHaveBeenCalledTimes(1);
  });
  it('with no type chip the qualifier stands alone on its line; with neither, nothing', () => {
    mount({}, synthesis({
      areas_of_disagreement: [
        { point: 'Qualifier only?', bdi_layer: 'desire', positions: [] },
        { point: 'Neither?', positions: [] },
      ],
      preferences: [],
    }));
    const only = row('Qualifier only\?').querySelector('.syn-dispute-qual') as HTMLElement;
    expect([...only.children].map(c => c.className)).toEqual(['syn-about-inline']);
    expect(row('Neither\?').querySelector('.syn-dispute-qual')).toBeNull();
  });
  it('find opens the popover only for a match in the text it shows, not in the stripped prefix', () => {
    const view = buildSynthesisView({ synthesis: synthesis(), debaters: CAMPS });
    const find = (query: string): PanelFind => ({ query, current: 0, offsets: synthesisFindOffsets(view, query).offsets });
    mount({ find: find('Why: the') }); // only in 'Why: the Safetyist's argument ...', which is no longer on screen
    expect(screen.queryByRole('dialog')).toBeNull();
  });
  it('the bottom sheet is portalled to <body> (a size container would trap position: fixed) and stays open while focus is inside it', () => {
    setNarrow(true);
    mount();
    const { r, btn } = openPill();
    fireEvent.click(btn);
    const dialog = screen.getByRole('dialog');
    expect(r.contains(dialog)).toBe(false);
    expect(dialog.parentElement).toBe(document.body);
    dialog.focus();
    fireEvent.blur(btn, { relatedTarget: dialog });
    expect(screen.getByRole('dialog')).toBeTruthy();
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });
  it('the sheet and backdrop sit above the rail (z-index 201), with the dialogs (202)', () => {
    const css = readFileSync(resolve(__dirname, 'DisputeReason.css'), 'utf8'); // jsdom does not apply the stylesheet: pin the source
    expect(css).toMatch(/\.syn-sheet-backdrop \{[^}]*z-index: 202/);
    expect(css).toMatch(/\.syn-reason\.syn-reason-sheet \{[^}]*z-index: 203/);
  });
});
