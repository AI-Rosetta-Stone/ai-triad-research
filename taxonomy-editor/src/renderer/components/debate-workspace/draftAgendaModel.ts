// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3797 (spec 4.2, rules t/3770#6): what each line of the agenda says. The sort is a first reading made before any debate; it skips nothing
// and never says a part is safe.

import type { DraftPart, DraftTest } from '@lib/debate/draftTest/types';

export interface AgendaLine {
  part: DraftPart;
  /** The part's number in the draft (1-based). */
  number: number;
  status: string;
  textChanged: boolean;
  /** Problems still listed (set-aside ones not counted); shown only for a finished part. */
  problems: number;
}

export interface AgendaView {
  onAgenda: AgendaLine[];
  takenOff: AgendaLine[];
  /** Ids of the agenda parts "run all" would debate, in agenda order. */
  notStarted: string[];
}

/** The first reading of a part not yet debated; null when it was not sorted. */
export function firstReading(part: DraftPart): string | null {
  const answers = Object.values(part.sort ?? {});
  if (answers.length === 0) return null;
  const objecting = answers.filter(a => a === 'objection').length;
  const asking = answers.filter(a => a === 'condition').length;
  const said = [
    objecting > 0 ? `${objecting} ${objecting === 1 ? 'viewpoint objects' : 'viewpoints object'}` : '',
    asking > 0 ? `${asking} ${asking === 1 ? 'asks' : 'ask'} a condition` : '',
  ].filter(Boolean).join(', ');
  return `First reading, before any debate: ${said || 'no objection raised yet. That does not show the part is safe'}.`;
}

function statusOf(part: DraftPart, problems: number, textChanged: boolean): string {
  if (part.state === 'running') return 'Running';
  if (part.state === 'stopped') return 'Stopped before the end';
  if (part.state === 'done') {
    const done = `Done · ${problems} ${problems === 1 ? 'problem' : 'problems'}`;
    return textChanged ? `${done} · Text changed since debated` : done;
  }
  const reading = firstReading(part);
  return reading ? `Not started. ${reading}` : 'Not started';
}

export function agendaViewOf(draft: DraftTest): AgendaView {
  const lines = new Map(draft.parts.map((part, i) => {
    const textChanged = part.debated_text !== undefined && part.debated_text !== part.text;
    const problems = (part.problems ?? []).filter(p => p.answer?.kind !== 'not_a_problem').length;
    return [part.id, { part, number: i + 1, textChanged, problems, status: statusOf(part, problems, textChanged) }];
  }));
  const onAgenda = draft.agenda.map(id => lines.get(id)).filter((l): l is AgendaLine => !!l);
  return {
    onAgenda,
    takenOff: [...lines.values()].filter(l => !draft.agenda.includes(l.part.id)),
    notStarted: onAgenda.filter(l => l.part.state === 'not_started').map(l => l.part.id),
  };
}
