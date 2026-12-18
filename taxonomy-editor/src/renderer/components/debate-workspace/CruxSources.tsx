// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2334 (Design t/2334#5, Comp-Linguist t/2334#3): `Sources cited (N)` on an empirical crux, and the block it opens. The documents are the ones cited by the
// statements where the camps state the crux's dispute (crux -> dispute -> those statements -> their citations). The block says, first and always, that the
// camps cited them and the synthesis did not choose them for this question; a fact-check shows only as the check of the statement that cites the document.

import { useContext, useEffect, useId, useMemo, useState } from 'react';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { ChevronDown, ChevronRight } from 'lucide-react';
import type { SynthesisView } from '@lib/debate/synthesisView';
import { useDebateStore } from '../../hooks/useDebateStore';
import { sourcesOfEntries, type DebateSource } from './debateSources';
import { DisputeEntriesContext } from './disputeEntries';
import { SourceRowView } from './DebateSourcesPanel';
import { SourceDocCard } from './StatementSourcesLine';
import './CruxSources.css';

export const CRUX_SOURCES_LABEL = 'Sources cited in this dispute';
export const CRUX_SOURCES_LIMIT = 'Documents the camps cited while arguing this dispute. The synthesis did not choose them for this question.';
const FIRST = 5;

type Crux = SynthesisView['cruxes'][number];

/** The documents for one crux: only an empirical crux with a linked dispute, and only the documents those statements cite. Empty means no button and no block. */
export function useCruxSources(crux: Crux): { sources: DebateSource[]; publicAudience: boolean } {
  const entryIds = useContext(DisputeEntriesContext).get(crux.disputeN ?? '');
  const debate = useDebateStore(s => s.activeDebate);
  const publicAudience = (debate as { audience?: string } | null)?.audience === 'general_public';
  const sources = useMemo(
    () => (crux.type === 'empirical' && entryIds ? sourcesOfEntries(debate, entryIds) : []),
    [crux.type, entryIds, debate],
  );
  return { sources, publicAudience };
}

export function CruxSourcesToggle({ count, open, controls, onToggle }: { count: number; open: boolean; controls: string; onToggle: () => void }) {
  return (
    <button type="button" className="btn btn-ghost btn-xs csb-toggle" aria-expanded={open} aria-controls={open ? controls : undefined} onClick={onToggle}>
      Sources cited ({count})
      {open ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
    </button>
  );
}

/** t/2559 (PI): a general_public line is a link-like button that opens the same source card as the Sources panel rows (Open document, or Search for it). A document
 *  with no recorded title (only its id) cannot be named to a general reader: it stays plain text and one WARN says so. */
export function PublicLine({ source }: { source: DebateSource }) {
  const [open, setOpen] = useState(false);
  const cardId = useId();
  const { doc } = source;
  const resolved = !doc.idLike && doc.title.trim() !== '';
  useEffect(() => {
    if (resolved) return;
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'crux-sources', level: 'warn', message: `Crux sources: document ${doc.docId} has no recorded title; shown as text, not a link`,
      error: { name: 'UnresolvedSource', message: 'source has no title', stack: '' },
    });
  }, [resolved, doc.docId]);
  const text = `Source: ${doc.title}${doc.year ? ` (${doc.year})` : ''}`;
  if (!resolved) return <li className="csb-public">{text}</li>;
  return (
    <li className="csb-public">
      <button type="button" className="csb-public-btn" aria-expanded={open} aria-controls={open ? cardId : undefined} onClick={() => setOpen(o => !o)}>{text}</button>
      {open && <SourceDocCard doc={doc} id={cardId} />}
    </li>
  );
}

export function CruxSourcesBlock({ id, sources, publicAudience }: { id: string; sources: DebateSource[]; publicAudience: boolean }) {
  const [all, setAll] = useState(false);
  const shown = all ? sources : sources.slice(0, FIRST);
  return (
    <section id={id} className="csb-block" aria-label={CRUX_SOURCES_LABEL}>
      <p className="csb-limit">{CRUX_SOURCES_LIMIT}</p>
      <ul className="dsp-list">
        {shown.map(s => (publicAudience ? <PublicLine key={s.doc.docId} source={s} /> : <SourceRowView key={s.doc.docId} source={s} showCamps />))}
      </ul>
      {sources.length > FIRST && (
        <button type="button" className="btn btn-ghost btn-xs csb-all" aria-expanded={all} onClick={() => setAll(a => !a)}>
          {all ? 'Show fewer' : `Show all ${sources.length}`}
        </button>
      )}
    </section>
  );
}
