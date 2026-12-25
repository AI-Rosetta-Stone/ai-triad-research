// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3155, t/3196 (docs/ux/new-topic-flow.md 8.2, 8.5): what the source marks mean, in one place. The hosted site links to its page; the
// desktop has no page to open, so the same text unfolds where the link was.

import { pageAddress } from '../../lib/siteAddress';

export const EXPLANATION_LABEL = 'What this mark means';

export function SourceMarkExplanation() {
  return (
    <>
      <p><span className="source-glyph" aria-hidden="true" /> A dashed ring beside a point means that the point cites no document, and no summary links it to a passage in one.</p>
      <p>Links are made by a model while it summarises documents. A person did not check each link.</p>
      <p>The mark means no such link exists in this topic&rsquo;s source index. It does not mean the claim is wrong.</p>
      {import.meta.env.VITE_TARGET === 'web'
        ? <p>A point that cites a document, but has no passage linked yet, is not marked here.</p>
        : <p>A ring with a dot in the centre means that the point cites a document, but no summary links it to a passage in one yet.</p>}
    </>
  );
}

export function SourceMarkExplanationLink({ label = EXPLANATION_LABEL }: { label?: string }) {
  if (import.meta.env.VITE_TARGET === 'web') return <a href={pageAddress('/share/source-mark')}>{label}</a>;
  return <details className="source-explanation"><summary>{label}</summary><SourceMarkExplanation /></details>;
}
