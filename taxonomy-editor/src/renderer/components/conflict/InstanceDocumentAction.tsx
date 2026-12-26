// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3539 (D-291): the document a conflict instance quotes, looked up by its id in the source index.

import { useEffect, useState } from 'react';
import { api } from '@bridge';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { DocumentAction, type QuotedDocument } from '../analysis/DocumentAction';

export type SourceIndex = Map<string, QuotedDocument> | 'failed' | null;

/** The source index, read once when there is something to look up; null while it loads. */
export function useSourceIndex(wanted: boolean): SourceIndex {
  const [index, setIndex] = useState<SourceIndex>(null);
  useEffect(() => {
    if (!wanted) return;
    let cancelled = false;
    api.discoverSources()
      .then(list => { if (!cancelled) setIndex(new Map((list as QuotedDocument[]).map(s => [s.id, s]))); })
      .catch(err => {
        getGlobalRecorder()?.record({
          type: 'system.error', component: 'conflict-detail', level: 'warn', message: 'Source index unavailable; instances show no document link',
          error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
        });
        console.warn('WARN source index unavailable; conflict instances show no document link', err);
        if (!cancelled) setIndex('failed');
      });
    return () => { cancelled = true; };
  }, [wanted]);
  return index;
}

export function InstanceDocumentAction({ docId, index }: { docId: string; index: SourceIndex }) {
  if (!docId || index === null) return null;
  // A failed read is not "no link is stored".
  if (index === 'failed') return <div className="fsc-error" role="status">The document's link could not be loaded.</div>;
  return <div className="cd-evidence-doc-action"><DocumentAction source={index.get(docId) ?? { id: docId }} /></div>;
}
