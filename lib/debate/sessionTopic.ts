/**
 * The topic a saved debate was run under, and the check a reader makes before it renders the debate under its own topic's camps (t/2855, PA ruling t/2855#3).
 *
 * A session records `topic_id` when the engine creates it. A session without one (every debate saved before this) is an AI-topic session in the AI store, so a
 * missing id is fine and silent. A present id that differs from the reader's topic is not: the camps would be the wrong ones.
 */
import { ActionableError } from './errors.js';
import { getGlobalRecorder } from '../flight-recorder/index.js';
import { BUILTIN_AI_MANIFEST } from '../topic/builtinAi.js';

export type SessionTopicCheck = { ok: true } | { ok: false; sessionTopicId: string; readerTopicId: string };

/** The id of the topic a session was run under: its own, or the built-in AI topic's when it records none. */
export function sessionTopicIdOf(session: { topic_id?: string }): string {
  return session.topic_id || BUILTIN_AI_MANIFEST.topic.id;
}

/** Equal ids or no id on the session: `{ ok: true }`, silent. Another id: one WARN naming the reader, both ids and the session; the caller must not render the session. */
export function checkSessionTopic(session: { id?: string; topic_id?: string }, readerTopicId: string, readerName: string): SessionTopicCheck {
  const sessionTopicId = session.topic_id;
  if (sessionTopicId === undefined || sessionTopicId === '' || sessionTopicId === readerTopicId) return { ok: true };
  getGlobalRecorder()?.record({
    type: 'system.error', component: 'debate-engine', level: 'warn',
    message: `${readerName}: session ${session.id ?? '(no id)'} was run under topic "${sessionTopicId}" but this reader holds topic "${readerTopicId}"; it is not rendered under the other topic's camps`,
    data: { reader: readerName, sessionTopicId, readerTopicId, sessionId: session.id },
  });
  return { ok: false, sessionTopicId, readerTopicId };
}

/**
 * An export is an action someone asked for: another topic's debate is refused with an ActionableError and no file is written. A caller that passes no topic renders with
 * the built-in AI context, so its topic is the built-in one (TL review of #8257): it is never "unknown", and another topic's debate is not exported under the AI camps.
 */
export function assertExportTopic(session: { id?: string; topic_id?: string }, readerTopicId: string | undefined, readerName: string, goal = 'Export a debate'): void {
  const check = checkSessionTopic(session, readerTopicId ?? BUILTIN_AI_MANIFEST.topic.id, readerName);
  if (check.ok) return;
  throw new ActionableError({
    goal,
    problem: `The debate was run under topic "${check.sessionTopicId}", but the topic here is "${check.readerTopicId}"`,
    location: `lib/debate/sessionTopic.ts (${readerName})`,
    nextSteps: [`Use the debate with its own topic ("${check.sessionTopicId}").`],
    code: 'session_topic_mismatch',
  });
}
