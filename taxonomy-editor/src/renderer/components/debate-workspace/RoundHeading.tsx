// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2336 (Design docs/ux/debate-round-headings.md): a round's heading in the transcript column. A real heading element (t/2711: h3 under the part h2);
// plain text, not interactive, no live region. `data-round-heading-for` is what the outline scrolls to and measures for a round that has a heading.
import { useLayoutEffect, useMemo, useRef } from 'react';
import { captureScrollAnchor } from './holdScrollAnchor';
import { roundHeadingMap } from './roundHeadingMap';
import './RoundHeading.css';

export function RoundHeading({ entryId, text }: { entryId: string; text?: string }) {
  if (!text) return null;
  // roundHeadingMap writes `Round N: Title` (or `Round N` alone); the kicker is the number, the title is the round's own title (t/2711, D-226 option A).
  const m = /^(Round \d+)(?:: ([\s\S]*))?$/.exec(text);
  return (
    <h3 className="debate-round-heading" id={`debate-round-${entryId}`} tabIndex={-1} data-round-heading-for={entryId}>
      {m ? (
        <>
          <span className="debate-round-kicker">{m[1]}</span>
          {m[2] && <span className="debate-round-title">{m[2]}</span>}
        </>
      ) : text}
    </h3>
  );
}

const NO_ENTRIES: readonly never[] = [];

/**
 * The heading text per round-first entry id (roundHeadingMap). When the first headings appear in a debate that is already on screen (the titles are written
 * once, after the first synthesis), the card the reader is looking at is put back where it was: the anchor is noted in the render before the DOM changes
 * and restored in the layout effect after it (Design §3; holdScrollAnchor's rule, t/2157).
 */
export function useRoundHeadings(
  debate: { transcript: readonly { id: string; type: string; speaker?: string | null }[] } | null | undefined,
  titles: ReadonlyMap<string, string>,
): ReadonlyMap<string, string> {
  const transcript = debate?.transcript;
  const headings = useMemo(() => roundHeadingMap(transcript ?? NO_ENTRIES, titles), [transcript, titles]);
  const shown = useRef(false);
  const restore = useRef<(() => void) | null>(null);
  if (!shown.current && headings.size > 0 && restore.current === null) restore.current = captureScrollAnchor();
  useLayoutEffect(() => {
    if (headings.size === 0) return;
    restore.current?.();
    restore.current = null;
    shown.current = true;
  }, [headings]);
  return headings;
}
