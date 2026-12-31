// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1856 (t/1855): a document or URL debate showed its raw URL as the heading. This drafts a readable title and a 2 to 4 sentence
// description once, right after the debate is created, through the renderer's own AI path (the same generate path, and on hosted
// the same anonymous spend and limit gates, as the glossary pass: debateGenerateText -> api.generateText, no bypass). The renderer
// has no usage routing, so the call uses the debate model, like the glossary pass. It never blocks creation and never fails it:
// every failure falls back to the source's own title or its address, with a WARN. A published community copy is skipped.
import { holdingDraftWork } from '../../../bridge/draftConfinement';
import { draftDebateTitle } from '@lib/debate/debateTitle';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { debateGenerateText } from './rateLimitRetry';

const TITLE_TIMEOUT_MS = 60_000;
const TITLE_MAX_TOKENS = 1024;
const TITLE_TEMPERATURE = 0.2;

function warnTitle(debateId: string, operation: string, error: unknown, recovery: string): void {
  const e = error as Error;
  getGlobalRecorder()?.record({
    type: 'system.error', debate_id: debateId, component: 'debate-store', level: 'warn',
    message: `${operation}: ${recovery}`,
    error: { name: e?.name ?? 'Error', message: String(error), stack: e?.stack },
  });
  console.warn(`[DebateTitle] ${operation}: ${recovery}`, error);
}

type DraftedTitle = NonNullable<Awaited<ReturnType<typeof draftDebateTitle>>>;

/** The debate with the draft stored on its topic; the session title is replaced only while it still equals the creation default (TL t/1855#4). */
function withDraft(current: any, drafted: DraftedTitle, creationTitle: string): any {
  const topic = {
    ...current.topic,
    title: drafted.title,
    title_provenance: drafted.provenance,
    ...(drafted.description ? { description: drafted.description } : {}),
    ...(drafted.model ? { title_model: drafted.model } : {}),
  };
  return { ...current, topic, ...(current.title === creationTitle ? { title: drafted.title } : {}) };
}

/** Another debate opened while the call was out, or a title arrived meanwhile: the draft is dropped. */
const isStale = (current: any, debateId: string): boolean => !current || current.id !== debateId || Boolean(current.topic?.title);

function draftInput(debate: any, model: string) {
  const debateId: string = debate.id;
  return {
    debateId,
    sourceType: debate.source_type,
    sourceRef: debate.source_ref,
    // t/2190 (PI D-159): a typed-topic debate drafts from the topic text itself (a topic of 60 characters or fewer makes no call); the others from the source.
    sourceContent: debate.source_type === 'topic' ? (debate.topic?.final ?? '') : debate.source_content,
    model,
    existing: { title: debate.topic?.title },
    generate: async (prompt: string) => {
      const r = await debateGenerateText('debate title', prompt, model, TITLE_TIMEOUT_MS, TITLE_TEMPERATURE, { maxTokens: TITLE_MAX_TOKENS });
      return { text: r.text, ...(r.servedModel ? { model: r.servedModel } : {}) };
    },
    warn: (operation: string, error: unknown, recovery: string) => warnTitle(debateId, operation, error, recovery),
  };
}

/**
 * Draft and store the title and description of the active debate. `creationTitle` is the `session.title` createDebate gave it. Never throws.
 */
async function runTitleDraft(get: () => any, set: (partial: any) => void, model: string, creationTitle: string): Promise<void> {
  try {
    const debate = get().activeDebate;
    // t/3809: a Test my draft debate sends nothing to a model before the author has checked its parts, so it keeps its creation title.
    if (get().communityReadOnly || !debate || debate.use === 'test_draft') return;
    // t/1908: a title and a description are short work; the backend's cheap tier (debateTiers.basic, same helper as the topic critique)
    // does it, on a backend the debate already has a key for. The server gates a per-call model by tier (t/1860).
    // A session with no model resolved yet (a test, a very early create) keeps the model it was given: getCritiqueModel reads the id and must not be handed undefined.
    // Loaded here, not at the top: modelConfig imports the store, which imports the session slice, which imports this file (a load-time cycle).
    const { getCritiqueModel } = await import('./modelConfig');
    const drafted = await draftDebateTitle(draftInput(debate, model ? getCritiqueModel(model) : model));
    if (!drafted || isStale(get().activeDebate, debate.id)) return;
    set({ activeDebate: withDraft(get().activeDebate, drafted, creationTitle) });
    await get().saveDebate('debateTitle');
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', debate_id: get().activeDebate?.id, component: 'debate-store', level: 'warn', message: 'Debate title: Non-critical, the debate keeps its creation title', error: { name: (err as Error)?.name ?? 'Error', message: String(err), stack: (err as Error)?.stack } });
    console.warn('[DebateTitle] Non-critical failure:', err);
  }
}

export const runInteractiveTitleDraft = holdingDraftWork(runTitleDraft); // t/3823
