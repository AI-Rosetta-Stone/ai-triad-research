// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { useEffect, useId, useMemo, useState } from 'react';
import { findingOf, type FactCheckFindingFields } from './factCheckView';
import { useTermsRows } from './glossary/TermsRowsContext';
import { TERMS_SECTION_ID } from './glossary/DebateTermsSection';
import './TranscriptOutline.css';
import { scrollWithin } from './scrollWithin';

/**
 * Minimal structural shape of a transcript entry the outline needs. Kept local
 * so the outline stays decoupled from the store's full entry type (t/2239).
 */
export interface OutlineTranscriptEntry {
  id: string;
  type: string;
  speaker?: string | null;
  /** A fact-check entry carries its check here; the outline's tooltip is the check's one-sentence finding. */
  metadata?: { fact_check?: unknown } | null;
}

type OutlineItem = {
  key: string;
  label: string;
  targetEntryId: string;
  kind: 'section' | 'round' | 'factcheck';
  /** A DOM id to scroll to instead of a transcript entry (the Terms section). */
  targetDomId?: string;
  /** Tooltip; the label when absent. */
  title?: string;
};

const DEBATE_TYPES = new Set(['statement', 'cross_respond']);
const SYNTHESIS_TYPES = new Set(['synthesis', 'concluding']);

/** t/938: Synthesis leads only when the v2 panel leads the page. A debate without one keeps its synthesis at the
 *  bottom, so the item follows the rounds (and precedes the grouped Fact Check section), where its entry is. */
function placeSynthesis(items: OutlineItem[], synthesisItems: OutlineItem[], first: boolean): void {
  if (first) items.unshift(...synthesisItems);
  else items.push(...synthesisItems);
}

/**
 * Derives a phase → round outline from the transcript. Sections mirror the
 * in-transcript phase hairlines (Opening Statements / Cross-Examination /
 * Synthesis). Rounds within the debate section use a speaker-cycle heuristic:
 * a new round begins when a speaker repeats within the current cycle.
 */
function buildOutline(transcript: readonly OutlineTranscriptEntry[], synthesisFirst: boolean): OutlineItem[] {
  const items: OutlineItem[] = [];
  let section: 'opening' | 'debate' | 'synthesis' | null = null;
  let roundSpeakers = new Set<string>();
  let roundNum = 0;
  // Fact-checks are collected across the whole pass and emitted as a single
  // grouped section appended at the end (t/2275) — so they stay grouped and
  // sort after Synthesis even when interleaved among debate turns.
  const factChecks: OutlineTranscriptEntry[] = [];
  // t/826 (spec §13.4): the synthesis panel is the first thing on the page, so its entry leads.
  const synthesisItems: OutlineItem[] = [];

  for (const entry of transcript) {
    const t = entry.type;
    if (t === 'opening') {
      if (section !== 'opening') {
        section = 'opening';
        items.push({ key: `sec-opening-${entry.id}`, label: 'Opening Statements', targetEntryId: entry.id, kind: 'section' });
      }
    } else if (DEBATE_TYPES.has(t)) {
      if (section !== 'debate') {
        section = 'debate';
        roundSpeakers = new Set();
        roundNum = 0;
        items.push({ key: `sec-debate-${entry.id}`, label: 'Cross-Examination', targetEntryId: entry.id, kind: 'section' });
      }
      const speaker = entry.speaker ?? '';
      if (speaker && roundSpeakers.has(speaker)) {
        roundSpeakers = new Set();
      }
      if (roundSpeakers.size === 0) {
        roundNum += 1;
        items.push({ key: `round-${roundNum}-${entry.id}`, label: `Round ${roundNum}`, targetEntryId: entry.id, kind: 'round' });
      }
      if (speaker) roundSpeakers.add(speaker);
    } else if (SYNTHESIS_TYPES.has(t)) {
      if (section !== 'synthesis') {
        section = 'synthesis';
        synthesisItems.push({ key: `sec-synthesis-${entry.id}`, label: 'Synthesis', targetEntryId: entry.id, kind: 'section' });
      }
    } else if (t === 'fact-check') {
      factChecks.push(entry);
    }
    // Other types (probing, clarification, system, question) are not outline
    // anchors; they stay inline in the transcript.
  }

  placeSynthesis(items, synthesisItems, synthesisFirst);

  // Grouped "Fact Check" section appended last, with a numbered sub-item per
  // fact-check anchoring to its entry. Omitted entirely when there are none.
  if (factChecks.length > 0) {
    const first = factChecks[0];
    items.push({ key: `sec-factcheck-${first.id}`, label: 'Fact Check', targetEntryId: first.id, kind: 'section' });
    factChecks.forEach((fc, i) => {
      // The tooltip is the check's one-sentence finding (the stored `finding`, else the first sentence of the explanation).
      const finding = findingOf(fc.metadata?.fact_check as FactCheckFindingFields | undefined);
      items.push({ key: `factcheck-${i + 1}-${fc.id}`, label: `Fact Check ${i + 1}`, targetEntryId: fc.id, kind: 'factcheck', title: finding ?? undefined });
    });
  }

  return items;
}

function scrollToEntry(entryId: string): void {
  const el = document.getElementById(`debate-entry-${entryId}`);
  // t/809 §12: with the synthesis panel on top, the concluding entry is a one-line pointer;
  // the outline's SYNTHESIS item goes to the panel itself.
  const target = el?.querySelector?.('.syn-pointer') ? document.getElementById('synthesis-v2-top') : el;
  scrollWithin(target, { block: 'start' });
}

/**
 * Read-only structural navigator for the transcript (t/2239). Derived entirely
 * from the transcript prop — no new store/server state. Rendered only when the
 * DEBATE_CHAT_REDESIGN flag is on; phase hairlines remain the secondary markers.
 */
/** t/895 (t/844#2): at this width and below the outline is a disclosure above the transcript, closed by default. */
export const OUTLINE_NARROW_QUERY = '(max-width: 767px)';

function useNarrow(): boolean {
  const [narrow, setNarrow] = useState(() => typeof window.matchMedia === 'function' && window.matchMedia(OUTLINE_NARROW_QUERY).matches);
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia(OUTLINE_NARROW_QUERY);
    const onChange = (e: MediaQueryListEvent) => setNarrow(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  return narrow;
}

export function TranscriptOutline({ transcript, synthesisFirst = true }: {
  transcript: readonly OutlineTranscriptEntry[];
  /** True (default) when the synthesis panel leads the page; false when the debate has none (t/938). */
  synthesisFirst?: boolean;
}) {
  const termsCount = useTermsRows()?.rows.length ?? 0;
  const items = useMemo(() => {
    const base = buildOutline(transcript, synthesisFirst);
    // t/1602: the reader's Terms section is the last item, after Fact Check; omitted when there is nothing to index.
    if (termsCount > 0) base.push({ key: 'sec-terms', label: `Terms (${termsCount})`, targetEntryId: '', targetDomId: TERMS_SECTION_ID, kind: 'section', title: 'Terms, organizations and people this debate refers to' });
    return base;
  }, [transcript, synthesisFirst, termsCount]);
  const narrow = useNarrow();
  const [open, setOpen] = useState(false);
  const listId = useId();
  if (items.length === 0) return null;
  const listShown = !narrow || open;

  return (
    <nav className={`transcript-outline${narrow ? ' transcript-outline-narrow' : ''}`} aria-label="Transcript outline">
      {narrow ? (
        <button type="button" className="transcript-outline-toggle" aria-expanded={open} aria-controls={listId} onClick={() => setOpen(o => !o)}>
          Outline
        </button>
      ) : (
        <div className="transcript-outline-title">Outline</div>
      )}
      {listShown && <ul id={listId} className="transcript-outline-list">
        {items.map(item => (
          <li key={item.key} className={`transcript-outline-item transcript-outline-${item.kind}`}>
            <button
              type="button"
              className="transcript-outline-link"
              onClick={() => { if (item.targetDomId) scrollWithin(document.getElementById(item.targetDomId), { block: 'start' }); else scrollToEntry(item.targetEntryId); if (narrow) setOpen(false); }}
              title={item.title ?? item.label}
            >
              {item.label}
            </button>
          </li>
        ))}
      </ul>}
    </nav>
  );
}
