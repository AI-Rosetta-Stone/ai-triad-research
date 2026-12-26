// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3155: one read of the source marks per document (one document serves one topic). A failure or 'cannot-tell' is NOT "no marks":
// the node's detail then says its sources could not be checked, and one WARN is recorded.

import { useEffect, useState } from 'react';
import { api } from '@bridge';
import { getGlobalRecorder } from '@lib/flight-recorder/index';

export type SourceMarks =
  | { kind: 'none' }                                            // the setting is off, or still loading
  | { kind: 'marks'; noSource: ReadonlySet<string>; cited: ReadonlyMap<string, number>; notIndexed: number }  // cited: node -> documents it cites (desktop only)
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
      if (a.status === 'marks') return { kind: 'marks', noSource: new Set(a.noSourceNodeIds), cited: new Map(Object.entries(a.citedDocumentCounts ?? {})), notIndexed: a.nodesNotIndexed ?? 0 };
      return unchecked(`the server answered '${a.status}'`);
    },
    (err: unknown) => unchecked('the request failed', err as Error),
  );
  return loading;
}

// t/3305: on the desktop the index is rebuilt outside the app, so the marks are read again when the window comes back to the front.
// One listener for every screen that shows marks, so a return reads once.
const screens = new Set<(m: SourceMarks) => void>();

function readAgain(): void {
  loading = null;
  void loadSourceMarks().then(m => screens.forEach(show => show(m)));
}

function watch(show: (m: SourceMarks) => void): () => void {
  if (screens.size === 0 && 'electronAPI' in window) window.addEventListener('focus', readAgain);
  screens.add(show);
  return () => {
    screens.delete(show);
    if (screens.size === 0) window.removeEventListener('focus', readAgain);
  };
}

export function useSourceMarks(): SourceMarks {
  const [marks, setMarks] = useState<SourceMarks>(NONE);
  useEffect(() => {
    let live = true;
    const stop = watch(setMarks);
    void loadSourceMarks().then(m => { if (live) setMarks(m); });
    return () => { live = false; stop(); };
  }, []);
  return marks;
}

/** TEST ONLY. */
export function resetSourceMarksForTests(): void {
  loading = null;
}
