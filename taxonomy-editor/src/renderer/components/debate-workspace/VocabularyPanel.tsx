// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { useDebateStore } from '../../hooks/useDebateStore';
import { useTaxonomyStore } from '../../hooks/useTaxonomyStore';
import { extractLineageNames } from '../../utils/lineageMatcher';
import { getLineageInfo, getAllLineages } from '../../data/lineageLookup';
import { api } from '@bridge';
import type { VocabResolution } from '../../utils/vocabularyAnnotations';
import { useCampColor } from '../shared/campOptions';
import { useTopic } from '../../topic/TopicProvider';
import { scrollWithin } from '../../utils/scrollWithin';
import { buildDefLookup, buildDictLookup, splitSenses, type VocabDefLookup, type VocabSense } from './vocabLookups';
import { DocLink } from '../shared/TheoryLink';
import './VocabularyPanel.css';

function extractSentence(text: string, term: string, offset?: number): string | undefined {
  const sentences = text.split(/(?<=[.!?])\s+/);
  const lower = term.toLowerCase();
  if (offset != null) {
    // t/46: locate each sentence's real start in the text. Summing lengths + 1 drifted one
    // character per multi-char separator (e.g. a paragraph break), quoting the next sentence.
    let pos = 0;
    for (const s of sentences) {
      const start = text.indexOf(s, pos);
      if (start === -1) break;
      if (offset >= start && offset < start + s.length) {
        if (s.toLowerCase().includes(lower)) return s;
        break;
      }
      pos = start + s.length;
    }
  }
  return sentences.find(s => s.toLowerCase().includes(lower));
}

function depluralize(s: string): string {
  if (s.endsWith('ies')) return s.slice(0, -3) + 'y';
  if (s.endsWith('xes') || s.endsWith('ses') || s.endsWith('shes') || s.endsWith('ches') || s.endsWith('zes'))
    return s.slice(0, -2);
  if (s.endsWith('s') && !s.endsWith('ss')) return s.slice(0, -1);
  return s;
}


/** The topic's label for a camp key, else the key with a capital. */
function usePovLabel(): (pov: string) => string {
  const topic = useTopic();
  return pov => topic.campByKey(pov)?.label ?? pov.charAt(0).toUpperCase() + pov.slice(1);
}

function VocabPovLabel({ pov }: { pov: string }) {
  const povLabel = usePovLabel();
  const campColor = useCampColor();
  return (
    <span
      className="vocab-def-camp"
      // eslint-disable-next-line local/no-inline-style -- color pulled from the topic's camps at runtime
      style={{ color: campColor(pov) ?? 'var(--text-muted)' }}
    >
      {povLabel(pov)}
    </span>
  );
}

function VocabDefRow({ rt, active, camp, defLookup, navigateToLineage }: {
  rt: VocabSense;
  active?: boolean;
  /** The sense's camp, on the term's own line and after it. */
  camp?: ReactNode;
  defLookup?: VocabDefLookup;
  navigateToLineage: (value: string) => void;
}) {
  const def = defLookup?.get(rt.standardized_term);
  const displayText = def?.display ?? rt.standardized_term;
  return (
    <div className={active ? 'vocab-def vocab-def-active' : 'vocab-def'}>
      <div className="vocab-def-header">
        <a
          href="#"
          className={active ? 'vocab-def-link vocab-def-link-active' : 'vocab-def-link'}
          title={`Go to "${displayText}" in Lineage Panel`}
          onClick={(ev) => { ev.preventDefault(); navigateToLineage(rt.standardized_term); }}
        >
          {displayText}
        </a>
        {camp}
        {rt.when && <span className="vocab-def-when">{rt.when}</span>}
      </div>
      {def?.definition ? (
        <div className={active ? 'vocab-def-text vocab-def-text-active' : 'vocab-def-text'}>
          {def.definition}
        </div>
      ) : (
        <div className="vocab-def-missing">No definition in the dictionary</div>
      )}
    </div>
  );
}

/** Groups senses by POV in the topic's camp order (`order`), then any other camps, then senses with no camp. */
function groupSensesByPov(senses: VocabSense[], order: readonly string[]): { pov?: string; senses: VocabSense[] }[] {
  const byPov = new Map<string, VocabSense[]>();
  const unlabelled: VocabSense[] = [];
  for (const rt of senses) {
    if (!rt.default_for_camp) { unlabelled.push(rt); continue; }
    const list = byPov.get(rt.default_for_camp) ?? [];
    list.push(rt);
    byPov.set(rt.default_for_camp, list);
  }
  const povs = [...byPov.keys()].sort((a, b) => {
    const ia = order.indexOf(a), ib = order.indexOf(b);
    return (ia === -1 ? order.length : ia) - (ib === -1 ? order.length : ib) || a.localeCompare(b);
  });
  const groups: { pov?: string; senses: VocabSense[] }[] = povs.map(pov => ({ pov, senses: byPov.get(pov)! }));
  if (unlabelled.length > 0) groups.push({ senses: unlabelled });
  return groups;
}

function VocabOwnSense({ sense, pov, defLookup, navigateToLineage }: {
  sense: VocabSense;
  pov?: string;
  defLookup?: VocabDefLookup;
  navigateToLineage: (value: string) => void;
}) {
  const povLabel = usePovLabel();
  return (
    <div className="vocab-section vocab-section-own" role="group" aria-label={pov ? `${povLabel(pov)} view` : 'Speaker’s view'}>
      {!pov && <div className="vocab-section-label">Speaker’s view</div>}
      <VocabDefRow rt={sense} active camp={pov ? <VocabPovLabel pov={pov} /> : undefined} defLookup={defLookup} navigateToLineage={navigateToLineage} />
    </div>
  );
}

function VocabOtherSenses({ label, senses, defLookup, navigateToLineage }: {
  label: string;
  senses: VocabSense[];
  defLookup?: VocabDefLookup;
  navigateToLineage: (value: string) => void;
}) {
  const order = useTopic().camps.map(c => c.key);
  return (
    <div className="vocab-section vocab-section-other" role="group" aria-label={label}>
      <div className="vocab-section-label">{label}</div>
      {groupSensesByPov(senses, order).map((g, gi) => (
        <div key={g.pov ?? `other-${gi}`} className="vocab-pov-group">
          {g.senses.map((rt, j) => (
            <VocabDefRow key={j} rt={rt} camp={g.pov ? <VocabPovLabel pov={g.pov} /> : <span className="vocab-def-camp vocab-def-camp-none">Other sense</span>} defLookup={defLookup} navigateToLineage={navigateToLineage} />
          ))}
        </div>
      ))}
    </div>
  );
}

/** The one muted line of a closed term row (t/1317): the speaker's resolved label, how many other views there are, and a
 *  note when the term is ambiguous. A term with candidate senses only says how many. */
function termSummary(p: { ownLabel?: string; otherCount: number; ambiguous: boolean; hasOwn: boolean }): { chip?: string; text: string } {
  const parts: string[] = [];
  if (p.hasOwn) { if (p.otherCount > 0) parts.push(`+ ${p.otherCount} other view${p.otherCount === 1 ? '' : 's'}`); }
  else if (p.otherCount > 0) parts.push(`${p.otherCount} candidate sense${p.otherCount === 1 ? '' : 's'}`);
  else parts.push('no senses in the dictionary');
  if (p.ambiguous) parts.push('ambiguity noted');
  return { chip: p.ownLabel, text: parts.join(' · ') };
}

interface TermCardProps {
  bare: string;
  dict?: { resolves_to: VocabSense[]; ambiguous_when?: string[] };
  resolved?: string;
  defLookup?: VocabDefLookup;
  navigateToLineage: (value: string) => void;
  sourceSentence?: string;
  /** The speaker's POV (e.g. 'accelerationist'); labels the own-view section. */
  speakerPov?: string;
}

/** The closed row (t/1317): caret, the term, the sentence it was used in, and the one-line summary. */
function VocabTermToggle({ bare, sourceSentence, summary, open, onToggle, detailsId }: {
  bare: string; sourceSentence?: string; summary: { chip?: string; text: string };
  open: boolean; onToggle: () => void; detailsId: string;
}) {
  return (
    <button type="button" className="vocab-term-toggle" aria-expanded={open} aria-controls={detailsId} onClick={onToggle}>
      <span className="vocab-term-caret" aria-hidden="true">▸</span>
      <span className="vocab-term-name">{bare}</span>
      {sourceSentence && <span className="vocab-source-sentence">&ldquo;{sourceSentence}&rdquo;</span>}
      <span className="vocab-term-summary">
        {summary.chip && <span className="vocab-term-chip">{summary.chip}</span>}
        {summary.text}
      </span>
    </button>
  );
}

/** What opens under the row, unchanged in content and order: the speaker's view, other POVs' views, Ambiguous when. */
function VocabTermDetails({ id, open, ownSense, otherSenses, ambiguousWhen, speakerPov, defLookup, navigateToLineage }: {
  id: string; open: boolean; ownSense?: VocabSense; otherSenses: VocabSense[]; ambiguousWhen: string[];
  speakerPov?: string; defLookup?: VocabDefLookup; navigateToLineage: (value: string) => void;
}) {
  return (
    <div id={id} className="vocab-term-details" hidden={!open}>
      {ownSense && (
        <VocabOwnSense sense={ownSense} pov={speakerPov ?? ownSense.default_for_camp} defLookup={defLookup} navigateToLineage={navigateToLineage} />
      )}
      {otherSenses.length > 0 && (
        <VocabOtherSenses
          label={ownSense ? 'Other POVs’ views' : 'Candidate senses'}
          senses={otherSenses}
          defLookup={defLookup}
          navigateToLineage={navigateToLineage}
        />
      )}
      {!ownSense && otherSenses.length === 0 && (
        <div className="vocab-def-missing">No senses in the dictionary for this term</div>
      )}
      {ambiguousWhen.length > 0 && (
        <div className="vocab-ambiguous-when">
          Ambiguous when: {ambiguousWhen.join('; ')}
        </div>
      )}
    </div>
  );
}

export function VocabTermCard({ bare, dict, resolved, defLookup, navigateToLineage, sourceSentence, speakerPov, open, onToggle, dataKey }: TermCardProps & {
  /** Lets the view find this card to focus it (t/1605). */
  dataKey?: string;
  /** t/1317: the details show when the term is open. */
  open: boolean;
  onToggle: () => void;
}) {
  const { ownSense, otherSenses } = splitSenses(dict?.resolves_to ?? [], resolved);
  const ambiguousWhen = dict?.ambiguous_when ?? [];
  const detailsId = useId();
  const summary = termSummary({
    ownLabel: ownSense ? (defLookup?.get(ownSense.standardized_term)?.display ?? ownSense.standardized_term) : undefined,
    otherCount: otherSenses.length, ambiguous: ambiguousWhen.length > 0, hasOwn: !!ownSense,
  });
  return (
    <div className={`vocab-term-card${open ? ' vocab-term-card-open' : ''}`} data-vocab-key={dataKey}>
      <VocabTermToggle bare={bare} sourceSentence={sourceSentence} summary={summary} open={open} onToggle={onToggle} detailsId={detailsId} />
      <VocabTermDetails
        id={detailsId} open={open} ownSense={ownSense} otherSenses={otherSenses} ambiguousWhen={ambiguousWhen}
        speakerPov={speakerPov} defLookup={defLookup} navigateToLineage={navigateToLineage}
      />
    </div>
  );
}

/** t/1605: open the requested term, scroll to it and focus its row. Returns the status text to announce. A new nonce re-runs it. */
function useFocusVocabTerm(
  viewRef: React.RefObject<HTMLDivElement | null>,
  focusTerm: { term: string; nonce: number } | null | undefined,
  entryKey: (bare: string) => string,
  setOpenKeys: React.Dispatch<React.SetStateAction<ReadonlySet<string>>>,
): string {
  const [announce, setAnnounce] = useState('');
  const key = focusTerm ? entryKey(focusTerm.term) : null;
  useEffect(() => {
    if (!key) return;
    setOpenKeys(prev => (prev.has(key) ? prev : new Set(prev).add(key)));
    setAnnounce('Showing the Vocabulary view');
    const row = [...(viewRef.current?.querySelectorAll<HTMLElement>('[data-vocab-key]') ?? [])].find(el => el.dataset.vocabKey === key);
    scrollWithin(row, { block: 'center' });
    row?.querySelector<HTMLElement>('.vocab-term-toggle')?.focus({ preventScroll: true });
  }, [focusTerm?.nonce]); // runs once per request; the key follows the term
  return announce;
}

export function VocabTermsView({ resolutions, ambiguities, statementText, speakerPov, focusTerm }: {
  /** t/1605: open this term, scroll to it and focus its row; announced as 'Showing the Vocabulary view'. A new nonce re-runs it. */
  focusTerm?: { term: string; nonce: number } | null;
  resolutions: VocabResolution[];
  ambiguities?: { colloquial: string; offset?: number }[];
  statementText?: string;
  /** The speaker's POV (e.g. 'accelerationist'); labels each card's own-view section. */
  speakerPov?: string;
}) {
  const vocabTerms = useDebateStore(s => s.vocabularyTerms?.colloquial);
  const stdTerms = useDebateStore(s => s.vocabularyTerms?.standardized);
  const navigateToLineage = useTaxonomyStore(s => s.navigateToLineage);
  const hasDictionary = useDebateStore(s => s.vocabularyTerms != null);
  const activeDebateId = useDebateStore(s => s.activeDebateId);
  const ensureVocabulary = useDebateStore(s => s.ensureVocabulary);
  // t/1317: every term starts closed; the choice lives only while this view is mounted.
  const [openKeys, setOpenKeys] = useState<ReadonlySet<string>>(() => new Set());
  const toggleKey = (key: string) => setOpenKeys(prev => { const next = new Set(prev); if (next.has(key)) next.delete(key); else next.add(key); return next; });

  // t/39: an empty or failed dictionary load (hosted /api/dictionary returns [] on a GitHub
  // timeout) is not cached, so retry when a vocabulary view opens instead of showing raw sense
  // IDs until the next debate load. ensureVocabulary shares in-flight fetches and never rejects.
  useEffect(() => {
    if (!hasDictionary) void ensureVocabulary();
  }, [activeDebateId, hasDictionary, ensureVocabulary]);

  const dictLookup = useMemo(() => buildDictLookup(vocabTerms), [vocabTerms]);
  const defLookup = useMemo(() => buildDefLookup(stdTerms), [stdTerms]);

  // Build unique colloquial terms from this entry's resolutions, then enrich with full dictionary data
  const entries = useMemo(() => {
    const seen = new Set<string>();
    const bareTerms: string[] = [];
    for (const r of resolutions) {
      const key = r.colloquial.toLowerCase();
      if (!seen.has(key)) { seen.add(key); bareTerms.push(r.colloquial); }
    }
    bareTerms.sort((a, b) => a.localeCompare(b));

    return bareTerms.map(term => {
      const res = resolutions.find(r => r.colloquial.toLowerCase() === term.toLowerCase());
      return {
        bare: term,
        dict: dictLookup.get(term.toLowerCase()),
        resolved: res?.canonical,
        sourceSentence: statementText ? extractSentence(statementText, term, res?.offset) : undefined,
      };
    });
  }, [resolutions, dictLookup, statementText]);

  // The ambiguous block's terms: the first occurrence of each supplies the offset for its quote.
  const ambiguousTerms = useMemo(() => {
    const firstByTerm = new Map<string, { colloquial: string; offset?: number }>();
    for (const x of ambiguities ?? []) if (!firstByTerm.has(x.colloquial)) firstByTerm.set(x.colloquial, x);
    return [...firstByTerm.keys()].sort((x, y) => x.localeCompare(y)).map(term => ({ term, offset: firstByTerm.get(term)?.offset }));
  }, [ambiguities]);
  const entryKey = (bare: string) => `r:${bare.toLowerCase()}`;
  const ambiguousKey = (term: string) => `a:${term.toLowerCase()}`;
  const allKeys = useMemo(() => [...entries.map(e => entryKey(e.bare)), ...ambiguousTerms.map(t => ambiguousKey(t.term))], [entries, ambiguousTerms]);
  const allOpen = allKeys.length > 0 && allKeys.every(k => openKeys.has(k));

  const viewRef = useRef<HTMLDivElement>(null);
  const announce = useFocusVocabTerm(viewRef, focusTerm, entryKey, setOpenKeys);

  return (
    <div className="vocab-view" ref={viewRef}>
      {announce && <div role="status" className="sr-only">{announce}</div>}
      <div className="vocab-count">
        <span>
          {entries.length} term{entries.length !== 1 ? 's' : ''} resolved
          {ambiguities && ambiguities.length > 0 && (
            <span className="vocab-ambiguous-count"> · {new Set(ambiguities.map(a => a.colloquial)).size} ambiguous</span>
          )}
        </span>
        {allKeys.length > 0 && (
          <button type="button" className="vocab-expand-all" onClick={() => setOpenKeys(allOpen ? new Set() : new Set(allKeys))}>
            {allOpen ? 'Collapse all' : 'Expand all'}
          </button>
        )}
      </div>
      {/* t/2480 (Design t/2477#2): the spec link, one line under the count, the shared doc-link style. */}
      <div className="vocab-spec-link">
        <DocLink docPath="docs/taxonomy-vocabulary-system-spec.md" text="Taxonomy vocabulary system (technical)" compact />
      </div>
      {entries.map((e, i) => (
        <VocabTermCard
          key={i} dataKey={entryKey(e.bare)} bare={e.bare} dict={e.dict} resolved={e.resolved} defLookup={defLookup} navigateToLineage={navigateToLineage}
          sourceSentence={e.sourceSentence} speakerPov={speakerPov}
          open={openKeys.has(entryKey(e.bare))} onToggle={() => toggleKey(entryKey(e.bare))}
        />
      ))}
      {ambiguousTerms.length > 0 && (
        <div className="vocab-ambiguous-block">
          <div className="vocab-ambiguous-header">Ambiguous meaning — could be any of these:</div>
          {ambiguousTerms.map(({ term, offset }) => (
            <VocabTermCard
              key={term}
              bare={term}
              dict={dictLookup.get(term.toLowerCase())}
              defLookup={defLookup}
              navigateToLineage={navigateToLineage}
              sourceSentence={statementText ? extractSentence(statementText, term, offset) : undefined}
              open={openKeys.has(ambiguousKey(term))} onToggle={() => toggleKey(ambiguousKey(term))}
            />
          ))}
        </div>
      )}
    </div>
  );
}
