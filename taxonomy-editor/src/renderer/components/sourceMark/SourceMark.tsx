// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3155, t/3196 (docs/ux/new-topic-flow.md 8.1, 8.2): the source glyphs, one component for every place a node appears, and the
// notice in the node's detail. 'Cited, not yet evidenced' is drawn only where the answer carries it (the desktop, D-148).

import { useSourceMarks, type SourceMarks } from './useSourceMarks';
import { SourceMarkExplanationLink } from './SourceMarkExplanation';
import './SourceMark.css';

export const NO_SOURCE_LABEL = 'No source';
export const NO_SOURCE_SENTENCE = 'This node cites no document, and no summary links it to one.';
export const CITED_LABEL = 'Cited, not yet evidenced';
export const CITED_ORIGIN_SENTENCE = "Where the label comes from: summaries link nodes to passages in documents. No such link exists for this node in this topic's source index. Nothing here was checked by a person.";
export const UNCHECKED_TITLE = 'Sources not checked';
export const UNCHECKED_SENTENCE = 'We could not check whether this node has a source.';

export function citedSentence(documents: number): string {
  return `This node cites ${documents === 1 ? '1 document' : `${documents} documents`}. No summary links it to a passage in ${documents === 1 ? 'it' : 'any of them'} yet.`;
}

export function NoSourceGlyph() {
  return <span className="source-glyph" role="img" aria-label={NO_SOURCE_LABEL} title={NO_SOURCE_LABEL} />;
}

/** The same ring with a centre dot, so the two differ by shape. */
export function CitedGlyph() {
  return <span className="source-glyph source-glyph--cited" role="img" aria-label={CITED_LABEL} title={CITED_LABEL} />;
}

/** For a list row: the node's glyph, or a gap of the same width so titles stay aligned; nothing when the topic draws no marks. */
export function SourceRowMark({ nodeId }: { nodeId: string }) {
  const marks = useSourceMarks();
  if (marks.kind !== 'marks') return null;
  if (marks.noSource.has(nodeId)) return <NoSourceGlyph />;
  return marks.cited.has(nodeId) ? <CitedGlyph /> : <span className="source-glyph source-glyph--none" aria-hidden="true" />;
}

/** A fact about use, not a kind of sourcing (8.2). */
export function usedSentence(debates: number): string {
  return `Debates have used this node ${debates === 1 ? '1 time' : `${debates} times`}.`;
}

function MarkedNotice({ nodeId, marks, debates }: { nodeId: string; marks: Extract<SourceMarks, { kind: 'marks' }>; debates: number }) {
  if (marks.noSource.has(nodeId)) {
    return (
      <div className="source-notice">
        <div className="source-notice-title"><NoSourceGlyph /> <strong>{NO_SOURCE_LABEL}</strong></div>
        <div className="source-text">{NO_SOURCE_SENTENCE} <SourceMarkExplanationLink /></div>
        {debates > 0 && <div className="source-used">{usedSentence(debates)}</div>}
      </div>
    );
  }
  const documents = marks.cited.get(nodeId);
  if (documents === undefined) return null;
  return (
    <div className="source-unchecked">
      <div className="source-notice-title"><CitedGlyph /> <strong>{CITED_LABEL}</strong></div>
      <p>{citedSentence(documents)}</p>
      <div className="source-text">{CITED_ORIGIN_SENTENCE} <SourceMarkExplanationLink /></div>
    </div>
  );
}

export function SourceNotice({ nodeId, debateRefs }: { nodeId: string; debateRefs?: readonly string[] }) {
  const marks = useSourceMarks();
  if (marks.kind === 'unchecked') {
    return <div className="source-unchecked"><strong>{UNCHECKED_TITLE}</strong><div className="source-text">{UNCHECKED_SENTENCE} <SourceMarkExplanationLink /></div></div>;
  }
  return marks.kind === 'marks' ? <MarkedNotice nodeId={nodeId} marks={marks} debates={debateRefs?.length ?? 0} /> : null;
}

/** The Help menu's way to the explanation; nothing where no marks are drawn. */
export function SourceMarkHelpLink() {
  const marks = useSourceMarks();
  if (marks.kind === 'none') return null;
  return <div className="source-help"><SourceMarkExplanationLink label={'What the \u201cNo source\u201d mark means'} /></div>;
}
