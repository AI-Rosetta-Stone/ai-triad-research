// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// What the screens call a passage (t/4003): the draft's own label and heading where it has one, else "Passage N".
// Browser-safe.

import { isCapitalHeading, isShortLine, joinDraft, SECTION_LINE, sectionHeadings } from './parts.js';
import type { DraftPart } from './types.js';

/** A bill's section heading as the splitter reads it: "SEC. 2. DISCLOSURES FOR AI-GENERATED CONTENT." */
const BILL_HEADING = /^(?:SECTION|SEC\.)\s+(\d+[A-Z]?)\.?\s*(.*?)\.?$/;
/** A bill's subsection opening a passage: "(b) Definitions.--In this section". The heading ends at ".--" or a dash. */
const SUBSECTION = /^\(([a-z])\)\s+([^\n]*?(?:\n[^\n]*?)??)\.\s*(?:--|\u2014|\u2013)/;

/** Capitals to sentence case. A word the draft elsewhere writes with two or more capitals ("AI-generated") keeps them. */
function sentenceCase(heading: string, draft: string): string {
  const written = new Map<string, string>();
  for (const word of draft.match(/[A-Za-z][A-Za-z-]+/g) ?? []) {
    if (/[a-z]/.test(word) && (word.match(/[A-Z]/g)?.length ?? 0) >= 2) written.set(word.toUpperCase(), word);
  }
  const words = heading.split(' ').map(w => written.get(w) ?? w.toLowerCase());
  const text = words.join(' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function billName(text: string, before: string, draft: string): string | undefined {
  const own = sectionHeadings(text).find(isCapitalHeading);
  const opening = SUBSECTION.exec(text.trim());
  const subsection = opening ?? (own ? SUBSECTION.exec(text.slice(text.search(/^[ \t]*\([a-z]\)/m)).trim()) : null);
  const heading = own ?? sectionHeadings(before).filter(isCapitalHeading).pop();
  const section = heading === undefined ? null : BILL_HEADING.exec(heading);
  if (!section) return undefined;
  const title = subsection ? subsection[2].replace(/\s+/g, ' ') : sentenceCase(section[2], draft);
  const label = `Sec. ${section[1]}${subsection ? `(${subsection[1]})` : ''}`;
  return title ? `${label}: ${title}` : label;
}

/** A heading line that opens the passage and has text under it. "To: staff" is a memo's field, not a heading. */
function headingLine(text: string): string | undefined {
  const [first, ...rest] = text.trim().split('\n').map(l => l.trim());
  if (!isShortLine(first) || !rest.some(l => l !== '')) return undefined;
  if (SECTION_LINE.test(first)) return first.replace(/^#+\s*/, '');
  return rest[0] === '' && !/:\s|^[-*•(\d]/.test(first) ? first : undefined;
}

/** The name of the passage at `index` (from 0). */
export function passageName(parts: readonly DraftPart[], index: number): string {
  const { text } = parts[index];
  const draft = joinDraft(parts);
  return billName(text, joinDraft(parts.slice(0, index)), draft) ?? headingLine(text) ?? `Passage ${index + 1}`;
}
