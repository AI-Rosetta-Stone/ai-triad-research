// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1893: an opened dispute row with no positions still shows the reason, rationale, what would change it and resolvability; a row with nothing to show has no caret.

import { describe, it, expect } from 'vitest';
import { render as rtlRender, screen, fireEvent } from '@testing-library/react';
import { DisputeExtras, MAP_DERIVED_NOTE } from './DisputeExtras';
import { SynthesisPanelView } from './SynthesisPanel';
import { expandAllSections } from './expandAllSections.test-util';
import { buildSynthesisView, type DisputeCardView } from '@lib/debate/synthesisView';

import { topicWrapper } from '../../topic/testing';
import { BUILTIN_AI_CONTEXT } from '@lib/topic/browser';   // t/2778: the synthesis view takes the topic's camps (condition 1)
// t/2778: the Why-tab hooks (whyGrounding) read useTopic(), so every render here runs inside a TopicProvider with the built-in AI context.
const render = ((ui: Parameters<typeof rtlRender>[0], options?: Parameters<typeof rtlRender>[1]) => rtlRender(ui, { ...options, wrapper: topicWrapper() })) as typeof rtlRender;

const base = { n: 'D1', point: 'P', type: null, about: null, verdict: { kind: 'none' }, why: null, rationale: null, whatWouldChange: null, resolvability: null, positions: [], unmatched: false } as unknown as DisputeCardView;

describe('DisputeExtras (t/1893)', () => {
  it('renders each present line with its label and none when empty', () => {
    const { container, rerender } = render(<DisputeExtras d={base} whyInPill={false} />);
    expect(container.innerHTML).toBe('');
    rerender(<DisputeExtras d={{ ...base, rationale: 'Because.', whatWouldChange: 'New data.', resolvability: 'Empirical' }} whyInPill={false} />); // resolvability is data only: no line
    expect(container.querySelector('.syn-dispute-rationale')?.textContent).toBe('Because.'); // the rationale is a paragraph (the tier-3 disclosure's label names it)
    expect([...container.querySelectorAll('dt')].map(e => e.textContent)).toEqual(['What would change it']);
    expect([...container.querySelectorAll('dd')].map(e => e.textContent)).toEqual(['New data.']);
  });

  it('shows Why unless the winning pill already carries it', () => {
    const d = { ...base, why: 'Why: the safetyist case holds.' };
    const { container, rerender } = render(<DisputeExtras d={d} whyInPill={false} />);
    expect(container.querySelector('dt')?.textContent).toBe('Why');
    rerender(<DisputeExtras d={d} whyInPill />);
    expect(container.innerHTML).toBe('');
  });
});

describe('the map-derived note (t/1895)', () => {
  it('shows for a dispute derived from the argument map, even with no other lines, and not otherwise', () => {
    const { container, rerender } = render(<DisputeExtras d={{ ...base, derivedFrom: 'argument_map' }} whyInPill={false} />);
    expect(container.querySelector('.syn-dispute-note')?.textContent).toBe(MAP_DERIVED_NOTE);
    rerender(<DisputeExtras d={{ ...base, derivedFrom: 'argument_map', rationale: 'R.' }} whyInPill={false} />);
    expect(container.querySelector('.syn-dispute-note')).not.toBeNull();
    expect(container.querySelector('.syn-dispute-rationale')?.textContent).toBe('R.');
    rerender(<DisputeExtras d={{ ...base, rationale: 'R.' }} whyInPill={false} />);
    expect(container.querySelector('.syn-dispute-note')).toBeNull();
  });
});

describe('a dispute row in the panel (t/1893)', () => {
  const view = buildSynthesisView({ camps: BUILTIN_AI_CONTEXT,
    synthesis: { areas_of_disagreement: [
      { id: 'd1', point: 'Has extras', resolvability: 'Empirical' },
      { id: 'd2', point: 'Has nothing' },
    ] },
    debaters: ['accelerationist', 'safetyist', 'skeptic'],
  });
  it('a row with no positions shows its extra lines when open', () => {
    render(<SynthesisPanelView debateId="d1" view={view} />); expandAllSections();
    const toggles = [...document.querySelectorAll('.syn-dispute-toggle')];
    expect(toggles).toHaveLength(2);
    if (toggles[0].getAttribute('aria-expanded') !== 'true') fireEvent.click(toggles[0]);
    expect(screen.queryByText('Resolvability')).toBeNull(); expect(screen.queryByText('Empirical')).toBeNull(); // the top sentence says it
  });
});

describe('whyInPill comes from the winning position (Quality p/19#112)', () => {
  const viewWith = (positions: unknown[]) => buildSynthesisView({ camps: BUILTIN_AI_CONTEXT,
    synthesis: {
      argument_map: [{ claim_id: 'C1', claimant: 'skeptic' }, { claim_id: 'C2', claimant: 'safetyist' }],
      areas_of_disagreement: [{ id: 'd1', point: 'Does it work?', type: 'EMPIRICAL', positions }],
      preferences: [{ conflict: 'Does it work?', claim_ids: ['C1', 'C2'], prevails: 'C2', criterion: 'empirical_evidence', rationale: 'Because.' }],
    },
    debaters: ['accelerationist', 'safetyist', 'skeptic'],
  });
  const extraLabels = (): (string | null)[] => [...document.querySelectorAll('.syn-dispute-extra dt')].map(e => e.textContent);

  it('with a position for the winner, its pill carries the reason and the extras do not repeat Why', () => {
    render(<SynthesisPanelView debateId="d1" view={viewWith([{ pover: 'safetyist', stance: 'Yes.' }, { pover: 'skeptic', stance: 'No.' }])} />); expandAllSections();
    expect(document.querySelector('.syn-dispute-rationale')).not.toBeNull(); // the rationale is a paragraph now; its disclosure's label names it
    expect(extraLabels()).not.toContain('Why');
  });

  it('with no position for the winner, the extras show Why', () => {
    render(<SynthesisPanelView debateId="d1" view={viewWith([])} />); expandAllSections();
    expect(extraLabels()).toContain('Why');
  });
});
