// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * The intro copy of a topic's sign-in page and Home (t/2758): the pack's `topic.intro` fields where it gives them, Design's neutral wording for the rest
 * (docs/ux/topic-copy-sort.md section 3), and, for the built-in AI topic only, today's copy in `introCopy.ts` as the logged fallback when its pack has no intro
 * file yet (phase 3 rule 3). Another topic never receives the AI copy. The sample question, the voices and the audience cards are never invented: a topic
 * without them has none.
 */

import type { IntroFields, TopicContext } from '../topic/browser.js';
import { BUILTIN_AI_CONTEXT } from '../topic/browser.js';
import { neutralCopy, type NeutralCopy } from '../topic/neutralCopy.js';
import {
  HOME_HERO_BODY, HOME_HERO_TITLE, HOME_HOW_IT_WORKS, HOME_PERSONAS, HOME_STARTER_CHIPS, INTRO_QUESTION, INTRO_VOICES,
} from './introCopy.js';

export type IntroSource = 'pack' | 'builtin-ai-fallback' | 'neutral';

export interface ResolvedIntroCopy {
  /** Every field the pack, the fallback or the neutral wording supplies; `sampleQuestion`, `voices` and `audiences` are absent unless the pack (or the AI fallback) has them. */
  readonly fields: Readonly<Partial<IntroFields>>;
  /** The other neutral lines (debate, op-ed, help and llms.txt wording), for the consumers that show them. */
  readonly neutral: NeutralCopy;
  /** 'pack': the pack gave at least one field. 'builtin-ai-fallback': the AI topic with no intro file. 'neutral': everything is the neutral wording. */
  readonly source: IntroSource;
}

/** The AI topic's copy in the shape of the intro file: the same words as introCopy.ts, character for character. */
export function builtinAiIntroFields(): IntroFields {
  const voices = Object.fromEntries(INTRO_VOICES.map((v) => [v.pov, v.line]));
  return {
    heroTitle: HOME_HERO_TITLE,
    heroBody: HOME_HERO_BODY,
    sampleQuestion: INTRO_QUESTION,
    voices,
    steps: HOME_HOW_IT_WORKS.map((s) => ({ title: s.title, text: s.text })),
    audiences: HOME_PERSONAS.map((p) => ({ label: p.label, sentence: p.sentence, cta: p.cta })),
    starters: [...HOME_STARTER_CHIPS],
  } as IntroFields;
}

/** `warn` is called once with `PACK_CONTENT_FALLBACK kind=intro topic=<id>` when the built-in AI fallback is used. */
export function resolveIntroCopy(ctx: TopicContext, warn?: (message: string) => void): ResolvedIntroCopy {
  const neutral = neutralCopy({ name: ctx.name, summary: ctx.summary, campLabels: ctx.camps.map((c) => c.label) });
  const pack = ctx.intro;
  if (Object.keys(pack).length === 0 && ctx.id === BUILTIN_AI_CONTEXT.id) {
    warn?.(`PACK_CONTENT_FALLBACK kind=intro topic=${ctx.id}: the pack has no intro file; using the built-in AI copy`);
    return { fields: builtinAiIntroFields(), neutral, source: 'builtin-ai-fallback' };
  }
  const fields: Partial<IntroFields> = {
    heroTitle: neutral.heroTitle,
    heroBody: neutral.heroBody,
    steps: neutral.steps,
    starters: neutral.starters,
    askLine: neutral.askLine,
    ...pack,
  };
  return { fields, neutral, source: Object.keys(pack).length > 0 ? 'pack' : 'neutral' };
}
