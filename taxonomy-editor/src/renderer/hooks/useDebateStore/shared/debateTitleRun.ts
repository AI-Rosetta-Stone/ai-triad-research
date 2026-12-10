// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1856 (t/1855): a document or URL debate showed its raw URL as the heading. This drafts a readable title and a 2 to 4 sentence
// description once, right after the debate is created, through the renderer's own AI path (the same generate path, and on hosted
// the same anonymous spend and limit gates, as the glossary pass: debateGenerateText -> api.generateText, no bypass). The renderer
// has no usage routing, so the call uses the debate model, like the glossary pass. It never blocks creation and never fails it:
// every failure falls back to the source's own title or its address, with a WARN. A published community copy is skipped.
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

/**
 * Draft and store the title and description of the active debate. `creationTitle` is the `session.title` createDebate gave it: the session
 * title is replaced only while it still equals that default, so a title the user typed or edited meanwhile is never overwritten (TL t/1855#4).
 */
export async function runInteractiveTitleDraft(get: () => any, set: (partial: any) => void, model: string, creationTitle: string): Promise<void> {
  try {
    if (get().communityReadOnly) return;
    const debate = get().activeDebate;
    if (!debate) return;
    const debateId: string = debate.id;
    const drafted = await draftDebateTitle({
      debateId,
      sourceType: debate.source_type,
      sourceRef: debate.source_ref,
      sourceContent: debate.source_content,
      model,
      existing: { title: debate.topic?.title },
      generate: async (prompt) => {
        const r = await debateGenerateText('debate title', prompt, model, TITLE_TIMEOUT_MS, TITLE_TEMPERATURE, { maxTokens: TITLE_MAX_TOKENS });
        return { text: r.text, ...(r.servedModel ? { model: r.servedModel } : {}) };
      },
      warn: (operation, error, recovery) => warnTitle(debateId, operation, error, recovery),
    });
    if (!drafted) return;
    const current = get().activeDebate;
    if (!current || current.id !== debateId || current.topic?.title) return; // another debate opened, or a title arrived meanwhile
    const topic = {
      ...current.topic,
      title: drafted.title,
      title_provenance: drafted.provenance,
      ...(drafted.description ? { description: drafted.description } : {}),
      ...(drafted.model ? { title_model: drafted.model } : {}),
    };
    set({ activeDebate: { ...current, topic, ...(current.title === creationTitle ? { title: drafted.title } : {}) } });
    await get().saveDebate('debateTitle');
  } catch (err) {
    warnTitle(get().activeDebate?.id ?? 'unknown', 'Debate title', err, 'Non-critical: the debate keeps its creation title');
  }
}
