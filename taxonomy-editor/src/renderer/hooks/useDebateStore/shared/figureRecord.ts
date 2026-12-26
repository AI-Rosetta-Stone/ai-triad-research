// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3398: the app's copy of lib/debate/debateEngine/phases/figureRecord.ts. It lists, in a turn's diagnostics, the figures the turn
// states that nothing it was given states. It changes nothing in the turn.

import { checkFigures } from '@lib/debate/unsupportedFigures';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import type { DebateSession, EntryDiagnostics } from '../../../types/debate';

/** Every string in a saved object; its numbers (indexes, counts, scores) are not something a debater was told. */
function stringsIn(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  return value && typeof value === 'object' ? Object.values(value).flatMap(stringsIn) : [];
}

/** What a figure may rest on: the topic, the document, this turn's ideas block, the evidence retrieved for any turn so far, and what the
 *  person wrote. Not the debaters' own words, and not the request sent to the model (its examples carry figures of their own). */
function givenTexts(debate: DebateSession, entries: Record<string, EntryDiagnostics>, entryId: string): string[] {
  const { topic, source_content, document_analysis, transcript } = debate;
  const evidence = Object.values(entries).flatMap((e) => (e.stage_diagnostics ?? []).filter((s) => s.stage === 'evidence').map((s) => s.raw_response));
  const typed = transcript.filter((e) => e.speaker === 'user').map((e) => e.content);
  return [topic.original, topic.final, topic.background, source_content, ...stringsIn(document_analysis), entries[entryId]?.taxonomy_context, ...evidence, ...typed]
    .filter((text): text is string => !!text);
}

/** Writes `figures_found` and `unsupported_figures` onto `entries[entryId]` when `data` records a debater's turn (it carries the model's reply).
 *  A turn the lookahead step rewrote gets neither: the rewrite runs the pipeline again and retrieves evidence that is not saved, so a
 *  figure from it would be listed as unsupported, and the first version's numbers describe text the turn no longer has. */
export function recordFigureCheck(debate: DebateSession, entries: Record<string, EntryDiagnostics>, entryId: string, data: Partial<EntryDiagnostics>): void {
  if (data.raw_response === undefined && data.lookahead === undefined) return;
  try {
    const turn = debate.transcript.find((e) => e.id === entryId);
    if (!turn || turn.speaker === 'user' || (turn.type !== 'opening' && turn.type !== 'statement')) return;
    if ((turn.metadata as { lookahead_regenerated?: boolean } | undefined)?.lookahead_regenerated) {
      delete entries[entryId].figures_found;
      delete entries[entryId].unsupported_figures;
      return;
    }
    if (data.raw_response === undefined) return;
    const { found, unsupported } = checkFigures(turn.content, givenTexts(debate, entries, entryId));
    entries[entryId] = { ...entries[entryId], figures_found: found, unsupported_figures: unsupported };
    if (unsupported.length === 0) return;
    getGlobalRecorder()?.record({ type: 'turn.validate', component: 'figure-check', level: 'info', debate_id: debate.id, message: `${unsupported.length} of ${found} figures in a turn are in nothing it was given`, data: { entry_id: entryId, figures: unsupported.map((f) => f.text) } });
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'figure-check', level: 'warn', debate_id: debate.id, message: 'Figure check failed: this turn records no figures', error: { name: (err as Error).name ?? 'Error', message: String(err) } });
  }
}
