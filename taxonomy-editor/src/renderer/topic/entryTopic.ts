// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2604: resolve the topic context before the first render. The default topic makes no request and stays exactly as before.
// t/3048: on the desktop the page address names no topic, so the open pack's topic is asked for over the bridge. The AI pack, or a data root with no
// manifest, keeps the built-in context.
// Another topic comes from its public answer, never from the built-in AI context. Every failure is a named error outcome, not a fallback.

import { BUILTIN_AI_CONTEXT, createPageTopicContext, type TopicContext } from '@lib/topic/browser';
import { getTopicManifest, getTopicPageCopy, getTopicPersonas, type TopicManifestAnswer } from '../bridge/topicManifest';
import { withTopicPersonas, type PersonaLoader } from './loadPersonas';
import type { DocumentPersonas } from './personas';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import type { OpenTopicAnswer } from '../bridge/openTopicTypes';

export type EntryTopicError = 'unknown' | 'unavailable' | 'load';
export type EntryTopic = { kind: 'ready'; context: TopicContext; personas?: DocumentPersonas } | { kind: 'error'; error: EntryTopicError; detail?: string; restart?: boolean };
type Loader = (id: string) => Promise<TopicManifestAnswer>;
type OpenLoader = () => Promise<OpenTopicAnswer>;
type CopyLoader = (id: string) => Promise<Record<string, unknown>>;
type PageWording = NonNullable<Parameters<typeof createPageTopicContext>[2]>['wording'];

// t/2794: an unknown key in the answer is ignored (the load goes on), and the ignoring is recorded, never silent.
function warnIgnoredKeys(message: string): void {
  getGlobalRecorder()?.record({ type: 'system.error', component: 'topic-entry', level: 'warn', message, error: { name: 'IgnoredTopicKeys', message } });
}

/** One builder for web and desktop. A topic that is not the built-in AI one brings its personas and their wording (t/2749). */
async function readyTopic(topicId: string, manifest: unknown, wording: PageWording, loadTopicPersonas: PersonaLoader): Promise<EntryTopic> {
  const build = (slots: PageWording) => createPageTopicContext(topicId, manifest, { warn: warnIgnoredKeys, wording: slots });
  const context = build(wording);
  return { kind: 'ready', ...context.id === BUILTIN_AI_CONTEXT.id ? { context } : await withTopicPersonas(context, wording, build, loadTopicPersonas) };
}

const entryFailure = (err: unknown) => ({ name: (err as Error)?.name ?? 'Error', message: String(err), stack: (err as Error)?.stack });

function loadFailed(err: unknown): EntryTopic {
  const code = (err as { code?: unknown })?.code;
  return { kind: 'error', error: code === 'topic_unknown' ? 'unknown' : code === 'topic_unavailable' ? 'unavailable' : 'load' };
}

async function openPackTopic(open: OpenLoader, loadTopicPersonas: PersonaLoader): Promise<EntryTopic> {
  try {
    const answer = await open();
    if ('noManifest' in answer) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'topic-entry', level: 'warn', message: 'The data root has no topic.json; the built-in AI topic is used', error: { name: 'NoTopicManifest', message: 'no topic.json at the data root' } });
      return { kind: 'ready', context: BUILTIN_AI_CONTEXT };
    }
    if ('error' in answer) {
      const { code, message, file } = answer.error;
      getGlobalRecorder()?.record({ type: 'system.error', component: 'topic-entry', level: 'warn', message: `The open pack's topic could not be read (${code})`, error: { name: code, message: `${message} (${file})` } });
      // The main process's message usually names the file already (Design, #8484): name it once.
      // t/3130: only the manifest, read at start, needs a restart; any other failure can be retried by reloading.
      return { kind: 'error', error: 'load', restart: true, detail: message.includes(file) ? message : `${message} (${file})` };
    }
    if (answer.id === BUILTIN_AI_CONTEXT.id) return { kind: 'ready', context: BUILTIN_AI_CONTEXT };
    return await readyTopic(answer.id, answer.manifest, answer.slots as PageWording, loadTopicPersonas);
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'topic-entry', level: 'warn', message: 'The open pack\'s topic context could not be built', error: entryFailure(err) });
    // On the desktop the reason replaces the web's advice about the connection (Quality, #8484).
    return { kind: 'error', error: 'load', detail: (err as Error)?.message ?? String(err) };
  }
}

export async function resolveEntryTopic(topicId: string | null, load: Loader = getTopicManifest, loadCopy: CopyLoader = getTopicPageCopy, loadTopicPersonas: PersonaLoader = getTopicPersonas, open?: OpenLoader): Promise<EntryTopic> {
  if (topicId === null) return open ? openPackTopic(open, loadTopicPersonas) : { kind: 'ready', context: BUILTIN_AI_CONTEXT };
  try {
    // t/2930: after the manifest, the page-copy slots, one request each. A prefixed address of the default topic reads its copy from the app, as before.
    const answer = await load(topicId);
    const wording = answer.isDefault ? undefined : await loadCopy(topicId) as PageWording;
    // t/2749: another topic's personas and prompt wording come with it; the AI topic's are loaded by index.tsx.
    return await readyTopic(topicId, answer.manifest, wording, loadTopicPersonas);
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'topic-entry', level: 'warn', message: 'Topic entry context could not be built', error: entryFailure(err) });
    return loadFailed(err);
  }
}
