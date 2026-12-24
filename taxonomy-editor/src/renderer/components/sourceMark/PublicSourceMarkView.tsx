// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3155 (docs/ux/new-topic-flow.md 8.5): the page that explains the 'No source' mark. A public view: readable signed out,
// no App, no session (the marks read goes through resilientFetch only).

import { useSourceMarks } from './useSourceMarks';
import { NoSourceGlyph } from './SourceMark';
import { pageAddress } from '../../lib/siteAddress';

export function PublicSourceMarkView() {
  const marks = useSourceMarks();
  const built = marks.kind === 'marks' ? new Date(marks.indexBuiltAt).toLocaleDateString('en-US', { dateStyle: 'long' }) : null;
  return (
    <main className="source-page">
      <h1>What the &ldquo;No source&rdquo; mark means</h1>
      <p><NoSourceGlyph /> A dashed ring beside a point means that the point cites no document, and no summary links it to a passage in one.</p>
      <p>Links are made by a model while it summarises documents. A person did not check each link.</p>
      <p>
        The mark means that no link exists in the index{built ? ` built on ${built}` : ''}. It does not mean the claim is wrong.
      </p>
      <p>A point that cites a document, but has no passage linked yet, is not marked here.</p>
      <p><a href={pageAddress('/')}>Back to the site</a></p>
    </main>
  );
}
