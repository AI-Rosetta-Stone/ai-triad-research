// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1532 (HLD t/1524 §3.2): the debate glossary types and limits are Debate Engine's (t/1527, lib/debate/debateGlossary.ts).

import {
  GLOSSARY_MAX_ALIASES, GLOSSARY_MAX_DEFINITION_WORDS, GLOSSARY_MAX_TERM_CHARS,
} from '@lib/debate/debateGlossary';

export type { DebateGlossaryEntry, DebateGlossary } from '@lib/debate/debateGlossary';

export const GLOSSARY_LIMITS = {
  termMax: GLOSSARY_MAX_TERM_CHARS, aliasMax: GLOSSARY_MAX_ALIASES, definitionWords: GLOSSARY_MAX_DEFINITION_WORDS,
} as const;

/** Words as the validator counts them: runs of non-whitespace. */
export function countWords(text: string): number {
  const t = text.trim();
  return t ? t.split(/\s+/).length : 0;
}
