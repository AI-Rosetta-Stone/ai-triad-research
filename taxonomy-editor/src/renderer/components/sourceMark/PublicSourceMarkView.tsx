// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3155 (docs/ux/new-topic-flow.md 8.5): the page that explains the 'No source' mark. A public view: readable signed out,
// no App, no session (the marks read goes through resilientFetch only).

import { SourceMarkExplanation } from './SourceMarkExplanation';
import { pageAddress } from '../../lib/siteAddress';

export function PublicSourceMarkView() {
  return (
    <main className="source-page">
      <h1>What the &ldquo;No source&rdquo; mark means</h1>
      <SourceMarkExplanation />
      <p><a href={pageAddress('/')}>Back to the site</a></p>
    </main>
  );
}
