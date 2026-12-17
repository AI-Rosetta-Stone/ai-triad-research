// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2442 (Design t/2442#2): the `Research plan` button on an empirical crux: copy, copy and open Gemini or Claude, the visible notice, the failed-copy state.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { buildSynthesisView } from '@lib/debate/synthesisView';
import { buildResearchBrief } from '@lib/debate/researchBrief';
import type { SynthesisCrux } from '@lib/debate/types/synthesis';

const { clipboardWriteText, openExternal, record } = vi.hoisted(() => ({ clipboardWriteText: vi.fn(), openExternal: vi.fn(), record: vi.fn() }));
vi.mock('@bridge', async (orig) => {
  const actual = await orig<typeof import('@bridge')>();
  return { ...actual, api: { ...actual.api, clipboardWriteText, openExternal } };
});
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record }) }));

import { SynthesisPanelView } from './SynthesisPanel';
import { researchPlansOf, GEMINI_URL, CLAUDE_URL } from './researchPlan';
import { PLAN_NOTICE, COPY_FAILED, copiedLine } from './ResearchPlanBlock';

const CAMPS = ['accelerationist', 'safetyist', 'skeptic'];
const crux = (over: Partial<SynthesisCrux> = {}): SynthesisCrux => ({
  question: 'Does retention increase self-censorship?', if_yes: 'The skeptic gains ground.', if_no: 'The safetyist gains ground.', type: 'EMPIRICAL', resolution_status: 'active', speakers: ['safetyist', 'skeptic'], ...over,
});
function synthesis(cruxes: SynthesisCrux[]) {
  return {
    topic_resolution: { restated_question: 'Q?', where_it_landed: 'Landed.', what_would_resolve_it: 'Data.' },
    argument_map: [], areas_of_agreement: [], areas_of_disagreement: [], preferences: [], cruxes, unresolved_questions: [],
  };
}
function mount(cruxes: SynthesisCrux[]) {
  const s = synthesis(cruxes);
  const view = buildSynthesisView({ synthesis: s, debaters: CAMPS });
  return render(<SynthesisPanelView debateId="d1" view={view} plans={researchPlansOf(s, view.cruxes.length)} />);
}
const planText = buildResearchBrief(crux()).kind === 'brief' ? (buildResearchBrief(crux()) as { text: string }).text : '';
const planBtn = () => screen.getByRole('button', { name: 'Research plan' });

beforeEach(() => { clipboardWriteText.mockReset().mockResolvedValue(undefined); openExternal.mockReset().mockResolvedValue(undefined); record.mockClear(); });

describe('researchPlansOf (t/2442)', () => {
  it('keys the plan by the number the panel shows, skipping cruxes the panel skips', () => {
    const s = { cruxes: [crux(), 'junk', { question: '  ' }, crux({ question: 'Second?', type: 'VALUES' })] };
    const plans = researchPlansOf(s, 2);
    expect([...plans.keys()]).toEqual(['C1', 'C2']);
    expect(plans.get('C1')?.kind).toBe('brief');
    expect(plans.get('C2')?.kind).toBe('note');
  });
  it('on a count mismatch offers no plan at all and records one WARN', () => {
    const plans = researchPlansOf({ cruxes: [crux()] }, 2);
    expect(plans.size).toBe(0);
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ level: 'warn', component: 'research-plan' }));
  });
  it('no cruxes: an empty map, no WARN', () => {
    expect(researchPlansOf(undefined, 0).size).toBe(0);
    expect(record).not.toHaveBeenCalled();
  });
});

describe('the Research plan button on a crux', () => {
  it('an empirical crux has the button, collapsed, with aria-expanded; a values and a definitional crux have none', () => {
    mount([crux(), crux({ question: 'What matters?', type: 'VALUES' }), crux({ question: 'What does X mean?', type: 'DEFINITIONAL' })]);
    expect(screen.getAllByRole('button', { name: 'Research plan' })).toHaveLength(1);
    expect(planBtn().getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText(PLAN_NOTICE)).toBeNull();
  });

  it('opening it shows the notice first, then Copy plan, Copy and open Gemini, Copy and open Claude; all three are described by the notice', () => {
    mount([crux()]);
    fireEvent.click(planBtn());
    expect(planBtn().getAttribute('aria-expanded')).toBe('true');
    const notice = screen.getByText(PLAN_NOTICE);
    const block = notice.closest('.rpl-block') as HTMLElement;
    const buttons = within(block).getAllByRole('button').map(b => b.textContent?.replace(/\s*↗/, '').trim());
    expect(buttons).toEqual(['Copy plan', 'Copy and open Gemini', 'Copy and open Claude']);
    for (const b of within(block).getAllByRole('button')) expect(b.getAttribute('aria-describedby')).toBe(notice.id);
    expect(planBtn().getAttribute('aria-controls')).toBe(block.id);
  });

  it('Copy plan copies the plan text, says so in a status line, and opens nothing', async () => {
    mount([crux()]);
    fireEvent.click(planBtn());
    fireEvent.click(screen.getByRole('button', { name: 'Copy plan' }));
    expect(await screen.findByRole('status')).toHaveTextContent(copiedLine(null));
    expect(clipboardWriteText).toHaveBeenCalledWith(planText);
    expect(openExternal).not.toHaveBeenCalled();
  });

  it.each([['Gemini', GEMINI_URL], ['Claude', CLAUDE_URL]])('Copy and open %s copies first, then opens that site with no prefilled text, and names it in the status line', async (name, url) => {
    mount([crux()]);
    fireEvent.click(planBtn());
    fireEvent.click(screen.getByRole('button', { name: new RegExp(`Copy and open ${name}`) }));
    await waitFor(() => expect(openExternal).toHaveBeenCalledTimes(1));
    expect(clipboardWriteText).toHaveBeenCalledWith(planText);
    expect(openExternal).toHaveBeenCalledWith(url);
    expect(clipboardWriteText.mock.invocationCallOrder[0]).toBeLessThan(openExternal.mock.invocationCallOrder[0]);
    expect(screen.getByRole('status')).toHaveTextContent(copiedLine(name));
  });

  it('a blocked clipboard opens no tab, shows the plan in a read-only selected text area with the failure line, and keeps two plain open links', async () => {
    clipboardWriteText.mockRejectedValue(new Error('denied'));
    mount([crux()]);
    fireEvent.click(planBtn());
    fireEvent.click(screen.getByRole('button', { name: /Copy and open Gemini/ }));
    expect(await screen.findByText(COPY_FAILED)).toBeTruthy();
    expect(openExternal).not.toHaveBeenCalled();
    const area = screen.getByRole('textbox', { name: 'Research plan text' }) as HTMLTextAreaElement;
    expect(area.readOnly).toBe(true);
    expect(area.value).toBe(planText);
    expect(area.selectionStart).toBe(0);
    expect(area.selectionEnd).toBe(planText.length);
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ level: 'warn', component: 'research-plan' }));
    clipboardWriteText.mockClear();
    fireEvent.click(screen.getByRole('button', { name: /^Open Claude/ }));
    expect(openExternal).toHaveBeenCalledWith(CLAUDE_URL);
    expect(clipboardWriteText).not.toHaveBeenCalled(); // the plain links do not copy
  });

  it('Show fewer closes every open plan', () => {
    mount([1, 2, 3, 4].map(i => crux({ question: `Question ${i}?` })));
    fireEvent.click(screen.getAllByRole('button', { name: 'Research plan' })[0]);
    expect(screen.getByText(PLAN_NOTICE)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Show 1 more cruxes/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Show fewer' }));
    expect(screen.queryByText(PLAN_NOTICE)).toBeNull();
  });

  it('without plans (an older caller) no crux shows the button', () => {
    const s = synthesis([crux()]);
    render(<SynthesisPanelView debateId="d1" view={buildSynthesisView({ synthesis: s, debaters: CAMPS })} />);
    expect(screen.queryByRole('button', { name: 'Research plan' })).toBeNull();
  });
});
