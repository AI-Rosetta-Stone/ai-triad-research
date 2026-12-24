// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3155 (docs/ux/new-topic-flow.md 8.1, 8.2): the 'No source' glyph, one component for every place a node appears, and the
// notice in the node's detail. The desktop half (S8) reuses the glyph.

import { useSourceMarks } from './useSourceMarks';
import { pageAddress } from '../../lib/siteAddress';
import './SourceMark.css';

export const NO_SOURCE_LABEL = 'No source';
export const NO_SOURCE_SENTENCE = 'This node cites no document, and no summary links it to one.';
export const UNCHECKED_TITLE = 'Sources not checked';
export const UNCHECKED_SENTENCE = 'We could not check whether this node has a source.';

export function NoSourceGlyph() {
  return <span className="source-glyph" role="img" aria-label={NO_SOURCE_LABEL} title={NO_SOURCE_LABEL} />;
}

/** For a list row: the glyph, or a gap of the same width so titles stay aligned; nothing when the topic draws no marks. */
export function SourceRowMark({ nodeId }: { nodeId: string }) {
  const marks = useSourceMarks();
  if (marks.kind !== 'marks') return null;
  return marks.noSource.has(nodeId) ? <NoSourceGlyph /> : <span className="source-glyph source-glyph--none" aria-hidden="true" />;
}

export function SourceNotice({ nodeId }: { nodeId: string }) {
  const marks = useSourceMarks();
  if (marks.kind === 'unchecked') {
    return <div className="source-unchecked"><strong>{UNCHECKED_TITLE}</strong><p>{UNCHECKED_SENTENCE} <a href={pageAddress('/share/source-mark')}>What this mark means</a></p></div>;
  }
  if (marks.kind !== 'marks' || !marks.noSource.has(nodeId)) return null;
  return (
    <div className="source-notice">
      <div className="source-notice-title"><NoSourceGlyph /> <strong>{NO_SOURCE_LABEL}</strong></div>
      <p>{NO_SOURCE_SENTENCE} <a href={pageAddress('/share/source-mark')}>What this mark means</a></p>
    </div>
  );
}

/** The Help menu's way to the page; nothing where no marks are drawn. */
export function SourceMarkHelpLink() {
  const marks = useSourceMarks();
  if (marks.kind === 'none') return null;
  return <p><a href={pageAddress('/share/source-mark')}>What the &ldquo;No source&rdquo; mark means</a></p>;
}
