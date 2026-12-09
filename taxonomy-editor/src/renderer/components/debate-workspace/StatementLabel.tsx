// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1678 (docs/ux/debate-statement-label.md): every transcript card shows its own label (S3) as the first item of its header, because the S links
// in the term card, the Terms section and the fact-check header point at it. The label text is the same string the links use (`turnLabel`), so a
// link and its target cannot disagree. Not a control: text, with a screen-reader-only 'Statement ' prefix.

import './StatementLabel.css';

/** `Statement 3 · Response`: the hover title of a header part, from the on-screen label (`S3`). */
export function statementTitle(label: string | undefined, kind?: string): string | undefined {
  if (!label) return undefined;
  const base = `Statement ${label.replace(/^S/, '')}`;
  return kind ? `${base} · ${kind}` : base;
}

/** `Go to statement S3 · Safetyist, Response`: the tooltip of a link that already carries its target (Design t/1678#2). Links that only have the label keep `Go to statement S3`. */
export function goToTitle(label: string, speaker?: string, kind?: string): string {
  return speaker && kind ? `Go to statement ${label} · ${speaker}, ${kind}` : `Go to statement ${label}`;
}

export function StatementLabel({ label, anchor }: { label: string | undefined; /** The id the stmt- cross-reference anchor sits on, when this label carries it. */ anchor?: string }) {
  if (!label) return null;
  return <span className="stmt-label" id={anchor}><span className="stmt-label-sr">Statement </span>{label}</span>;
}
