// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2442 (Design t/2442#2): the `Research plan` button on an empirical crux: copy, copy and open Gemini or Claude, the visible notice, the failed-copy state.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render as rtlRender, screen, fireEvent, waitFor, within } from '@testing-library/react';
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
import { expandAllSections } from './expandAllSections.test-util';
import { researchPlansOf, GEMINI_URL, CLAUDE_URL } from './researchPlan';
import { PLAN_NOTICE, COPY_FAILED, copiedLine, openFailedLine } from './ResearchPlanBlock';

import { topicWrapper } from '../../topic/testing';
import { BUILTIN_AI_CONTEXT } from '@lib/topic/browser';   // t/2778: the synthesis view takes the topic's camps (condition 1)
// t/2778: the Why-tab hooks (whyGrounding) read useTopic(), so every render here runs inside a TopicProvider with the built-in AI context.
const render = ((ui: Parameters<typeof rtlRender>[0], options?: Parameters<typeof rtlRender>[1]) => rtlRender(ui, { ...options, wrapper: topicWrapper() })) as typeof rtlRender;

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
  const view = buildSynthesisView({ camps: BUILTIN_AI_CONTEXT, synthesis: s, debaters: CAMPS });
  const rendered = render(<SynthesisPanelView debateId="d1" view={view} plans={researchPlansOf(s, view.cruxes.length, BUILTIN_AI_CONTEXT)} />); expandAllSections(); return rendered;
}
const planText = buildResearchBrief(crux()).kind === 'brief' ? (buildResearchBrief(crux()) as { text: string }).text : '';
const planBtn = () => screen.getByRole('button', { name: 'Research plan' });

beforeEach(() => { clipboardWriteText.mockReset().mockResolvedValue(undefined); openExternal.mockReset().mockResolvedValue(undefined); record.mockClear(); });

describe('researchPlansOf (t/2442)', () => {
  it('keys the plan by the number the panel shows, skipping cruxes the panel skips', () => {
    const s = { cruxes: [crux(), 'junk', { question: '  ' }, crux({ question: 'Second?', type: 'VALUES' })] };
    const plans = researchPlansOf(s, 2, BUILTIN_AI_CONTEXT);
    expect([...plans.keys()]).toEqual(['C1', 'C2']);
    expect(plans.get('C1')?.kind).toBe('brief');
    expect(plans.get('C2')?.kind).toBe('note');
  });
  it('names no AI policy in a brief for another topic (t/2754)', () => {
    const harbour = { id: 'harbour', camps: [{ key: 'dredger', label: 'Dredger', prefix: 'drd' }, { key: 'keeper', label: 'Keeper', prefix: 'kpr' }], campKeys: ['dredger', 'keeper'] } as unknown as typeof BUILTIN_AI_CONTEXT;
    const plan = researchPlansOf({ cruxes: [crux()] }, 1, harbour).get('C1');
    expect(plan?.kind).toBe('brief');
    expect(plan?.text).not.toContain('AI-policy');
  });
  it('on a count mismatch offers no plan at all and records one WARN', () => {
    const plans = researchPlansOf({ cruxes: [crux()] }, 2, BUILTIN_AI_CONTEXT);
    expect(plans.size).toBe(0);
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ level: 'warn', component: 'research-plan' }));
  });
  it('no cruxes: an empty map, no WARN', () => {
    expect(researchPlansOf(undefined, 0, BUILTIN_AI_CONTEXT).size).toBe(0);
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
    expect(within(screen.getByRole('status')).queryByRole('link')).toBeNull(); // plain Copy opens nothing, so no link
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
    // the person always has the site's address, since the app cannot tell whether the browser blocked the tab
    const link = within(screen.getByRole('status')).getByRole('link', { name: new RegExp(`Open ${name}`) });
    expect(link.getAttribute('href')).toBe(url);
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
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
    // the component selects the text in an effect after the failure text renders, so under load it can land later
    await waitFor(() => expect(area.selectionEnd).toBe(planText.length));
    expect(area.selectionStart).toBe(0);
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ level: 'warn', component: 'research-plan' }));
    clipboardWriteText.mockClear();
    fireEvent.click(screen.getByRole('button', { name: /^Open Claude/ }));
    expect(openExternal).toHaveBeenCalledWith(CLAUDE_URL);
    expect(clipboardWriteText).not.toHaveBeenCalled(); // the plain links do not copy
  });

  it('when the site cannot be opened the plan is still copied, one WARN is recorded, and the status says so with a link to open by hand', async () => {
    openExternal.mockRejectedValue(new Error('The browser blocked opening a new tab'));
    mount([crux()]);
    fireEvent.click(planBtn());
    fireEvent.click(screen.getByRole('button', { name: /Copy and open Gemini/ }));
    const status = await screen.findByRole('status');
    await waitFor(() => expect(status).toHaveTextContent(openFailedLine('Gemini')));
    expect(clipboardWriteText).toHaveBeenCalledWith(planText);
    const link = within(status).getByRole('link', { name: /Open Gemini/ });
    expect(link.getAttribute('href')).toBe(GEMINI_URL);
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    expect(record.mock.calls.filter(c => c[0].level === 'warn' && c[0].component === 'research-plan')).toHaveLength(1);
    expect(status).not.toHaveTextContent(copiedLine('Gemini'));
  });

  it('the three buttons are disabled while a copy is pending, so a double click copies and opens once', async () => {
    let release!: () => void;
    clipboardWriteText.mockReturnValue(new Promise<void>(r => { release = r; }));
    mount([crux()]);
    fireEvent.click(planBtn());
    const gemini = screen.getByRole('button', { name: /Copy and open Gemini/ });
    fireEvent.click(gemini);
    fireEvent.click(gemini);
    for (const name of [/^Copy plan/, /Copy and open Gemini/, /Copy and open Claude/]) expect(screen.getByRole('button', { name })).toBeDisabled();
    release();
    await waitFor(() => expect(openExternal).toHaveBeenCalledTimes(1));
    expect(clipboardWriteText).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.getByRole('button', { name: /^Copy plan/ })).not.toBeDisabled());
  });

  it('a plain open link whose tab is refused does not throw an unhandled rejection', async () => {
    clipboardWriteText.mockRejectedValue(new Error('denied'));
    openExternal.mockRejectedValue(new Error('blocked'));
    mount([crux()]);
    fireEvent.click(planBtn());
    fireEvent.click(screen.getByRole('button', { name: /Copy and open Gemini/ }));
    fireEvent.click(await screen.findByRole('button', { name: /^Open Claude/ }));
    await waitFor(() => expect(record.mock.calls.filter(c => /plain open link/.test(c[0].message))).toHaveLength(1));
  });

  it('without plans (an older caller) no crux shows the button', () => {
    const s = synthesis([crux()]);
    render(<SynthesisPanelView debateId="d1" view={buildSynthesisView({ camps: BUILTIN_AI_CONTEXT, synthesis: s, debaters: CAMPS })} />); expandAllSections();
    expect(screen.queryByRole('button', { name: 'Research plan' })).toBeNull();
  });
});
