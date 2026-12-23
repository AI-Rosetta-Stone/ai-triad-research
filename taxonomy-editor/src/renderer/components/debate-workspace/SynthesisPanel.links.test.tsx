// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/848 (spec §13.9): each side of a dispute in Read both sides links to the statement where the camp
// said it, only when the position carries a validated entry_id that is in the loaded debate.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render as rtlRender, screen, fireEvent } from '@testing-library/react';
import { SynthesisPanelView } from './SynthesisPanel';
import { expandAllSections } from './expandAllSections.test-util';
import { buildSynthesisView } from '@lib/debate/synthesisView';
import { isTurnCollapsed, resetTurnCollapse } from './turnCollapse';
import { registerViewSwitcher } from './viewSwitcher';
vi.mock('../../utils/scrollWithin', async (orig) => {
  const actual = await orig<typeof import('../../utils/scrollWithin')>();
  return { ...actual, scrollWithin: vi.fn(actual.scrollWithin) };
});
import { scrollWithin } from '../../utils/scrollWithin';

import { topicWrapper } from '../../topic/testing';
import { BUILTIN_AI_CONTEXT } from '@lib/topic/browser';   // t/2778: the synthesis view takes the topic's camps (condition 1)
// t/2778: the Why-tab hooks (whyGrounding) read useTopic(), so every render here runs inside a TopicProvider with the built-in AI context.
const render = ((ui: Parameters<typeof rtlRender>[0], options?: Parameters<typeof rtlRender>[1]) => rtlRender(ui, { ...options, wrapper: topicWrapper() })) as typeof rtlRender;

const CAMPS = ['accelerationist', 'safetyist', 'skeptic'];

const synthesis = {
  topic_resolution: { restated_question: 'Q?', where_it_landed: 'It landed.' },
  areas_of_agreement: [],
  areas_of_disagreement: [{
    point: 'Does it work?', type: 'EMPIRICAL',
    positions: [
      { pover: 'accelerationist', stance: 'Held-out evaluations show the gains are real', entry_id: 'e1' },
      { pover: 'skeptic', stance: 'Most reported jumps come from contamination', entry_id: 'e-not-in-debate' },
      { pover: 'safetyist', stance: 'Narrow gains compound when deployed as agents' },
    ],
  }],
  cruxes: [],
  unresolved_questions: [],
};

// Five turns, so the oldest starts collapsed under the t/783 rule.
const turns = ['e0', 'e1', 'e2', 'e3', 'e4'].map(id => ({ id, type: 'statement' }));

function renderPanel(transcriptIds: string[] | undefined) {
  const view = buildSynthesisView({ camps: BUILTIN_AI_CONTEXT, synthesis, debaters: CAMPS, transcriptIds });
  render(<SynthesisPanelView debateId="d848" view={view} />); expandAllSections();
  // t/1154: the dispute rows replace Read both sides; the first (here the only) row starts open.
}

afterEach(() => { resetTurnCollapse(); vi.restoreAllMocks(); });

describe('Show in transcript on dispute positions (spec 13.9, t/848)', () => {
  it('shows a link only for a position whose entry is in the loaded debate', () => {
    renderPanel(turns.map(t => t.id));
    const links = screen.getAllByRole('link', { name: /^Show in transcript:/ });
    expect(links.map(l => l.getAttribute('aria-label'))).toEqual(['Show in transcript: Held-out evaluations show the gains are']);
    expect(links[0].getAttribute('href')).toBe('#debate-entry-e1');
  });

  it('shows no link in an old debate (no transcript ids, so no position carries one)', () => {
    renderPanel(undefined);
    expect(screen.queryByRole('link', { name: /^Show in transcript:/ })).toBeNull();
  });

  it('opens a collapsed statement, then scrolls to it and outlines it', () => {
    renderPanel(turns.map(t => t.id));
    expect(isTurnCollapsed('d848', turns, 'e1')).toBe(true);
    const target = document.createElement('div');
    target.id = 'debate-entry-e1';
    document.body.appendChild(target);
    vi.mocked(scrollWithin).mockClear();
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => { cb(0); return 0; });
    fireEvent.click(screen.getByRole('link', { name: /^Show in transcript: Held-out/ }));
    expect(isTurnCollapsed('d848', turns, 'e1')).toBe(false);
    // t/2523: the test card has no text to match, so the whole card is shown and outlined, with the note.
    expect(target.classList.contains('stmt-landed')).toBe(true);
    expect(target.querySelector('.debate-reveal-note')).not.toBeNull();
    target.remove();
  });

  it('t/1789: with no card on the page (the Report) it asks for the Transcript, then lands once the card is mounted', () => {
    renderPanel(turns.map(t => t.id));
    const switcher = vi.fn();
    const off = registerViewSwitcher(switcher);
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => { frames.push(cb); return frames.length; });
    vi.mocked(scrollWithin).mockClear();
    fireEvent.click(screen.getByRole('link', { name: /^Show in transcript: Held-out/ }));
    expect(switcher).toHaveBeenCalledWith('transcript');
    expect(scrollWithin).not.toHaveBeenCalled();
    const target = document.createElement('div');
    target.id = 'debate-entry-e1';
    document.body.appendChild(target);
    frames.shift()?.(0);
    frames.shift()?.(0);
    // t/2523: the test card has no text to match, so the whole card is shown and outlined, with the note.
    expect(target.classList.contains('stmt-landed')).toBe(true);
    expect(target.querySelector('.debate-reveal-note')).not.toBeNull();
    target.remove();
    off();
  });
});
