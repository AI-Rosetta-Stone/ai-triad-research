// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3565: "Past reflection edits" as the app opens it: the newest run (or the one picked), read and written through the desktop bridge. The caller offers
// it on the desktop only.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { errorMessage } from '@lib/debate/errors';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { useTopic } from '../../../topic/TopicProvider';
import { useTaxonomyStore } from '../../../hooks/useTaxonomyStore';
import type { TabId } from '../../../types/taxonomy';
import { PastEditReview } from './PastEditReview';
import { loadedNodes, openRun, pastEditActions, screenIdeas } from './pastEditData';

type Loaded = Awaited<ReturnType<typeof openRun>>;

export function PastEditPage({ onClose }: { onClose: () => void }) {
  const topic = useTopic();
  const otherUnsaved = useTaxonomyStore(s => s.dirty.size > 0);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  // A ref, so a write already under way reads back whichever run is picked by then.
  const picked = useRef<string | null>(null);
  const reread = useCallback(async () => {
    try {
      setLoaded(await openRun(picked.current));
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      getGlobalRecorder()?.record({ type: 'system.error', component: 'PastEditPage', level: 'error', message: 'Reading the past-edit review failed', error: { name: error.name, message: error.message, stack: error.stack } });
      setProblem(errorMessage(error));
    }
  }, []);
  useEffect(() => { void reread(); }, [reread]);
  const pickRun = useCallback((id: string) => { picked.current = id; void reread(); }, [reread]);

  const openIdea = useCallback((nodeId: string) => {
    onClose();
    const tab = (topic.campByPrefix(nodeId.split('-', 1)[0])?.key as TabId | undefined) ?? 'situations';
    useTaxonomyStore.getState().navigateToNode(tab, nodeId);
  }, [topic, onClose]);

  const runId = loaded?.runId ?? null;
  const actions = useMemo(() => runId ? pastEditActions({ runId, reread, onReloadFailed: setProblem, openIdea }) : null, [runId, reread, openIdea]);
  const ideas = useMemo(() => loaded?.runId != null ? screenIdeas(loaded.read, loadedNodes(), topic) : [], [loaded, topic]);
  const notes = [...(problem ? [problem] : []), ...(loaded?.unreadable.map(u => `A review run can't be read. ${u}`) ?? [])];

  const noteList = notes.map(note => <div key={note} className="past-edit-banner" role="status"><strong>⚠ {note}</strong></div>);
  if (loaded?.runId == null || !actions) {
    return (
      <div className="past-edit past-edit-empty">
        <h1>Past reflection edits</h1>
        {noteList}
        <p>{loaded ? 'No review has been run yet.' : problem ? '' : 'Loading…'}</p>
        <button type="button" className="btn" onClick={onClose}>Close</button>
      </div>
    );
  }
  return (
    <div className="past-edit">
      {noteList}
      <PastEditReview key={loaded.runId} runId={loaded.runId} runCreatedAt={loaded.read.review.created_at} runUpdatedAt={loaded.read.review.updated_at}
        runs={loaded.runs} onRun={pickRun} ideas={ideas} otherUnsaved={otherUnsaved} actions={actions} onClose={onClose} />
    </div>
  );
}
