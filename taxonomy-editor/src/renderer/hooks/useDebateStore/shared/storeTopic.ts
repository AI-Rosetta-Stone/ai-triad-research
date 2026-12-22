// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2778 (PA t/2778#33 item 1): the debate store's one accessor for the document topic. A debate-store action that needs the topic (its
// domain phrase, its camps) reads it here, at call time, inside the action. Only files under hooks/useDebateStore/ import it
// (storeTopic.guard.test.ts), and it is the only debate-store file that calls documentTopic() (documentTopic.guard.test.ts).

import type { TopicContext } from '@lib/topic/browser';
import { documentTopic } from '../../../topic/documentTopic';

/** The topic of this document, for a debate-store action. Throws when nothing has bound it (documentTopic's rule 1: no default). */
export function storeTopic(): TopicContext {
  return documentTopic();
}
