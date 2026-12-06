// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1382: the Home specimen link's target. Picks one candidate from the community list (list fields only), keeps it for the
// session, and returns null (so Home renders no link) when there is none: empty list or failed load. On the desktop build
// (t/1382, TL p/157#62) the source is the local debate list there. Each no-link case logs a WARN with its reason.

import { useEffect, useState } from 'react';
import { api, isElectronMode } from '@bridge';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { pickFromSource, readHomeReplayId, writeHomeReplayId, homeReplayPath, type HomeReplaySource } from './homeReplay';

/** Desktop: the debates saved on this machine. Web: the community list. */
export function defaultHomeReplaySource(): HomeReplaySource {
  return isElectronMode()
    ? { kind: 'local', list: () => api.listDebateSessions() }
    : { kind: 'community', list: () => api.listCommunityDebates() };
}

function warnNoLink(reason: string): void {
  getGlobalRecorder()?.record({
    type: 'system.error', component: 'home-replay', level: 'warn',
    message: `Home example-debate link hidden: ${reason} (WARN: no candidate)`,
  });
}

/** The in-app path of the Home example debate, or null while loading and when there is no candidate. */
export function useHomeReplayPath(source: HomeReplaySource = defaultHomeReplaySource()): string | null {
  const [id, setId] = useState<string | null>(readHomeReplayId);
  useEffect(() => {
    if (id) return;
    let cancelled = false;
    void (async () => {
      try {
        const { picked, listed } = await pickFromSource(source);
        if (cancelled) return;
        if (!picked) {
          warnNoLink(listed > 0
            ? `none of ${listed} ${source.kind} debates is closed with at least 10 turns and all three perspectives`
            : `the ${source.kind} debate list is empty`);
          return;
        }
        writeHomeReplayId(picked.id);
        setId(picked.id);
      } catch (err) {
        if (!cancelled) {
          getGlobalRecorder()?.record({
            type: 'system.error', component: 'home-replay', level: 'warn',
            message: `Home example-debate link hidden: the ${source.kind} debate list failed to load (WARN: no candidate)`,
            error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
          });
        }
      }
    })();
    return () => { cancelled = true; };
  }, [id]);
  return id ? homeReplayPath(id, source.kind) : null;
}
