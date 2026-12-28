// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import type { StandardizedTerm, ColloquialTerm } from '../dictionary/types.js';
import { BUILTIN_AI_CONTEXT, type TopicContext } from '../topic/browser.js';

export interface VocabularyContextOptions {
  pov: string;
  standardizedTerms: StandardizedTerm[];
  colloquialTerms: ColloquialTerm[];
}

/** Vocabulary for a debater of `ctx`: the debater's own camp's terms first, the others as cross-camp terms. A speaker that is not a camp of the topic has no own terms. */
export function formatVocabularyContextIn(ctx: TopicContext, options: VocabularyContextOptions): string {
  const { pov, standardizedTerms, colloquialTerms } = options;
  if (standardizedTerms.length === 0) return '';

  const camp = ctx.campByKey(pov)?.key;
  const bareTerms = colloquialTerms.filter(t => t.status === 'do_not_use_bare');

  const ownTerms = standardizedTerms.filter(t => t.primary_camp_origin === camp);
  const crossTerms = standardizedTerms.filter(t => t.primary_camp_origin !== camp);

  const lines: string[] = [];
  lines.push('=== VOCABULARY CONSTRAINTS ===');
  lines.push('Use only standardized terms from the vocabulary below. Do not use bare colloquial terms — they are ambiguous across camps and the system will reject them. The display form will be substituted for the canonical form when output is shown to readers.');
  lines.push('');

  if (ownTerms.length > 0) {
    lines.push(`Your camp's terms (${camp}):`);
    for (const t of ownTerms) {
      lines.push(`  ${t.canonical_form} → "${t.display_form}": ${truncate(t.definition, 120)}`);
    }
    lines.push('');
  }

  if (crossTerms.length > 0) {
    lines.push('Cross-camp terms you may engage with:');
    for (const t of crossTerms) {
      lines.push(`  ${t.canonical_form} → "${t.display_form}" (${t.primary_camp_origin}): ${truncate(t.definition, 100)}`);
    }
    lines.push('');
  }

  if (bareTerms.length > 0) {
    lines.push('DO NOT USE BARE (ambiguous across camps):');
    lines.push(`  ${bareTerms.map(t => `"${t.colloquial_term}"`).join(', ')}`);
    lines.push('');
  }

  return lines.join('\n');
}

/** @deprecated [topic-wrapper] Reads the built-in AI context; use formatVocabularyContextIn(ctx, options). */
export function formatVocabularyContext(options: VocabularyContextOptions): string {
  return formatVocabularyContextIn(BUILTIN_AI_CONTEXT, options);
}

/**
 * t/3644: the wording rule for prompts that write an idea's label or description (reflection, past-edit review).
 * A word is listed when the dictionary marks it "do not use bare" and gives it two or more qualified senses; the
 * qualifiers are read from the display forms ("risk (existential)"), the same ones the vocabulary lint accepts.
 * Empty when no word qualifies.
 */
export function formatAmbiguousWordsRule(standardizedTerms: StandardizedTerm[], colloquialTerms: ColloquialTerm[]): string {
  const lines: string[] = [];
  for (const { colloquial_term: word } of colloquialTerms.filter(t => t.status === 'do_not_use_bare')) {
    const prefix = `${word.toLowerCase()} (`;
    const qualifiers = standardizedTerms
      .map(t => t.display_form.toLowerCase())
      .filter(form => form.startsWith(prefix))
      .flatMap(form => form.slice(prefix.length, form.indexOf(')')).split(/[/,]/))
      .map(q => q.trim());
    const unique = [...new Set(qualifiers)].sort();
    if (unique.length >= 2) lines.push(`  ${word}: ${unique.join(' | ')}`);
  }
  if (lines.length === 0) return '';
  return `WORDS WITH MORE THAN ONE SENSE (for text you write in a label or description):
The camps use these words to mean different things. Each is listed with the senses in use.
${lines.sort().join('\n')}
- Where you write one of these words yourself, say which sense you mean, inside an ordinary English phrase ("existential risk", "human control over AI"). Never write the sense in brackets.
- If no listed sense is what you mean, say what you mean in other words. Do not force a sense onto the text.
- Text you carry over from the current or an earlier wording stays exactly as written. Never reword, drop or weaken an entry only to satisfy this rule.
`;
}

function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return text.slice(0, max - 3) + '...';
}
