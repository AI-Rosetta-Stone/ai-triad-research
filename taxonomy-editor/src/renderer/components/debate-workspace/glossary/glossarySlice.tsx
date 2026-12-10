// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1532: plain-text slices with the debate's glossary terms wrapped, for the transcript's find-highlight path (HighlightedText), which
// renders `text` without Markdown. A find mark can clip a term; the two halves are then two triggers (as in CampText).

import type { ReactNode } from 'react';
import { useGlossary } from './GlossaryContext';
import { GlossaryTermView } from './GlossaryTermView';
import { marksFor } from './entityMarks';

export function useGlossarySlicer(text: string, enabled: boolean): (from: number, to: number, key: string) => ReactNode[] {
  const glossary = useGlossary();
  const gl = enabled ? marksFor(glossary, text) : [];
  return (from, to, key) => {
    const parts: ReactNode[] = [];
    let pos = from;
    for (const g of gl) {
      if (g.end <= from || g.start >= to) continue;
      const s = Math.max(g.start, from), e = Math.min(g.end, to);
      if (s > pos) parts.push(text.slice(pos, s));
      parts.push(<GlossaryTermView key={`${key}.g${s}`} entryId={g.entryId}>{text.slice(s, e)}</GlossaryTermView>);
      pos = e;
    }
    if (pos < to) parts.push(text.slice(pos, to));
    return parts;
  };
}

/** t/1823 (docs/ux/debate-term-marks-everywhere.md §4): plain-string prose with every defined term marked; no camp colouring, no find.
 *  For prose outside any control. Text inside a button, link or label stays plain (§5). */
export function GlossaryText({ text }: { text: string }) {
  const slice = useGlossarySlicer(text, true);
  return <>{slice(0, text.length, 'g')}</>;
}
