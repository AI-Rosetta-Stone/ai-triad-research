// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1382: the Home specimen link's target. Picks one candidate from the community list (list fields only), keeps it for the
// session, and returns null (so Home renders no link) when there is none: empty list, failed load, or the desktop build,
// where the community list is empty. Each no-link case logs a WARN with its reason.

import { useEffect, useState } from 'react';
import { api } from '@bridge';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import type { CommunityDebate } from '../hooks/useCommunityStore';
import { pickHomeReplay, readHomeReplayId, writeHomeReplayId, homeReplayPath } from './homeReplay';

function warnNoLink(reason: string): void {
  getGlobalRecorder()?.record({
    type: 'system.error', component: 'home-replay', level: 'warn',
    message: `Home example-debate link hidden: ${reason} (WARN: no candidate)`,
  });
}

/** The in-app path of the Home example debate, or null while loading and when there is no candidate. */
export function useHomeReplayPath(): string | null {
  const [id, setId] = useState<string | null>(readHomeReplayId);
  useEffect(() => {
    if (id) return;
    let cancelled = false;
    void (async () => {
      try {
        const list = (await api.listCommunityDebates()) as CommunityDebate[];
        if (cancelled) return;
        const picked = Array.isArray(list) ? pickHomeReplay(list) : null;
        if (!picked) {
          warnNoLink(Array.isArray(list) && list.length > 0
            ? `none of ${list.length} community debates is closed with at least 10 turns and all three perspectives`
            : 'the community debate list is empty or unavailable');
          return;
        }
        writeHomeReplayId(picked.id);
        setId(picked.id);
      } catch (err) {
        if (!cancelled) {
          getGlobalRecorder()?.record({
            type: 'system.error', component: 'home-replay', level: 'warn',
            message: 'Home example-debate link hidden: the community debate list failed to load (WARN: no candidate)',
            error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
          });
        }
      }
    })();
    return () => { cancelled = true; };
  }, [id]);
  return id ? homeReplayPath(id) : null;
}
