// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3582: File ▸ Past reflection edits (desktop) shows the review screen over the current tab. Nothing is reloaded or
// reset, so unsaved edits stay; closing it, or going to another tab or panel, returns to the app as it was.

import { lazy, Suspense, useCallback, useEffect, useState, type ReactNode } from 'react';
import { api, isElectronMode } from '@bridge';

const PastEditPage = lazy(() => import('../components/debate-workspace/pastEdit/PastEditPage').then(m => ({ default: m.PastEditPage })));

/** `place` names the tab and panel on screen: a change to it means the person went somewhere else. */
export function PastEditHost({ place, children }: { place: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [seenPlace, setSeenPlace] = useState(place);
  if (place !== seenPlace) {
    setSeenPlace(place);
    setOpen(false);
  }

  useEffect(() => (isElectronMode() ? api.onOpenPastEditReview(() => setOpen(true)) : undefined), []);
  const close = useCallback(() => setOpen(false), []);

  if (!open) return <>{children}</>;
  return (
    <Suspense fallback={<div className="loading" role="status"><div className="loading-title">Loading...</div></div>}>
      <PastEditPage onClose={close} />
    </Suspense>
  );
}
