// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3961: reading-only marks for the t/3960 fidelity checker's work on a summary —
// a small mark on a key point the checker shortened, the removed text with the
// checker's reason when asked for, a list of the key points the checker removed
// whole, and a plain-words line when a summary was not fully checked. Summaries
// made before the checker existed carry none of these fields and render exactly as
// they did before: every component here returns null on absent data. Wording is
// Design's (t/3961#6): plain words, no field values.

import { useState } from 'react';
import type { FidelityRemovedEntry, KeyPoint, PipelineSummary } from '../types/types';

/** The checker's mark, in words a reader can use. Unknown marks pass through as given. */
const MARK_TEXT: Record<string, string> = {
  goes_further: 'Says more than the paper does.',
  not_in_document: 'Not in the paper.',
};

function reasonLine(mark?: string): string | null {
  if (!mark) return null;
  const known = MARK_TEXT[mark];
  if (known) return known;
  // Design asked for no field values on screen (t/3961#6); an unknown mark shows nothing.
  console.warn(`[SummaryViewer] unknown fidelity mark "${mark}"; showing no reason line`);
  return null;
}

/** The removed sentences of one key point, with the checker's reason. */
export function RemovedPanel({ entry, note }: { entry: FidelityRemovedEntry; note?: string }) {
  const sentences = entry.sentences ?? [];
  return (
    <div className="kp-removed-panel">
      <div className="kp-removed-heading">Removed from this key point</div>
      {note ? <div className="kp-removed-note">{note}</div> : null}
      {sentences.map((s) => (
        <div className="kp-removed-sentence" key={`${entry.id ?? ''}-${s.n}`}>
          <div className="kp-removed-text">{s.text}</div>
          {reasonLine(s.mark) ? <div className="kp-removed-reason">{reasonLine(s.mark)}</div> : null}
          {s.words ? <div className="kp-removed-reason">Words the paper does not support: {s.words}</div> : null}
          {s.passage ? <div className="kp-removed-passage">Closest passage in the paper: {s.passage}</div> : null}
        </div>
      ))}
    </div>
  );
}

/** The key points the checker removed whole: a camp and the original text of each. */
function RemovedPointsList({ entries }: { entries: FidelityRemovedEntry[] }) {
  return (
    <div className="kp-removed-panel">
      <div className="kp-removed-heading">Key points removed whole</div>
      <div className="kp-removed-note">Shown for review only. Do not cite.</div>
      {entries.map((entry) => (
        <div className="kp-removed-point-entry" key={entry.id}>
          {entry.camp ? <div className="kp-removed-camp">Camp: {entry.camp}</div> : null}
          {entry.key_point ? (
            <>
              <div className="kp-removed-flagged-label">The key point as it was:</div>
              <div className="kp-removed-text">{entry.key_point.point}</div>
            </>
          ) : null}
          {(entry.sentences ?? [])
            .filter((s) => s.mark)
            .map((s, i) => (
              <div key={`${entry.id ?? ''}-${i}`}>
                <div className="kp-removed-flagged-label">Flagged by the check:</div>
                <div className="kp-removed-text">{s.text}</div>
                {reasonLine(s.mark) ? <div className="kp-removed-reason">{reasonLine(s.mark)}</div> : null}
                {s.words ? <div className="kp-removed-reason">Words the paper does not support: {s.words}</div> : null}
                {s.passage ? <div className="kp-removed-passage">Closest passage in the paper: {s.passage}</div> : null}
              </div>
            ))}
        </div>
      ))}
    </div>
  );
}

/** The small mark on a shortened key point; opens the removed text when clicked. */
export function ShortenedMark({ summary, kp }: { summary: PipelineSummary | undefined; kp: KeyPoint }) {
  const [open, setOpen] = useState(false);
  if (!kp.shortened) return null;
  const entry = summary?.fidelity?.removed?.find((r) => r.id === kp.shortened);
  if (!entry) return null;
  return (
    <div className="kp-fidelity-mark-wrap">
      <button
        type="button"
        className="kp-shortened-mark"
        title="The checker removed text the paper does not support"
        aria-expanded={open}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
      >
        {open ? 'Hide removed text' : 'Shortened: show what was removed'}
      </button>
      {open ? <RemovedPanel entry={entry} note={summary?.fidelity?.note} /> : null}
    </div>
  );
}

/** One summary's lines at the top of the pane: whole key points removed, and whether the check ran fully. */
function SummaryFidelityLines({ summary, title }: { summary: PipelineSummary | undefined; title: string }) {
  const [pointsOpen, setPointsOpen] = useState(false);
  const fidelity = summary?.fidelity;
  if (!fidelity) return null;
  const removedPoints = (fidelity.removed ?? []).filter((r) => r.action === 'point');
  const uncheckedLine =
    fidelity.status === 'partial'
      ? `${title}: not fully checked against the paper. ${fidelity.not_checked} of ${fidelity.sentences} sentences were not checked.`
      : fidelity.status === 'not_run'
        ? `${title}: not checked against the paper.`
        : null;
  if (!uncheckedLine && removedPoints.length === 0) return null;
  return (
    <>
      {uncheckedLine ? <div className="kp-fidelity-notice">{uncheckedLine}</div> : null}
      {removedPoints.length > 0 ? (
        <div className="kp-fidelity-notice">
          {title}:{' '}
          {removedPoints.length === 1
            ? '1 key point removed. The paper does not support its first sentence.'
            : `${removedPoints.length} key points removed. In each, the paper does not support the first sentence.`}
          {' '}
          <button
            type="button"
            className="kp-fidelity-link"
            aria-expanded={pointsOpen}
            onClick={(e) => {
              e.stopPropagation();
              setPointsOpen((v) => !v);
            }}
          >
            {pointsOpen ? 'Hide' : 'Show'}
          </button>
        </div>
      ) : null}
      {pointsOpen && removedPoints.length > 0 ? <RemovedPointsList entries={removedPoints} /> : null}
    </>
  );
}

/** The top-of-pane lines for every selected summary whose fidelity block has something to say. */
export function FidelityNotices({
  summaries,
  selected,
  sources,
}: {
  summaries: Record<string, PipelineSummary | undefined>;
  selected: Set<string>;
  sources: Array<{ id: string; title?: string }>;
}) {
  const ids = [...selected].filter((id) => summaries[id]?.fidelity);
  if (ids.length === 0) return null;
  return (
    <div className="kp-fidelity-notices">
      {ids.map((id) => {
        const title = sources.find((s) => s.id === id)?.title || id;
        return <SummaryFidelityLines key={id} summary={summaries[id]} title={title} />;
      })}
    </div>
  );
}