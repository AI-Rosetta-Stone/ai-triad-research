// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Quality's survivors on #6129 (p/57#410): the wiring of ClaimStrengthLine into the claim card, the 0.01 threshold of its
// change figure, 'n/a' as a no-target move, the ' or ' joiner of the strongest-arguments note, and the selected-pill border.

import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render as rtlRender, screen } from '@testing-library/react';
import { usePreferencesStore } from '../../store/preferencesStore';

vi.mock('../../utils/lineageMatcher', () => ({ extractLineageNames: () => [] }));
vi.mock('./VocabularyPanel', () => ({ LineageTermsView: () => null, VocabTermsView: () => null }));
vi.mock('./turnCollapse', () => ({ setTurnCollapsed: vi.fn() }));

import { StatementHowLayout } from './StatementHowLayout';
import { claimStrengthText } from './ClaimStrengthLine';
import { SynthesisPanelView } from './SynthesisPanel';
import { buildSynthesisView } from '@lib/debate/synthesisView';

import { topicWrapper } from '../../topic/testing';
import { BUILTIN_AI_CONTEXT } from '@lib/topic/browser';   // t/2778: the synthesis view takes the topic's camps (condition 1)
// t/2778: the Why-tab hooks (whyGrounding) read useTopic(), so every render here runs inside a TopicProvider with the built-in AI context.
const render = ((ui: Parameters<typeof rtlRender>[0], options?: Parameters<typeof rtlRender>[1]) => rtlRender(ui, { ...options, wrapper: topicWrapper() })) as typeof rtlRender;

const TRANSCRIPT = [{ id: 'e2', type: 'statement', speaker: 'safetyist', content: 'b', metadata: {} }] as never[];
const NODES = [{ id: 'AN-1', text: 'Safety claim', source_entry_id: 'e2', taxonomy_refs: [], base_strength: 0.94, computed_strength: 0.96 }] as never[];
const DEBATE = { transcript: TRANSCRIPT, argument_network: { nodes: NODES, edges: [] } } as never;

describe('ClaimRow renders the strength line (wiring)', () => {
  it('Advanced view: the claim card shows "Strength:"; Simple view does not', () => {
    usePreferencesStore.setState({ viewMode: 'advanced' });
    const { unmount } = render(<StatementHowLayout entry={TRANSCRIPT[0]} debate={DEBATE} />);
    const line = document.querySelector('#sh-claim-AN-1 .sh-claim-strength')!;
    expect(line.firstChild?.textContent! + line.querySelector('.sh-claim-strength-tail')!.textContent).toBe('Strength: Strong 0.96 (+0.02)');
    unmount();
    usePreferencesStore.setState({ viewMode: 'simple' });
    render(<StatementHowLayout entry={TRANSCRIPT[0]} debate={DEBATE} />);
    expect(document.querySelector('.sh-claim-strength')).toBeNull();
  });
});

describe('claimStrengthText change threshold', () => {
  it('a change of 0.02 shows; one under 0.01 is left out (exactly 0.01 is float-dependent, so not pinned)', () => {
    expect(claimStrengthText({ base_strength: 0.5, computed_strength: 0.52 })).toBe('Strength: Moderate 0.52 (+0.02)');
    expect(claimStrengthText({ base_strength: 0.5, computed_strength: 0.504 })).toBe('Strength: Moderate 0.50');
    expect(claimStrengthText({ base_strength: 0.5, computed_strength: 0.506 })).toBe('Strength: Moderate 0.51');
  });
});

describe('a move whose target is n/a', () => {
  it('shows no arrow', () => {
    usePreferencesStore.setState({ viewMode: 'advanced' });
    const entry = { ...TRANSCRIPT[0], metadata: { move_types: [{ move: 'DISTINGUISH', target: 'n/a' }] } } as never;
    render(<StatementHowLayout entry={entry} debate={{ ...(DEBATE as object), transcript: [entry] } as never} />);
    expect(screen.getByLabelText('Planned moves')).toBeTruthy();
    expect(screen.queryByText(/→/)).toBeNull();
  });
});

describe('Strongest arguments note, one of three camps has arguments', () => {
  it('names the other two with " or "', () => {
    const nodes = [
      { id: 'A1', text: 'Acc one', speaker: 'accelerationist', source_entry_id: 'e1', computed_strength: 0.9 },
      { id: 'A2', text: 'Acc two', speaker: 'accelerationist', source_entry_id: 'e2', computed_strength: 0.8 },
    ];
    const edges = [{ source: 'A2', target: 'A1', type: 'supports' }];
    const view = buildSynthesisView({ camps: BUILTIN_AI_CONTEXT,
      synthesis: { topic_resolution: { restated_question: 'Q?', where_it_landed: 'L' }, areas_of_agreement: [{ point: 'a' }], areas_of_disagreement: [], cruxes: [], unresolved_questions: [] },
      debaters: ['accelerationist', 'safetyist', 'skeptic'], argumentNetwork: { nodes, edges } as never,
    });
    render(<SynthesisPanelView debateId="d1" view={view} />);
    // Design p/14#353: 3 camps, 1 with arguments: the note names the other two (keys on the debate's camps).
    expect(document.querySelector('.syn-arg-none')?.textContent).toBe('No strongest argument from Safetyist or Skeptic.');
  });
});

describe('Strongest arguments note, a debate with one camp', () => {
  it('has no one to name, so no note', () => {
    const nodes = [
      { id: 'A1', text: 'Acc one', speaker: 'accelerationist', source_entry_id: 'e1', computed_strength: 0.9 },
      { id: 'A2', text: 'Acc two', speaker: 'accelerationist', source_entry_id: 'e2', computed_strength: 0.8 },
    ];
    const view = buildSynthesisView({ camps: BUILTIN_AI_CONTEXT,
      synthesis: { topic_resolution: { restated_question: 'Q?', where_it_landed: 'L' }, areas_of_agreement: [{ point: 'a' }], areas_of_disagreement: [], cruxes: [], unresolved_questions: [] },
      debaters: ['accelerationist'], argumentNetwork: { nodes, edges: [{ source: 'A2', target: 'A1', type: 'supports' }] } as never,
    });
    render(<SynthesisPanelView debateId="d1" view={view} />);
    expect(document.querySelector('.syn-arg-none')).toBeNull();
  });
});

describe('selected camp pill border (CSS pin)', () => {
  it('the selected pill has a firmer border than the track', () => {
    const css = readFileSync(join(import.meta.dirname, 'SynthesisPanel.css'), 'utf8');
    expect(css).toMatch(/\.syn-arg-tabs \.debate-mode-seg-active\s*\{[^}]*border-color:\s*var\(--text-secondary\)/);
  });
});
