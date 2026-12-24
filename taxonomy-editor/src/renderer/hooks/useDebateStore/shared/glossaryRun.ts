// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1637 (t/1524): the interactive synthesis never ran the glossary pass (only lib DebateEngine did), so no interactive debate
// got an AI glossary. This runs lib's runGlossaryPass over the active debate through the renderer's own AI path and stores the
// result in session.glossary (the generated layer). It never touches the admin glossary file, never fails the synthesis (every
// failure and every dropped term is a WARN), and skips a published community copy. The renderer has no usage routing, so it uses
// the debate model and says so, as the engine does when usageDeps is unset (synthesisPipeline.ts runGlossaryPass).
import { runGlossaryPass } from '@lib/debate/glossaryPass';
import { isBuiltinTopic } from '@lib/debate/seatInfo';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { debateGenerateText } from './rateLimitRetry';
import { storeTopic } from './storeTopic';

const GLOSSARY_TIMEOUT_MS = 180_000; // as the engine's

function warnGlossary(debateId: string, operation: string, error: unknown, recovery: string): void {
  const e = error as Error;
  getGlobalRecorder()?.record({
    type: 'system.error', debate_id: debateId, component: 'debate-store', level: 'warn',
    message: `${operation}: ${recovery}`,
    error: { name: e?.name ?? 'Error', message: String(error), stack: e?.stack },
  });
  console.warn(`[Glossary] ${operation}: ${recovery}`, error);
}

export async function runInteractiveGlossaryPass(get: () => any, set: (partial: any) => void, model: string): Promise<void> {
  if (get().communityReadOnly) return;
  const debate = get().activeDebate;
  if (!debate || !Array.isArray(debate.transcript)) return;
  const debateId: string = debate.id;
  // t/1664: an empty transcript is a skipped pass, not a pass that found nothing; say so.
  if (debate.transcript.length === 0) { warnGlossary(debateId, 'Glossary pass', new Error('the transcript is empty'), 'The pass was skipped; the debate has no generated glossary'); return; }
  // Fallback taken: say so (entries name the debate model, not a synthesis.glossary usage's model).
  warnGlossary(debateId, 'Glossary pass', 'no usage routing in the renderer', `Using the debate model ${model} instead of the synthesis.glossary usage id`);
  try {
    const glossary = await runGlossaryPass({
      debateId,
      topic: debate.topic.final,
      otherTopic: !isBuiltinTopic(storeTopic()), // t/3132: another topic's prompt carries no AI example
      transcript: debate.transcript,
      model,
      generate: async (prompt) => {
        const r = await debateGenerateText('glossary pass', prompt, model, GLOSSARY_TIMEOUT_MS);
        return { text: r.text, ...(r.servedModel ? { model: r.servedModel } : {}) };
      },
      warn: (operation, error, recovery) => warnGlossary(debateId, operation, error, recovery),
      // eslint-disable-next-line no-console -- the count line is meant for the console (t/1720)
      info: (message) => console.info(`[Glossary] ${message}`), // t/1720: the count line reaches the console too, not only the flight recorder
    });
    const current = get().activeDebate;
    if (glossary && current && current.id === debateId) set({ activeDebate: { ...current, glossary } });
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', debate_id: debateId, component: 'debate-store', level: 'warn', message: 'Glossary pass: Non-critical, the synthesis is unaffected and the debate has no generated glossary', error: { name: (err as Error)?.name ?? 'Error', message: String(err), stack: (err as Error)?.stack } });
    console.warn('[Glossary] Glossary pass failed (non-blocking):', err);
  }
}
