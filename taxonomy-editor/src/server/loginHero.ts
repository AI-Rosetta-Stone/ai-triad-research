// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2761 step 2 (Design, docs/ux/topic-copy-sort.md sections 2 and 3): the sign-in page's specimen (a sample question and one line per camp) belongs to the site's DEFAULT topic.
//   - The AI topic (and a server with no topic context at all: desktop, tests) shows today's shared intro copy, byte for byte.
//   - Another default topic shows ITS pack's `intro.sampleQuestion` and `intro.voices`, named and coloured from its manifest camps. A topic that supplies neither shows neither:
//     Design's neutral page omits the question and the voices and never invents a quotation. The coda and tagline are the platform's and stay.
//   - A topic context that is required but not read yet shows no specimen, never the AI one (the page is shown before sign-in, so it fails to omission).
// The default context comes from the default-topic layout slot (storage/defaultTopicLayout.ts, t/2875): no new module-level state.

import type { TopicContext } from '../../../lib/topic/context.js';
import { INTRO_QUESTION, INTRO_VOICES } from '../../../lib/electron-shared/introCopy.js';
import { defaultTopicLayout } from './storage/defaultTopicLayout.js';
import { log } from './logger.js';

// Which topic id is the AI topic's: told by server.ts (only it may import the AI pack, t/1969#9). A platform constant, not topic state. Unset (desktop, tests without it): no context is treated as the AI's.
let aiTopicId: string | undefined;
export function setLoginHeroAiTopicId(id: string): void { aiTopicId = id; }

export interface LoginHero {
  /** Absent: the page shows no sample question. */
  question?: string;
  /** Empty: the page shows no voices. */
  voices: readonly { short: string; label: string; line: string; color: string; animation?: string }[];
}

const AI_STYLE: Record<(typeof INTRO_VOICES)[number]['pov'], { short: string; label: string }> = {
  accelerationist: { short: 'acc', label: 'Accelerationist' },
  safetyist: { short: 'saf', label: 'Safetyist' },
  skeptic: { short: 'skp', label: 'Skeptic' },
};

const aiHero = (): LoginHero => ({
  question: INTRO_QUESTION,
  voices: INTRO_VOICES.map(({ pov, line }) => ({ ...AI_STYLE[pov], line, color: `var(--color-${AI_STYLE[pov].short})` })),
});

/** The specimen of a default topic's context; null is "no topic context exists here" (today's AI copy). */
export function loginHeroFor(topic: TopicContext | null): LoginHero {
  if (topic === null || String(topic.id) === aiTopicId) return aiHero();
  const lines = topic.intro.voices ?? {};
  const voices = topic.camps.flatMap((c, i) => {
    const line = Object.hasOwn(lines, c.key) ? lines[c.key] : undefined; // a camp keyed like an Object member (`constructor`) reads nothing inherited
    return line === undefined ? [] : [{ short: c.prefix, label: c.label, line, color: c.color, animation: `fadeIn 150ms ease-out ${370 + 120 * i}ms both` }];
  });
  return { ...(topic.intro.sampleQuestion === undefined ? {} : { question: topic.intro.sampleQuestion }), voices };
}

/** The specimen of the site's default topic, as the sign-in page is being written. */
export function defaultLoginHero(): LoginHero {
  let topic: TopicContext | null;
  try { topic = defaultTopicLayout(); } catch (err) {
    log.server.warn({ component: 'login-page', err: String(err).slice(0, 200) }, 'the default topic is not read yet: the sign-in page shows no specimen (t/2761)');
    return { voices: [] };
  }
  return loginHeroFor(topic);
}
