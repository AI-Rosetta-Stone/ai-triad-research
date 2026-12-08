// t/846 (spec docs/ux/debate-synthesis-v2.md §13.8): camp names in the synthesis panel's free text are
// in the camp's colour, using the existing `.pov-name.pov-acc|saf|skp` classes. Whole words only
// (plurals and possessives too, any case, casing kept): 'Skeptical' and 'skepticism' stay plain.
// Find matches wrap the text as before (the <mark> outside, the camp colour inside it), so find counts
// and indexes are unchanged. Not for aria-labels, chips/buttons on the tinted surface or the export.

import type { ReactNode } from 'react';
import '../../utils/colorizePov.css';
import { useGlossary } from './glossary/GlossaryContext';
import { GlossaryTermView } from './glossary/GlossaryTermView';
import { findGlossaryMatches, type GlossaryMatch } from './glossary/matcher';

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
function campSlice(text: string, from: number, to: number, ranges: CampRange[], key: string): ReactNode[] {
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

/** `colourSlice` plus the debate glossary (t/1532): each match overlapping the slice wraps its (clipped) camp-coloured text in
 *  the term trigger, which inherits the camp colour. A find mark can clip a term; the two halves are then two triggers. */
function colourSlice(text: string, from: number, to: number, ranges: CampRange[], key: string, gl: GlossaryMatch[] = []): ReactNode[] {
  if (gl.length === 0) return campSlice(text, from, to, ranges, key);
  const parts: ReactNode[] = [];
  let pos = from;
  for (const g of gl) {
    if (g.end <= from || g.start >= to) continue;
    const s = Math.max(g.start, from), e = Math.min(g.end, to);
    if (s > pos) parts.push(...campSlice(text, pos, s, ranges, `${key}.p${pos}`));
    parts.push(<GlossaryTermView key={`${key}.g${s}`} entryId={g.entryId}>{campSlice(text, s, e, ranges, `${key}.gi${s}`)}</GlossaryTermView>);
    pos = e;
  }
  if (pos < to) parts.push(...campSlice(text, pos, to, ranges, `${key}.p${pos}`));
  return parts;
}

/** Plain text with camp names coloured and, when a find is active, its matches marked. */
export function CampText({ text, find, glossary: markTerms = false }: { text: string; find?: CampTextFind; glossary?: boolean }) {
  const ranges = campRanges(text);
  const glossary = useGlossary();
  // Opt-in: text inside a button or link must not carry a second button (spec §2).
  const gl = markTerms && glossary ? findGlossaryMatches(text, glossary.entries) : [];
  if (!find || !find.query) {
    if (ranges.length === 0 && gl.length === 0) return <>{text}</>;
    return <>{colourSlice(text, 0, text.length, ranges, 'c', gl)}</>;
  }
  const lower = text.toLowerCase();
  const q = find.query.toLowerCase();
  const parts: ReactNode[] = [];
  let pos = 0, n = 0;
  while (pos <= text.length) {
    const idx = lower.indexOf(q, pos);
    if (idx === -1) { if (pos < text.length) parts.push(...colourSlice(text, pos, text.length, ranges, `t${pos}`, gl)); break; }
    if (idx > pos) parts.push(...colourSlice(text, pos, idx, ranges, `t${pos}`, gl));
    const gi = find.offset + n;
    parts.push(
      <mark key={`m${gi}`} className={`debate-find-match${gi === find.current ? ' debate-find-match-current' : ''}`} data-find-index={gi}>
        {colourSlice(text, idx, idx + q.length, ranges, `m${gi}`, gl)}
      </mark>,
    );
    n++; pos = idx + q.length;
  }
  return <>{parts}</>;
}
