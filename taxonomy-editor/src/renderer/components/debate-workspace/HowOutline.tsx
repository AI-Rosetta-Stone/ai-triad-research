// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1812: the outline's How (details) part: the list under the view row (Theory and Mechanisms, then a heading per Diagnostics group with its items) and the
// breadcrumb after the view crumb. The model is built by the workspace (howModel.ts); picking an item opens it (a Back step), it does not scroll.

import type { SubCrumb } from '../../navigation/subCrumbs';
import type { HowEntry } from './howModel';

export interface HowOutlineModel {
  entries: readonly HowEntry[];
  /** The id of the item shown. */
  current: string;
  onOpen: (id: string) => void;
  /** t/1850: the label of the transcript entry open in How (details) > Transcript ('S3 · Accelerationist'), for the last crumb. */
  entryLabel?: string | null;
}

export function HowOutlineList({ model, onPicked }: { model: HowOutlineModel; onPicked?: () => void }) {
  return (
    <ul className="transcript-outline-list transcript-outline-how">
      {model.entries.map(e => e.kind === 'heading'
        ? <li key={e.key} className="transcript-outline-item transcript-outline-how-heading">{e.label}</li>
        : (
          <li key={e.key} className={`transcript-outline-item ${e.group ? 'transcript-outline-how-item' : 'transcript-outline-how-theory'}`}>
            <button type="button" className="transcript-outline-link" title={e.label} aria-current={e.id === model.current ? 'location' : undefined}
              onClick={() => { model.onOpen(e.id); onPicked?.(); }}>{e.label}</button>
          </li>
        ))}
    </ul>
  );
}

/** The crumbs after the place's own: How (details), then the item (a button to the page top for the view crumb). */
export function howCrumbs(model: HowOutlineModel, viewLabel: string, onViewTop: () => void): SubCrumb[] {
  const item = model.entries.find(e => e.kind === 'item' && e.id === model.current);
  const crumbs: SubCrumb[] = [{ key: 'view-how', text: viewLabel, onSelect: onViewTop }];
  // t/1853: the deepest crumb scrolls back to the start of the view too (an in-page scroll, no history).
  if (item && item.kind === 'item') crumbs.push({ key: `how-${item.id}`, text: item.crumb, onSelect: onViewTop });
  if (model.entryLabel) crumbs.push({ key: 'how-entry', text: model.entryLabel, onSelect: onViewTop });
  return crumbs;
}
