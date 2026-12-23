// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1823 (Quality p/57#752, D and C): the shared markdown pipeline adds the glossary plugin when the debate has coined entries, entity
// rows, or both, and leaves it out when it has neither; and the synthesis find still works with no dispute strip.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderWithTopic as render } from '../../topic/testing';
import Markdown from 'react-markdown';
import type { GlossaryState } from './glossary/GlossaryContext';
import type { DebateGlossaryEntry } from './glossary/types';
import type { EntityRegistryRow } from '@lib/debate/entityMentions';

const state = vi.hoisted(() => ({ glossary: null as unknown }));
vi.mock('./glossary/GlossaryContext', () => ({ useGlossary: () => state.glossary }));

import { useDebateRemarkPlugins } from './debateRemark';
import { GLOSSARY_MATCH_CLASS } from './glossary/remarkGlossary';
import { findGlossaryMatches } from './glossary/matcher';
import { synthesisFindOffsets } from './synthesisFind';
import { buildSynthesisView } from '@lib/debate/synthesisView';

import { BUILTIN_AI_CONTEXT } from '@lib/topic/browser';   // t/2778: the synthesis view takes the topic's camps (condition 1)
const TEXT = 'We keep the merged design, says ASCAP.';
const coined: DebateGlossaryEntry = {
  id: 'g-merged', term: 'merged design', aliases: [], kind: 'text', definition: 'A shared plan.', origin: 'ai', source_turns: [1], updated_at: '',
};
const ascapRow: EntityRegistryRow = { id: 'org-ascap', name: 'ASCAP', entity_type: 'organization', status: 'approved' };

/** A glossary state with the given coined entries and entity rows; markMatches marks both, like the provider does. */
function glossaryOf(entries: DebateGlossaryEntry[], rows: EntityRegistryRow[]): GlossaryState {
  const entityRows = new Map(rows.map(r => [r.id, r]));
  const markMatches = (text: string) => {
    const out = findGlossaryMatches(text, entries);
    for (const r of rows) {
      const at = text.indexOf(r.name);
      if (at >= 0) out.push({ start: at, end: at + r.name.length, entryId: `ent:${r.id}` });
    }
    return out.sort((a, b) => a.start - b.start);
  };
  return { entries, admin: [], generated: entries, version: '', debateId: 'd1', community: false, reload: async () => {}, cards: {}, markMatches, entityRows, saveAdmin: async () => ({ version: '' }) } as unknown as GlossaryState;
}

function Prose({ text }: { text: string }) {
  return <Markdown remarkPlugins={useDebateRemarkPlugins()}>{text}</Markdown>;
}
const marked = (c: HTMLElement) => [...c.querySelectorAll(`span.${GLOSSARY_MATCH_CLASS}`)].map(s => [s.textContent, s.getAttribute('data-glossary-id')]);

beforeEach(() => { state.glossary = null; });

describe('useDebateRemarkPlugins (D): markdown prose marks what the debate defines', () => {
  it('coined entries only: the glossary plugin is added and the coined term is marked', () => {
    state.glossary = glossaryOf([coined], []);
    const { container } = render(<Prose text={TEXT} />);
    expect(marked(container)).toEqual([['merged design', 'g-merged']]);
  });

  it('entity rows only (no coined entries): the plugin is still added and the entity is marked', () => {
    state.glossary = glossaryOf([], [ascapRow]);
    const { container } = render(<Prose text={TEXT} />);
    expect(marked(container)).toEqual([['ASCAP', 'ent:org-ascap']]);
  });

  it('both: both are marked', () => {
    state.glossary = glossaryOf([coined], [ascapRow]);
    const { container } = render(<Prose text={TEXT} />);
    expect(marked(container)).toEqual([['merged design', 'g-merged'], ['ASCAP', 'ent:org-ascap']]);
  });

  it('neither, or no glossary at all: the plain debate pipeline, nothing marked', () => {
    let plugins: unknown = null;
    function Probe() { plugins = useDebateRemarkPlugins(); return null; }
    state.glossary = glossaryOf([], []);
    const a = render(<><Prose text={TEXT} /><Probe /></>);
    expect(marked(a.container)).toEqual([]);
    expect(plugins).toHaveLength(3); // a glossary with neither: gfm, colour, refs; no glossary plugin
    a.unmount();
    state.glossary = null;
    plugins = null;
    const b = render(<><Prose text={TEXT} /><Probe /></>);
    expect(marked(b.container)).toEqual([]);
    expect(plugins).toHaveLength(3);
  });
});

describe('synthesis find with no dispute strip (C)', () => {
  it('a synthesis with no disputes has no strip, and its text is still found', () => {
    const view = buildSynthesisView({ camps: BUILTIN_AI_CONTEXT,
      synthesis: {
        topic_resolution: { restated_question: 'Q?', where_it_landed: 'Landed on the merged design.', what_would_resolve_it: 'Data.' },
        argument_map: [], areas_of_agreement: [], areas_of_disagreement: [], preferences: [], cruxes: [], unresolved_questions: [],
      },
      debaters: ['accelerationist', 'safetyist', 'skeptic'],
    });
    expect(view.strip).toBeNull();
    const { total, offsets } = synthesisFindOffsets(view, 'merged design');
    expect(total).toBe(1);
    expect(offsets.get('bl')).toBe(0);
    expect([...offsets.keys()].some(k => k.startsWith('tile.'))).toBe(false);
  });
});
