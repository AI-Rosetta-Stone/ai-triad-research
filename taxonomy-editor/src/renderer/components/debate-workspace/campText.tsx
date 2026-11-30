// t/846 (spec docs/ux/debate-synthesis-v2.md §13.8): camp names in the synthesis panel's free text are
// in the camp's colour, using the existing `.pov-name.pov-acc|saf|skp` classes. Whole words only
// (plurals and possessives too, any case, casing kept): 'Skeptical' and 'skepticism' stay plain.
// Find matches wrap the text as before (the <mark> outside, the camp colour inside it), so find counts
// and indexes are unchanged. Not for aria-labels, chips/buttons on the tinted surface or the export.

import type { ReactNode } from 'react';
import '../../utils/colorizePov.css';

const CAMP_CLASS: Record<string, string> = { accelerationist: 'pov-acc', safetyist: 'pov-saf', skeptic: 'pov-skp' };

// The suffix is optional; the lookahead rejects a longer word ('Skeptical'), and the leading \b one
// that merely ends in a camp name.
const CAMP_NAME_RE = /\b(accelerationist|safetyist|skeptic)(?:s'|s’|'s|’s|s)?(?![\p{L}\p{N}_])/giu;

export interface CampRange { start: number; end: number; cls: string }

/** The camp names in `text`, in order, with their colour class. */
export function campRanges(text: string): CampRange[] {
  const out: CampRange[] = [];
  for (const m of text.matchAll(CAMP_NAME_RE)) {
    out.push({ start: m.index, end: m.index + m[0].length, cls: CAMP_CLASS[m[1].toLowerCase()] });
  }
  return out;
}

/** Find state for one keyed string: the same numbering as StatementCard's HighlightedText. */
export interface CampTextFind { query: string; offset: number; current: number }

/** `text[from, to)` with each camp name (clipped to the slice) wrapped in its colour span. */
function colourSlice(text: string, from: number, to: number, ranges: CampRange[], key: string): ReactNode[] {
  const parts: ReactNode[] = [];
  let pos = from;
  for (const r of ranges) {
    if (r.end <= from || r.start >= to) continue;
    const s = Math.max(r.start, from), e = Math.min(r.end, to);
    if (s > pos) parts.push(text.slice(pos, s));
    parts.push(<span key={`${key}.${s}`} className={`pov-name ${r.cls}`}>{text.slice(s, e)}</span>);
    pos = e;
  }
  if (pos < to) parts.push(text.slice(pos, to));
  return parts;
}

/** Plain text with camp names coloured and, when a find is active, its matches marked. */
export function CampText({ text, find }: { text: string; find?: CampTextFind }) {
  const ranges = campRanges(text);
  if (!find || !find.query) {
    if (ranges.length === 0) return <>{text}</>;
    return <>{colourSlice(text, 0, text.length, ranges, 'c')}</>;
  }
  const lower = text.toLowerCase();
  const q = find.query.toLowerCase();
  const parts: ReactNode[] = [];
  let pos = 0, n = 0;
  while (pos <= text.length) {
    const idx = lower.indexOf(q, pos);
    if (idx === -1) { if (pos < text.length) parts.push(...colourSlice(text, pos, text.length, ranges, `t${pos}`)); break; }
    if (idx > pos) parts.push(...colourSlice(text, pos, idx, ranges, `t${pos}`));
    const gi = find.offset + n;
    parts.push(
      <mark key={`m${gi}`} className={`debate-find-match${gi === find.current ? ' debate-find-match-current' : ''}`} data-find-index={gi}>
        {colourSlice(text, idx, idx + q.length, ranges, `m${gi}`)}
      </mark>,
    );
    n++; pos = idx + q.length;
  }
  return <>{parts}</>;
}
