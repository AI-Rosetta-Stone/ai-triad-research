// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3155: one read of the source marks per document (one document serves one topic). A failure or 'cannot-tell' is NOT "no marks":
// the node's detail then says its sources could not be checked, and one WARN is recorded.

import { useEffect, useState } from 'react';
import { api } from '@bridge';
import { getGlobalRecorder } from '@lib/flight-recorder/index';

export type SourceMarks =
  | { kind: 'none' }                                            // the setting is off, or still loading
  | { kind: 'marks'; noSource: ReadonlySet<string>; cited: ReadonlyMap<string, number> }  // cited: node -> documents it cites (desktop only)
  | { kind: 'unchecked' };

const NONE: SourceMarks = { kind: 'none' };
let loading: Promise<SourceMarks> | null = null;

function unchecked(problem: string, err?: Error): SourceMarks {
  getGlobalRecorder()?.record({
    type: 'system.error', component: 'source-marks', level: 'warn', message: `Sources could not be checked: ${problem}`,
    ...(err ? { error: { name: err.name, message: err.message, stack: err.stack } } : {}),
  });
  return { kind: 'unchecked' };
}

export function loadSourceMarks(): Promise<SourceMarks> {
  const read = api.getSourceMarks;
  if (!read) return Promise.resolve(NONE);
  loading ??= Promise.resolve().then(read).then( // a bridge that throws outright is a failed read, not a crashed list
    (a): SourceMarks => {
      if (a.status === 'off') return NONE;
      if (a.status === 'marks') return { kind: 'marks', noSource: new Set(a.noSourceNodeIds), cited: new Map(Object.entries(a.citedDocumentCounts ?? {})) };
      return unchecked(`the server answered '${a.status}'`);
    },
    (err: unknown) => unchecked('the request failed', err as Error),
  );
  return loading;
}

export function useSourceMarks(): SourceMarks {
  const [marks, setMarks] = useState<SourceMarks>(NONE);
  useEffect(() => {
    let live = true;
    void loadSourceMarks().then(m => { if (live) setMarks(m); });
    return () => { live = false; };
  }, []);
  return marks;
}

/** TEST ONLY. */
export function resetSourceMarksForTests(): void {
  loading = null;
}
