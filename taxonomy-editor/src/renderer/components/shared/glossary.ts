// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1191: the one source of the glossary text (data/glossary.json, words by Documentation, t/1190). The Term tooltip and
// the Help 'Glossary' tab both read it here, so a definition is changed in exactly one file.

import glossaryData from '../../data/glossary.json';

export interface GlossaryEntry {
  /** The term as written on screen, e.g. 'Steelman'. */
  term: string;
  /** The one-line definition shown in the tooltip. */
  tooltip: string;
  /** The longer line shown in the Help Glossary tab. */
  longer: string;
  /** Whether the PI has approved this wording (Documentation's flag; not shown to readers). */
  piApproved: boolean;
}

export const GLOSSARY: readonly GlossaryEntry[] = glossaryData as GlossaryEntry[];

/** A term's entry, matched ignoring case; undefined if the glossary does not define it. */
export function findGlossaryEntry(term: string): GlossaryEntry | undefined {
  const key = term.trim().toLowerCase();
  return GLOSSARY.find((e) => e.term.toLowerCase() === key);
}
