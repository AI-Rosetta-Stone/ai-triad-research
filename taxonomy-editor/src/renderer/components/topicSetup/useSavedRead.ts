// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3193: what a step already saved, whether this screen or PowerShell saved it. A file that cannot be read is said, never treated as empty.

import { useEffect, useRef, useState } from 'react';
import { getGlobalRecorder } from '@lib/flight-recorder/index';

type Read<T> = ({ state: 'ok' } & T) | { state: 'absent' } | { state: 'invalid'; problem: string };

export function useSavedRead<T>(read: () => Promise<Read<T>>, apply: (found: T) => void, /** Change it to read again. */ again = 0): { loading: boolean; problem: string | null } {
  const [loading, setLoading] = useState(true);
  const [problem, setProblem] = useState<string | null>(null);
  const latest = useRef({ read, apply });
  latest.current = { read, apply };

  useEffect(() => {
    let live = true;
    latest.current.read().then(found => {
      if (!live) return;
      if (found.state === 'ok') latest.current.apply(found);
      setProblem(found.state === 'invalid' ? found.problem : null); // a later read that works clears an earlier failure
      setLoading(false);
    }).catch((err: unknown) => {
      const e = err as Error;
      getGlobalRecorder()?.record({ type: 'system.error', component: 'topic-setup', level: 'error', message: 'a saved setup file could not be read', error: { name: e.name, message: e.message, stack: e.stack } });
      if (!live) return;
      setProblem('What was saved for this step could not be read.');
      setLoading(false);
    });
    return () => { live = false; };
  }, [again]);

  return { loading, problem };
}
