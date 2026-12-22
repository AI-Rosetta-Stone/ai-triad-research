// t/846 (spec docs/ux/debate-synthesis-v2.md §13.8): camp names in the synthesis panel's free text are
// in the camp's colour, from the topic's camps (`.pov-name` with `--camp-name`, t/2838). Whole words only
// (plurals and possessives too, any case, casing kept): 'Skeptical' and 'skepticism' stay plain.
// Find matches wrap the text as before (the <mark> outside, the camp colour inside it), so find counts
// and indexes are unchanged. Not for aria-labels, chips/buttons on the tinted surface or the export.

import { useMemo, type CSSProperties, type ReactNode } from 'react';
import '../../utils/colorizePov.css';
import type { PovCamp } from '../../utils/colorizePovPlugin';
import { campColorRef } from '../../topic/campColors';
import { useTopic } from '../../topic/TopicProvider';
import { useGlossary } from './glossary/GlossaryContext';
import { GlossaryTermView } from './glossary/GlossaryTermView';
import type { GlossaryMatch } from './glossary/matcher';
import { marksFor } from './glossary/entityMarks';

export interface CampRange { start: number; end: number; prefix: string }

const escapeRe = (v: string): string => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// The suffix is optional; the lookahead rejects a longer word ('Skeptical'), and the leading word boundary rejects a name
// that merely ends in a camp name.
function campNameRe(camps: readonly PovCamp[]): RegExp | null {
  const labels = [...new Set(camps.map(c => c.label.toLowerCase()))].sort((a, b) => b.length - a.length).map(escapeRe);
  return labels.length === 0 ? null : new RegExp(`\\b(${labels.join('|')})(?:s'|s’|'s|’s|s)?(?![\\p{L}\\p{N}_])`, 'giu');
}

/** The camp names of `camps` in `text`, in order, with the camp's prefix (its colour token). */
export function campRanges(text: string, camps: readonly PovCamp[]): CampRange[] {
  const re = campNameRe(camps);
  if (!re) return [];
  const prefixOf = new Map(camps.map(c => [c.label.toLowerCase(), c.prefix]));
  const out: CampRange[] = [];
  for (const m of text.matchAll(re)) {
    out.push({ start: m.index, end: m.index + m[0].length, prefix: prefixOf.get(m[1].toLowerCase()) as string });
  }
  return out;
}

/** The inline style of a camp-name span: colorizePov.css reads --camp-name. */
export const campNameStyle = (prefix: string): CSSProperties => ({ ['--camp-name' as string]: campColorRef(prefix) });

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
    parts.push(<span key={`${key}.${s}`} className="pov-name" style={campNameStyle(r.prefix)}>{text.slice(s, e)}</span>);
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
  const camps = useTopic().camps;
  const ranges = useMemo(() => campRanges(text, camps), [text, camps]);
  const glossary = useGlossary();
  // Opt-in: text inside a button or link must not carry a second button (spec §2).
  const gl = markTerms ? marksFor(glossary, text) : [];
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
