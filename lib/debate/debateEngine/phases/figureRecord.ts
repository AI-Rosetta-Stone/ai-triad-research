// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3394: writes into a turn's diagnostics the figures it states that nothing it was given states. It changes nothing in the turn.

import type { DebateEngineInternals } from '../internals.js';
import { checkFigures } from '../../unsupportedFigures.js';
import { getGlobalRecorder } from '../../../flight-recorder/index.js';

/** Every string in a saved object; its numbers (indexes, counts, scores) are not something a debater was told. */
function stringsIn(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  return value && typeof value === 'object' ? Object.values(value).flatMap(stringsIn) : [];
}

/**
 * What a figure may rest on: the topic and its background, the document, this turn's ideas block, the evidence retrieved for any turn so
 * far, and what the person wrote. Not the debaters' own words, so an invented figure stays listed each time it is repeated. Not the
 * request sent to the model either: its instructions and style examples carry figures of their own ("$2 an hour"), which support nothing.
 */
function givenTexts(engine: DebateEngineInternals, entryId: string): string[] {
  const { topic, document_analysis, transcript, diagnostics } = engine.session;
  const entries = diagnostics?.entries ?? {};
  const evidence = Object.values(entries).flatMap(e => (e.stage_diagnostics ?? []).filter(s => s.stage === 'evidence').map(s => s.raw_response));
  const typed = transcript.filter(e => e.speaker === 'user').map(e => e.content);
  return [topic.original, topic.final, topic.background, engine.config.sourceContent, ...stringsIn(document_analysis), entries[entryId]?.taxonomy_context, ...evidence, ...typed]
    .filter((text): text is string => !!text);
}

/** Call after the turn's own diagnostics are recorded: its evidence block is read from them. */
export function recordFigureCheck(engine: DebateEngineInternals, entryId: string, statement: string): void {
  try {
    const { found, unsupported } = checkFigures(statement, givenTexts(engine, entryId));
    engine.recordDiagnostic(entryId, { figures_found: found, unsupported_figures: unsupported });
    if (unsupported.length === 0) return;
    getGlobalRecorder()?.record({ type: 'turn.validate', component: 'figure-check', level: 'info', debate_id: engine.session.id, message: `${unsupported.length} of ${found} figures in a turn are in nothing it was given`, data: { entry_id: entryId, figures: unsupported.map(f => f.text) } });
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'figure-check', level: 'warn', debate_id: engine.session?.id, message: 'Figure check failed: this turn records no figures', error: { name: (err as Error).name ?? 'Error', message: String(err) } });
  }
}
