// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2750 (3 A / A5b): the request topic's personas and wording slots, for a page that builds prompts. The persona files are the ones the manifest names, read through the TOPIC'S OWN
// backend, so one topic never sees another's. The resolver (t/2819) wants a synchronous reader, so the files are read first. A read failure answers THIS request only.

import type { ServerCtx } from './context.js';
import { topicOffers } from '../../../../lib/topic/siteTopics.js';
import type { TopicContext } from '../../../../lib/topic/context.js';
import { WORDING_SLOTS, type WordingSlotId } from '../../../../lib/topic/wording.js';
import { resolveTopicPersonas, type TopicPersonas } from '../../../../lib/debate/topicRevision.js';
import { builtinPersonaReader } from '../../../../lib/debate/personaResolverNode.js';
import { log } from '../logger.js';

/** The tools whose pages build prompts from personas. A topic that offers none of them does not get the route. */
export const PERSONA_TOOLS = ['debate', 'chat'] as const;

export function offersPersonas(ctx: Pick<ServerCtx, 'topicTools'>, topicId: string): boolean {
  const tools = ctx.topicTools(topicId);
  return PERSONA_TOOLS.some((tool) => topicOffers({ tools }, tool));
}

export interface TopicPersonasAnswer {
  id: string;
  /** `files` says which `provenance` entry is whose: a page has no pack layout. */
  personas: Omit<TopicPersonas, 'normalizedFiles' | 'behaviourRevision'>;
  /** What a debate under these personas is recorded with (t/2821). Computed here; the page computes nothing. */
  behaviourRevision: string;
  wording: Record<string, unknown>;
}

/** Every wording slot the topic holds, by slot id. `{}` when it holds none. */
function wordingOf(topic: Pick<TopicContext, 'wording'>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const slot of WORDING_SLOTS) {
    const value = topic.wording(slot.id as WordingSlotId);
    if (value !== undefined) out[slot.id] = value;
  }
  return out;
}

/** The reader the resolver wants, over files already read. Its errors carry no server path: the resolver puts them in a message the page shows. */
async function readerFor(ctx: ServerCtx, topic: TopicContext): Promise<(file: { path: string; packPath: string }) => string> {
  const { backend } = await ctx.topicBackends.get(topic.id);
  const read = new Map<string, string | Error>();
  for (const file of topic.personaFiles()) {
    try {
      const raw = await backend.readFile(file.path);
      read.set(file.path, raw ?? Object.assign(new Error('not found'), { code: 'ENOENT' }));
    } catch (err) {
      log.server.warn({ topicId: topic.id, file: file.packPath, errorName: (err as Error).name }, 'Persona file could not be read (t/2750)');
      read.set(file.path, new Error('could not be read'));
    }
  }
  return (file) => {
    const found = read.get(file.path);
    if (typeof found !== 'string') throw found ?? new Error('was not read');
    return found;
  };
}

export async function topicPersonasAnswer(ctx: ServerCtx, topic: TopicContext): Promise<TopicPersonasAnswer> {
  // The legacy code souls are the fallback for the built-in AI topic only; the resolver decides when, never this route.
  const { normalizedFiles: _hashInputOnly, behaviourRevision, ...personas } = resolveTopicPersonas(topic, await readerFor(ctx, topic), {
    fallbackRead: builtinPersonaReader,
    warn: (line) => log.server.warn({ topicId: topic.id }, line),
  });
  return { id: topic.id, personas, behaviourRevision, wording: wordingOf(topic) };
}
