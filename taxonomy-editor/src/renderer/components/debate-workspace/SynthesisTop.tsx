// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/809 (spec §12, human decision 2026-11-27): the synthesis panel sits at the top of the debate
// page, under the header and toolbar, only once a synthesis exists (nothing reserved before). The
// concluding entry stays in the transcript as a one-line pointer row. On by default since t/826.

import { useCallback, useMemo, useState } from 'react';
import type { TranscriptEntry } from '../../types/debate';
import { buildSynthesisView, type SynthesisView } from '@lib/debate/synthesisView';
import { hasStructuredSynthesis } from '@lib/debate/synthesisBrief';
import { synthesisFindOffsets } from './synthesisFind';
import { useWhyCamps, type WhyState } from './whyGrounding';
import { readCollapsed, writeCollapsed } from './synthesisStorage';
import { SynthesisPanelView, type PanelFind } from './SynthesisPanel';
import { SynthesisStaleNotice } from './SynthesisStaleNotice';
import { scrollWithin } from '../../utils/scrollWithin';

const TOP_ID = 'synthesis-v2-top';

interface DebateLike {
  id: string;
  active_povers?: readonly string[];
  topic?: { final?: string };
  transcript: readonly TranscriptEntry[];
  /** The debate's argument network (t/825): nodes and supports/attacks edges. */
  argument_network?: { nodes?: unknown; edges?: unknown } | null;
}

export interface SynthesisTopData { entry: TranscriptEntry; view: SynthesisView }

/** The structured synthesis of a debate that has concluded. Null otherwise
 *  (a running or failed synthesis reserves nothing). */
export function useSynthesisTop(debate: DebateLike | null | undefined): SynthesisTopData | null {
  const entry = debate ? findSynthesisEntry(debate.transcript) : null;
  const synthesis = entry?.metadata?.synthesis;
  const povers = debate?.active_povers?.join('|') ?? '';
  const topic = debate?.topic?.final;
  const argumentNetwork = debate?.argument_network;
  // t/848: a dispute position links to its statement only when that entry is in this debate.
  const transcriptIds = debate?.transcript.map(e => e.id).join('|') ?? '';
  return useMemo(
    () => (entry && synthesis
      ? { entry, view: buildSynthesisView({ synthesis, debaters: povers ? povers.split('|') : [], topic, argumentNetwork, transcriptIds: transcriptIds ? transcriptIds.split('|') : [] }) }
      : null),
    // `entry` changes identity only when the transcript entry does.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [synthesis, povers, topic, argumentNetwork, transcriptIds],
  );
}

export function findSynthesisEntry(transcript: readonly TranscriptEntry[]): TranscriptEntry | null {
  for (let i = transcript.length - 1; i >= 0; i--) {
    const e = transcript[i];
    // The same "has something to show" test the export uses: `{}` or a fully degraded synthesis keeps the
    // entry's own rendering (its stored conclusion text) instead of an empty panel and a pointer row.
    if (e.type === 'concluding' && hasStructuredSynthesis(e.metadata?.synthesis)) return e;
  }
  return null;
}

/** Find matches in the panel come first (it sits above the transcript). */
export function panelFindOffsets(top: SynthesisTopData | null, query: string, why?: WhyState): { total: number; offsets: Map<string, number> } {
  return top ? synthesisFindOffsets(top.view, query, why) : { total: 0, offsets: new Map() };
}

/** The Transcript heading (t/1195) is the target; a debate without one falls back to the first entry. */
function skipToTranscript(): void {
  const first = document.getElementById('debate-transcript-heading')
    ?? document.querySelector<HTMLElement>('.debate-transcript-column [id^="debate-entry-"]');
  if (!first) return;
  first.tabIndex = -1;
  scrollWithin(first, { block: 'start', behavior: 'auto' });
  first.focus({ preventScroll: true });
}

export function SynthesisTop({ top, debateId, transcript, findQuery, findCurrentIndex, onDebateTopic, debate }: {
  top: SynthesisTopData; debateId: string;
  /** t/1635: the debate, for the out-of-date notice (fact checks since the synthesis). */
  debate?: DebateLike; findQuery: string; findCurrentIndex: number;
  /** The debate's transcript, for the 'What this drew on' drawer (t/1201). */
  transcript?: readonly TranscriptEntry[];
  /** Opens the New Debate dialog on a question (t/824); the buttons are hidden without it. */
  onDebateTopic?: (topic: string) => void;
}) {
  const [collapsed, setCollapsed] = useState(() => readCollapsed(debateId));
  const toggle = useCallback(() => {
    setCollapsed(c => { writeCollapsed(debateId, !c); return !c; });
  }, [debateId]);
  const why = useWhyCamps(transcript);
  const { offsets } = useMemo(() => synthesisFindOffsets(top.view, findQuery, why), [top.view, findQuery, why]);
  const find: PanelFind | null = findQuery ? { query: findQuery, current: findCurrentIndex, offsets } : null;
  return (
    <div id={TOP_ID} tabIndex={-1} className="syn-top">
      <SynthesisPanelView
        view={top.view}
        debateId={debateId}
        transcript={transcript}
        find={find}
        collapsed={collapsed}
        onToggleCollapsed={toggle}
        onSkip={skipToTranscript}
        onDebateTopic={onDebateTopic}
        notice={debate ? <SynthesisStaleNotice debate={debate} /> : undefined}
      />
    </div>
  );
}

/** The concluding entry's place in the transcript: one line, no repeated content (spec §12). */
export function SynthesisPointerRow() {
  const back = (e: React.MouseEvent): void => {
    e.preventDefault();
    const el = document.getElementById(TOP_ID);
    if (!el) return;
    scrollWithin(el, { block: 'start', behavior: 'auto' });
    el.focus({ preventScroll: true });
  };
  return (
    <div className="syn-pointer">
      <span>Synthesis · shown at the top of this page</span>
      <a href={`#${TOP_ID}`} className="syn-nav-link" onClick={back}>Back to top</a>
    </div>
  );
}
