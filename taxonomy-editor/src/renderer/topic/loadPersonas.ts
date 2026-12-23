// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2749: ask the host for a topic's personas and say what the document should be bound to. Never throws: the built-in AI topic falls back to the
// bundled personas with a WARN; another topic is left `failed`, so it shows the error where a persona is read and never borrows an AI persona.

import { BUILTIN_AI_CONTEXT, type createPageTopicContext, type TopicContext } from '@lib/topic/browser';
import { ActionableError } from '@lib/debate/errors';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import type { DocumentPersonas, TopicPersonas } from './personas';

type PageWording = NonNullable<Parameters<typeof createPageTopicContext>[2]>['wording'];
export type PersonaLoader = (topicId: string) => Promise<TopicPersonas>;

export async function loadPersonas(topicId: string, campKeys: readonly string[], load: PersonaLoader, isBuiltin = false): Promise<DocumentPersonas> {
  try {
    const answer = await load(topicId);
    if (answer.id !== topicId) {
      throw new ActionableError({
        goal: `Load the personas of topic ${topicId}`,
        problem: `The host answered topic '${answer.id}' when '${topicId}' was requested.`,
        location: 'src/renderer/topic/loadPersonas.ts loadPersonas',
        nextSteps: ['Reload. If it repeats, check which topic the app or address opens.'],
        code: 'topic_load_failed',
      });
    }
    return { kind: 'topic', answer, campKeys, isBuiltin };
  } catch (err) {
    const error = err instanceof ActionableError ? err : new ActionableError({
      goal: `Load the personas of topic ${topicId}`,
      problem: String((err as Error)?.message ?? err),
      location: 'src/renderer/topic/loadPersonas.ts loadPersonas',
      nextSteps: ['Reload the page. If it repeats, check the topic\'s persona files.'],
      code: (err as { code?: string })?.code ?? 'topic_load_failed',
    });
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'topic-personas', level: 'warn',
      message: isBuiltin
        ? `PACK_CONTENT_FALLBACK kind=persona topic=${topicId}: the personas could not be loaded; the bundled ones are used (${error.code})`
        : `Personas of topic '${topicId}' could not be loaded (${error.code})`,
      error: { name: error.name, message: error.message, stack: error.stack },
    });
    return isBuiltin ? { kind: 'bundled' } : { kind: 'failed', error };
  }
}

/**
 * The context of another topic, with its personas and their prompt wording slots (t/2750#2) on top of the page copy. The built-in AI topic is left as it is:
 * index.tsx loads its personas without holding the page.
 */
export async function withTopicPersonas(context: TopicContext, wording: PageWording, rebuild: (wording: PageWording) => TopicContext, load: PersonaLoader): Promise<{ context: TopicContext; personas?: DocumentPersonas }> {
  if (context.id === BUILTIN_AI_CONTEXT.id) return { context };
  const personas = await loadPersonas(context.id, context.campKeys, load);
  if (personas.kind !== 'topic') return { context, personas };
  return { context: rebuild({ ...wording, ...personas.answer.wording } as PageWording), personas };
}
