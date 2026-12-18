// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1970 S2a (TL ruling p/471#283, PA t/1970#23): the topic of THIS renderer document, bound once at the entry point.
//
// WHY MODULE-LEVEL STATE IS OK HERE (and nowhere else): one renderer document serves one topic for its whole life. A topic switch is a full
// page load (siteAddress.ts pageTopic), and on the desktop a pack switch restarts the app. The rule against module-level topic state
// (ADR-0004) exists for code where one process serves several topics: it stays in force for every server and main-process module.
//
// WHAT IT IS FOR: store actions and other non-React code that no caller can hand a topic to (a store holds no topic: it is created at import).
// Components keep `useTopic()`, and any function that already takes `topic` as an argument keeps it. The files allowed to call
// `documentTopic()` are listed in documentTopic.guard.test.ts; the list can only be argued, not grown silently.
//
// THE RULES (each one tested in documentTopic.test.ts):
//  1. No default. `documentTopic()` before a bind throws; it never returns the built-in topic.
//  2. Bound once. A second bind throws unless it is the identical object (compared by object, not by id: two contexts can share an id).
//  3. Bound by the entry point (`renderer/index.tsx`) only, never by `<TopicProvider>`: tests mount nested and sibling providers with
//     different topics, and a provider that bound would make the last one win.
//  4. Read at call time, inside a store action, never at module top level.

import type { TopicContext } from '@lib/topic/browser';
import { ActionableError } from '@lib/debate/errors';

let bound: TopicContext | null = null;

/** Binds the topic of this document. Call once, at the entry point, before the first store action. */
export function bindDocumentTopic(topic: TopicContext): void {
  if (bound) {
    if (bound === topic) return; // the identical object: a no-op. Compared by OBJECT, not by id (two contexts can share an id: a test fixture, a reloaded pack)
    throw new ActionableError({
      goal: 'Bind the topic of this renderer document',
      problem: `The document is already bound to a topic context (id '${bound.id}'); a second bind with a different context object (id '${topic.id}') is refused (one document serves one topic, bound once)`,
      location: 'src/renderer/topic/documentTopic.ts bindDocumentTopic',
      nextSteps: [
        'Bind once, in src/renderer/index.tsx, before the first render.',
        'A topic switch is a full page load (or an app restart), so no second bind should happen in one document.',
      ],
      code: 'document_topic_rebound',
    });
  }
  bound = topic;
}

/** The topic of this document. Throws when nothing has bound it: an unbound read is a wiring bug, never a silent default. */
export function documentTopic(): TopicContext {
  if (!bound) {
    throw new ActionableError({
      goal: 'Read the topic of this renderer document from a store action',
      problem: 'documentTopic() was called before the entry point bound the document\'s topic, so there is no topic to read',
      location: 'src/renderer/topic/documentTopic.ts documentTopic',
      nextSteps: [
        'Call bindDocumentTopic(topic) in src/renderer/index.tsx before the first render (it does this for the app).',
        'In a test that runs a store action, bind a context first and reset it after (see resetDocumentTopicForTests).',
      ],
      code: 'document_topic_unbound',
    });
  }
  return bound;
}

/** TEST ONLY: clears the binding so a test can bind a different context. Not for production code (the guard test lists the callers). */
export function resetDocumentTopicForTests(): void {
  bound = null;
}
