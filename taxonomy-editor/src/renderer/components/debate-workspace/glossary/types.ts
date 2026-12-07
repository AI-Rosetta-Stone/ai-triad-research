// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1532 (HLD t/1524 §3.2): the debate glossary entry type. INTERFACE-FIRST MIRROR: Debate Engine owns the real type
// (t/1527, `@lib/debate/glossary`, path to be confirmed). Until it lands this file holds a structural copy; when it lands,
// replace the declarations below with `export type { DebateGlossaryEntry, DebateGlossary } from '@lib/debate/glossary'`.

export interface DebateGlossaryEntry {
  id: string;
  term: string;
  aliases: string[];
  kind: 'text' | 'entity';
  /** Plain text, at most 60 words. Always rendered as text (SO condition 6). */
  definition?: string;
  entity_ref?: string;
  origin: 'ai' | 'admin';
  drafted_by_ai?: boolean;
  source_turns: number[];
  first_turn?: number;
  suppressed?: boolean;
  model?: string;
  prompt_version?: string;
  updated_at: string;
}

export interface DebateGlossary {
  schema_version: 1;
  debate_id: string;
  entries: DebateGlossaryEntry[];
}

export const GLOSSARY_LIMITS = { termMax: 80, aliasMax: 10, definitionWords: 60 } as const;

/** Words as the validator counts them: runs of non-whitespace. */
export function countWords(text: string): number {
  const t = text.trim();
  return t ? t.split(/\s+/).length : 0;
}
