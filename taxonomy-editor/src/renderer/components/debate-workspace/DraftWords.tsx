// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3992: words quoted from the author's draft look different from the reader's own, and the same wherever they are quoted.
// The style means "this is in your draft", so a quoted span the section does not hold stays plain.

import type { ReactNode } from 'react';
import { wordsIn } from '@lib/debate/draftTest/quote';
import './DraftWords.css';

/** A span in double quotes, or in single quotes that are not apostrophes inside a word. */
const QUOTED = /“[^“”]+”|"[^"]+"|(?<![\p{L}\p{N}])[‘'](?:[^‘’'\n]|[’'](?=\p{L}))+[’'](?![\p{L}\p{N}])/gu;

/** Wraps `shown` in the draft-words style when `text` holds `quote`. */
export function InDraft({ text, quote, shown }: { text: string; quote: string; shown: string }) {
  return wordsIn(text, quote) === undefined ? <>{shown}</> : <span className="draft-words">{shown}</span>;
}

/** A reader's words, with each quoted span that the section holds marked. The quote marks stay, so colour is not the only sign. */
export function DraftWords({ said, text }: { said: string; text: string }) {
  const out: ReactNode[] = [];
  let from = 0;
  for (const m of said.matchAll(QUOTED)) {
    // A full stop or comma the reader put inside the marks is its own, not the draft's.
    const quote = m[0].slice(1, -1).replace(/[.,;:]+$/, '');
    out.push(said.slice(from, m.index), <InDraft key={m.index} text={text} quote={quote} shown={m[0]} />);
    from = m.index + m[0].length;
  }
  out.push(said.slice(from));
  return <>{out}</>;
}
