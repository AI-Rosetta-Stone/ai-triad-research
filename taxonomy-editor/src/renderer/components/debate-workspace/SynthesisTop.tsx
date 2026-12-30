// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/809 (spec §12, human decision 2026-11-27): the synthesis panel sits at the top of the debate
// page, under the header and toolbar, only once a synthesis exists (nothing reserved before). The
// concluding entry stays in the transcript as a one-line pointer row. On by default since t/826.

import { useMemo } from 'react';
import type { TranscriptEntry } from '../../types/debate';
import { buildSynthesisView, type SynthesisView } from '@lib/debate/synthesisView';
import { hasStructuredSynthesis } from '@lib/debate/synthesisBrief';
import { synthesisFindOffsets } from './synthesisFind';
import { useWhyCamps, type WhyState } from './whyGrounding';
import { SynthesisPanelView, type PanelFind } from './SynthesisPanel';
import { researchPlansOf } from './researchPlan';
import { notRaisedItems, type NotRaisedItem } from './notRaised';
import { DebateLeadImage, leadImageSourceOf } from './DebateLeadImage';
import { SynthesisStaleNotice } from './SynthesisStaleNotice';
import { SynthesisWriterLine } from './SynthesisWriterLine';
import { scrollWithin } from '../../utils/scrollWithin';
import { useTopic } from '../../topic/TopicProvider'; // t/2778: the view's camps come from this document's topic

const TOP_ID = 'synthesis-v2-top';

interface DebateLike {
  id: string;
  active_povers?: readonly string[];
  topic?: { final?: string };
  transcript: readonly TranscriptEntry[];
  /** The debate's argument network (t/825): nodes and supports/attacks edges. */
  argument_network?: { nodes?: unknown; edges?: unknown } | null;
  /** t/2243: the stored lead image (absent = none). */
  lead_image?: import('@lib/debate/leadImageCredit').LeadImage;
  /** t/3775: arguments nobody raised, written after the synthesis. */
  missing_arguments?: unknown;
}

export interface SynthesisTopData { entry: TranscriptEntry; view: SynthesisView; notRaised?: readonly NotRaisedItem[] }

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
  const camps = useTopic();
  const missing = debate?.missing_arguments;
  const notRaised = useMemo(() => notRaisedItems(missing, camps.camps), [missing, camps]);
  const built = useMemo(
    () => (entry && synthesis
      ? { entry, view: buildSynthesisView({ synthesis, debaters: povers ? povers.split('|') : [], topic, argumentNetwork, transcriptIds: transcriptIds ? transcriptIds.split('|') : [], camps }) }
      : null),
    // `entry` changes identity only when the transcript entry does.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [synthesis, povers, topic, argumentNetwork, transcriptIds, camps],
  );
  return useMemo(() => (built ? { ...built, notRaised } : null), [built, notRaised]);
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
  return top ? synthesisFindOffsets(top.view, query, why, top.notRaised) : { total: 0, offsets: new Map() };
}

/** The Report view's body (t/1768): the flat synthesis sections. Find matches inside it count from 0 (the Report is the only thing on the page). */
export function SynthesisTop({ top, debateId, transcript, findQuery, findCurrentIndex, onDebateTopic, debate, why }: {
  top: SynthesisTopData; debateId: string;
  /** t/1635: the debate, for the out-of-date notice (fact checks since the synthesis). */
  debate?: DebateLike; findQuery: string; findCurrentIndex: number;
  /** The debate's transcript, for the 'What this drew on' drawer (t/1201). */
  transcript?: readonly TranscriptEntry[];
  /** Opens the New Debate dialog on a question (t/824); the buttons are hidden without it. */
  onDebateTopic?: (topic: string) => void;
  /** The Why state the outline also reads. */
  why?: WhyState;
}) {
  const ownWhy = useWhyCamps(why ? undefined : transcript);
  const whyState = why ?? ownWhy;
  const { offsets } = useMemo(() => synthesisFindOffsets(top.view, findQuery, whyState, top.notRaised), [top.view, findQuery, whyState, top.notRaised]);
  const topic = useTopic();
  const plans = useMemo(() => researchPlansOf(top.entry.metadata?.synthesis, top.view.cruxes.length, topic), [top.entry, top.view, topic]);
  const find: PanelFind | null = findQuery ? { query: findQuery, current: findCurrentIndex, offsets } : null;
  return (
    <div id={TOP_ID} tabIndex={-1} className="syn-top">
      <SynthesisPanelView
        view={top.view}
        notRaised={top.notRaised}
        debateId={debateId}
        transcript={transcript}
        find={find}
        onDebateTopic={onDebateTopic}
        why={whyState}
        plans={plans}
        notice={<><SynthesisWriterLine metadata={top.entry.metadata} />{debate && <SynthesisStaleNotice debate={debate} />}</>}
        lead={debate ? <DebateLeadImage debateId={debate.id} leadImage={debate.lead_image} source={leadImageSourceOf(debate)} /> : undefined}
      />
    </div>
  );
}
