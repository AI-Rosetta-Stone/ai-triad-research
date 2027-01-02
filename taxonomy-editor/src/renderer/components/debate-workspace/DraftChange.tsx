// Copyright (c) 2027 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/4019 (Design): after a change is saved: the items that changed, new words marked, and what they said before.

import { useState } from 'react';
import type { DraftProblem } from '@lib/debate/draftTest/types';
import { passageChange } from './draftChangeModel';
import { placesIn } from './draftJoinedModel';
import { pieces } from './DraftReflowed';
import { leadIns } from './draftReflow';
import './DraftReflow.css';

const withLeadIns = <T extends { level: number; changed: boolean }>(items: readonly T[]): T[] => {
  const keep = leadIns(items.map(i => i.level), i => items[i].changed);
  return items.filter((_, i) => keep.has(i));
};

export function DraftChange({ before, after, wrapped, passage, label, problem }: { before: string; after: string; wrapped?: boolean; passage: string; label: string; problem: DraftProblem }) {
  const [whole, setWhole] = useState(false);
  const { now, was } = passageChange(before, after, wrapped);
  const marked = now.some(item => item.segments.some(s => s.added));
  // The words objected to are marked where they stood.
  const places = placesIn(before, problem);
  const old = withLeadIns(was.map(item => ({ ...item, changed: item.changed || places.some(p => p.from < item.to && p.to > item.from) })));
  return (
    <>
      <h3>Your change to {passage}</h3>
      {marked && <p className="dr-muted">New words are marked.</p>}
      <blockquote className="dr-reflow">
        {(whole ? now : withLeadIns(now)).map((item, i) => (
          <p key={i} className={`dr-level-${item.level}`}>
            {item.segments.map((s, k) => <span key={k}>{k > 0 && ' '}{s.added ? <ins>{s.text}</ins> : s.text}</span>)}
            {item.removed && <span className="dr-removed">{item.segments.length > 0 && ' '}You removed words here.</span>}
          </p>
        ))}
      </blockquote>
      <button type="button" className="dp-link dr-back" aria-expanded={whole} onClick={() => setWhole(v => !v)}>
        {whole ? 'Show only what changed' : 'Show the whole passage'}
      </button>
      {old.length > 0 && (
        <div className="dr-answered">
          <p className="dr-label">{label}</p>
          <blockquote className="dr-reflow">{old.map(item => <p key={item.from} className={`dr-level-${item.level}`}>{pieces(before, item, places)}</p>)}</blockquote>
        </div>
      )}
    </>
  );
}
