// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1605 (Design docs/ux/debate-glossary.md §11): a vocabulary term in a statement is marked and opens a card like every other defined
// term: the term, 'As the <camp> uses it', that perspective's definition as plain text, and, pinned, 'See other perspectives (N)', which
// switches the statement to its Vocabulary view at this term. No button when no other perspective defines it.

import { useMemo } from 'react';
import { DebateTerm } from '../shared/DebateTerm';
import { useDebateStore } from '../../hooks/useDebateStore';
import type { VocabMark as VocabMarkInfo } from '../../utils/vocabularyAnnotations';
import { useCampColor } from '../shared/campOptions';
import { useTopic } from '../../topic/TopicProvider';
import './VocabularyPanel.css';
import { buildDefLookup, buildDictLookup, splitSenses } from './vocabLookups';
import type { DebateGlossaryEntry } from '@lib/debate/debateGlossary';

/** The stand-in entry DebateTerm needs for the trigger text and the dialog's name; its card body is replaced. */
function standIn(text: string, colloquial: string): DebateGlossaryEntry {
  return { id: `vocab:${colloquial.toLowerCase()}`, term: text, aliases: [], kind: 'text', definition: '', origin: 'ai', source_turns: [], updated_at: '' };
}

export function VocabMark({ info, speakerPov, onSeeOthers }: {
  info: VocabMarkInfo;
  /** The statement's speaker POV (e.g. 'accelerationist'); the sense's own camp when absent. */
  speakerPov?: string;
  /** Switch the statement to its Vocabulary view at this term. */
  onSeeOthers: (colloquial: string) => void;
}) {
  const campColor = useCampColor();
  const topic = useTopic();
  const campName = (key: string): string => topic.campByKey(key)?.label ?? key.charAt(0).toUpperCase() + key.slice(1);
  const colloquialTerms = useDebateStore(s => s.vocabularyTerms?.colloquial);
  const standardizedTerms = useDebateStore(s => s.vocabularyTerms?.standardized);
  const { ownSense, otherCount, definition, camp } = useMemo(() => {
    const dict = buildDictLookup(colloquialTerms).get(info.colloquial.toLowerCase());
    const { ownSense: own, otherSenses } = splitSenses(dict?.resolves_to ?? [], info.canonical);
    return {
      ownSense: own,
      otherCount: otherSenses.length,
      definition: own ? buildDefLookup(standardizedTerms).get(own.standardized_term)?.definition ?? '' : '',
      camp: speakerPov ?? own?.default_for_camp,
    };
  }, [colloquialTerms, standardizedTerms, info.colloquial, info.canonical, speakerPov]);

  const entry = useMemo(() => standIn(info.text, info.colloquial), [info.text, info.colloquial]);
  const who = camp ? `the ${campName(camp)}` : 'this speaker';
  const body = (
    <>
      <strong className="debate-term-title">{info.text}</strong>
      <span className="debate-term-meta vocab-card-camp">
        {camp && (
          <span
            className="vocab-card-dot"
            aria-hidden="true"
            // eslint-disable-next-line local/no-inline-style -- camp colour from the topic's camps at runtime
            style={{ background: campColor(camp) ?? 'var(--text-muted)' }}
          />
        )}
        As {who} uses it
      </span>
      <span className="debate-term-desc">{definition || (ownSense ? 'No definition in the dictionary.' : 'This term is not in the dictionary.')}</span>
      {otherCount === 0 && <span className="debate-term-meta">Only {who} defines this term here.</span>}
    </>
  );
  const actions = otherCount > 0
    ? (close: (refocus?: boolean) => void) => (
      <button type="button" className="debate-term-btn" onClick={() => { close(); onSeeOthers(info.colloquial); }}>See other perspectives ({otherCount})</button>
    )
    : undefined;
  return <DebateTerm entry={entry} card={{ body, actions }}>{info.text}</DebateTerm>;
}
