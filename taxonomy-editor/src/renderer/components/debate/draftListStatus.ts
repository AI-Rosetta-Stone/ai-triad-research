// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/4021 (Design's words, t/4021#3): where a draft test stands, for its list row and its header. Never "Complete" or a
// tick when nothing was found: it would read as "your draft is fine".

import type { DraftListSummary } from '@lib/debate/draftTest/listSummary';

export interface DraftListStatus {
  /** `live` takes today's "In progress" style, `finished` today's finished one, the rest is neutral. */
  tone: 'live' | 'finished' | 'neutral';
  label: string;
  /** Takes the place of the turn count. */
  detail: string | null;
}

const passages = (n: number) => `passage${n === 1 ? '' : 's'}`;

function finished({ agenda, total, clear, problems, decided, untested }: DraftListSummary): DraftListStatus {
  // Nothing listed and not clear: a lost answer, opposition left off, or text changed since it was read.
  if (problems === 0 && !clear) return { tone: 'neutral', label: 'Check result', detail: 'Nothing listed. Open it to see why.' };
  if (problems === 0) {
    const tested = agenda === total ? `${agenda}` : `${agenda} of ${total}`;
    return { tone: 'finished', label: 'No objections', detail: `${tested} ${passages(total)} tested` };
  }
  const changes = untested > 0 ? ` · ${untested} change${untested === 1 ? '' : 's'} not tested` : '';
  const detail = `${decided} of ${problems} decided${changes}`;
  return decided < problems ? { tone: 'neutral', label: 'To decide', detail } : { tone: 'finished', label: 'All decided', detail };
}

/** `live`: a run of this debate is going on now, in this window. */
export function draftListStatus(draft: DraftListSummary, live: boolean): DraftListStatus {
  const { agenda, read } = draft;
  if (live) return { tone: 'live', label: 'Reading', detail: `Passage ${Math.min(read + 1, agenda)} of ${agenda}` };
  if (!draft.started) return { tone: 'neutral', label: 'Not started', detail: null };
  if (read < agenda) return { tone: 'neutral', label: 'Stopped', detail: `${read} of ${agenda} ${passages(agenda)} read` };
  return finished(draft);
}
