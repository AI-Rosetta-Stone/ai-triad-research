// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3004 (PI request; TL p/163#89): what Summary Viewer's Settings panel says when the shared
// library REFUSES to write ai-models.json because the model list would change (t/3005). Summary
// Viewer is report-only: it says nothing was saved, shows what would change, and (only for
// `proposal-required`, TL fix 2 p/317#77 — the other refusals have nothing to accept) points to
// the Taxonomy Editor's Settings, where the proposal is reviewed and accepted. The headline wording is
// Design's (t/3004#3), kept word-identical to the Taxonomy Editor's panel; the apps share no code.

import type { RefreshResult } from '@lib/electron-shared/modelDiscovery';
import type { ModelChanges } from '@lib/electron-shared/refreshPolicy';

const countsOf = (c: ModelChanges): [string, number][] =>
  ([['added', c.added.length], ['removed', c.removed.length], ['re-pointed', c.retargeted.length], ['relabelled', c.relabelled.length]] as [string, number][])
    .filter(([, n]) => n > 0);

// Exported so the Settings refresh-result rows reuse the same pluralisation (t/3023).
export const counted = (n: number): string => `${n} ${n === 1 ? 'model' : 'models'}`;

/** `7 models will be added, 7 removed, 2 relabelled`: only the non-zero parts, the noun on the first. */
export function headlineFor(c: ModelChanges): string {
  return countsOf(c).map(([verb, n], i) => {
    // Design (t/3004): a re-pointed model is said in plain words.
    if (verb === 're-pointed') return i === 0 ? (n === 1 ? '1 model name will point to a different model' : `${n} model names will point to different models`) : `${n} will point to a different model`;
    return i === 0 ? `${counted(n)} will be ${verb}` : `${n} ${verb}`;
  }).join(', ');
}

const hasModelChanges = (c: ModelChanges | undefined): c is ModelChanges => !!c && countsOf(c).length > 0;

/** The refusal report: nothing was saved, what would have changed, and where to accept it. */
export default function RefreshRefusalPanel({ result }: { result: RefreshResult }) {
  const headline = hasModelChanges(result.modelChanges) ? headlineFor(result.modelChanges) : null;
  return (
    <div className="settings-refresh-refused">
      {/* The alert is the headline only, so a screen reader does not read the rest out. */}
      <div role="alert">
        <strong>Nothing was saved.</strong>{' '}
        {result.configWarning ?? 'The refresh was refused; the existing ai-models.json is unchanged.'}
      </div>
      {headline && <div className="settings-refresh-headline">{headline}</div>}
      {/* TL fix 2 (p/317#77): only `proposal-required` carries a proposal the Taxonomy Editor can
          accept; needs-human, cross-family, invalid and the rest have nothing to accept. */}
      {result.refusal?.reason === 'proposal-required' && (
        <div className="settings-refresh-pointer">
          To review and accept these changes, open the Taxonomy Editor&#39;s Settings (Refresh Models).
        </div>
      )}
    </div>
  );
}