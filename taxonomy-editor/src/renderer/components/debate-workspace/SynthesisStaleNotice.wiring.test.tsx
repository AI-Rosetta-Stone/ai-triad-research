// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1635 (Quality survivors on #6372): the notice is wired into the synthesis panel (SynthesisTop -> SynthesisPanelView -> PanelHeader), sits
// between the heading and the section links, and its Go to fact checks, busy and focus behaviour.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render as rtlRender, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { buildSynthesisView } from '@lib/debate/synthesisView';
import { SynthesisPanelView } from './SynthesisPanel';
import { SynthesisTop, type SynthesisTopData } from './SynthesisTop';
import { resetStaleFailures } from './SynthesisStaleNotice';

import { topicWrapper } from '../../topic/testing';
import { BUILTIN_AI_CONTEXT } from '@lib/topic/browser';   // t/2778: the synthesis view takes the topic's camps (condition 1)
// t/2778: the Why-tab hooks (whyGrounding) read useTopic(), so every render here runs inside a TopicProvider with the built-in AI context.
const render = ((ui: Parameters<typeof rtlRender>[0], options?: Parameters<typeof rtlRender>[1]) => rtlRender(ui, { ...options, wrapper: topicWrapper() })) as typeof rtlRender;

const mockStore: Record<string, any> = { activeDebate: null, debateGenerating: null, debateError: null, requestSynthesis: vi.fn() };
vi.mock('../../hooks/useDebateStore', () => ({
  useDebateStore: Object.assign((selector: any) => selector(mockStore), { getState: () => mockStore }),
}));
vi.mock('./anonReadOnly', () => ({ useAnonReadOnly: () => false, ANON_READ_ONLY_LINE: 'Sign in to continue.' }));

const e = (id: string, type: string) => ({ id, type, speaker: 'x', content: '' }) as any;
const debate = (checks = 2) => ({ id: 'd1', transcript: [e('a', 'opening'), e('s', 'concluding'), ...Array.from({ length: checks }, (_, i) => e(`f${i}`, 'fact-check'))] }) as any;
const view = buildSynthesisView({ camps: BUILTIN_AI_CONTEXT,
  synthesis: { topic_resolution: { restated_question: 'Q', where_it_landed: 'L', what_would_resolve_it: 'R' }, argument_map: [], areas_of_agreement: [{ point: 'a', povers: ['skeptic'] }], areas_of_disagreement: [], preferences: [], cruxes: [], unresolved_questions: ['Who?'] },
  debaters: ['skeptic'],
});
const top: SynthesisTopData = { entry: e('s', 'concluding'), view };

beforeEach(() => {
  resetStaleFailures();
  localStorage.clear();
  Object.assign(mockStore, { activeDebate: null, debateGenerating: null, debateError: null, requestSynthesis: vi.fn(async () => {}) });
});

describe('the notice is wired into the panel', () => {
  it('SynthesisTop passes the debate down: the notice shows at the top of the panel, above the Conclusions', () => {
    const { container } = render(<SynthesisTop top={top} debateId="d1" findQuery="" findCurrentIndex={0} debate={debate()} />);
    const notice = container.querySelector('[data-testid="synthesis-stale"]');
    expect(notice).not.toBeNull();
    const panel = container.querySelector('.syn-panel')!;
    expect(panel.contains(notice)).toBe(true);
    const conclusions = panel.querySelector('[data-syn-heading="conclusions"]')!;
    expect(notice!.compareDocumentPosition(conclusions) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
  it('SynthesisTop without a debate shows no notice', () => {
    const { container } = render(<SynthesisTop top={top} debateId="d1" findQuery="" findCurrentIndex={0} />);
    expect(container.querySelector('[data-testid="synthesis-stale"]')).toBeNull();
  });
  it('SynthesisPanelView draws the notice it is given', () => {
    render(<SynthesisPanelView debateId="d1" view={view} notice={<p data-testid="given">hello</p>} />);
    expect(screen.getByTestId('given')).toBeTruthy();
  });
});

describe('Go to fact checks, busy and focus', () => {
  it('Go to fact checks scrolls to the FIRST fact check after the synthesis and focuses it', async () => {
    const scroller = document.createElement('div'); scroller.className = 'debate-scroll-content';
    const scroll = vi.fn(); scroller.scrollTo = scroll as never;
    Object.defineProperty(scroller, 'scrollHeight', { value: 2000, configurable: true }); Object.defineProperty(scroller, 'clientHeight', { value: 400, configurable: true }); // scrollable, or scrollWithin skips it (t/1667)
    const target = document.createElement('div');
    target.id = 'debate-entry-f0';
    const other = document.createElement('div'); other.id = 'debate-entry-f1';
    scroller.append(target, other);
    document.body.append(scroller);
    render(<SynthesisTop top={top} debateId="d1" findQuery="" findCurrentIndex={0} debate={debate()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Go to fact checks' }));
    await act(async () => { await new Promise(r => requestAnimationFrame(() => r(null))); }); // the link waits a frame for the card to be on the page (t/1768)
        expect(scroll).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(target);
    scroller.remove();
  });
  it('while the request runs the button is disabled and reads Regenerating…; it comes back after', async () => {
    let finish: () => void = () => {};
    mockStore.requestSynthesis = vi.fn(() => new Promise<void>(r => { finish = r; }));
    mockStore.activeDebate = debate();
    render(<SynthesisTop top={top} debateId="d1" findQuery="" findCurrentIndex={0} debate={debate()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Regenerate synthesis' }));
    const busy = await screen.findByRole('button', { name: 'Regenerating…' });
    expect((busy as HTMLButtonElement).disabled).toBe(true);
    await act(async () => { finish(); });
    await waitFor(() => expect((screen.getByRole('button', { name: /Regenerat/ }) as HTMLButtonElement).disabled).toBe(false));
  });
  it('the button is disabled while another model call is generating', () => {
    mockStore.debateGenerating = { kind: 'turn' };
    render(<SynthesisTop top={top} debateId="d1" findQuery="" findCurrentIndex={0} debate={debate()} />);
    expect((screen.getByRole('button', { name: 'Regenerate synthesis' }) as HTMLButtonElement).disabled).toBe(true);
  });
  it('after a successful regenerate focus moves to the At a glance heading (the first of the Report)', async () => {
    mockStore.activeDebate = debate();
    mockStore.requestSynthesis = vi.fn(async () => { mockStore.activeDebate = debate(0); });
    render(<SynthesisTop top={top} debateId="d1" findQuery="" findCurrentIndex={0} debate={debate()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Regenerate synthesis' }));
    await waitFor(() => expect(document.activeElement?.tagName).toBe('H3'));
    expect(document.activeElement?.textContent).toBe('At a glance');
  });
});
