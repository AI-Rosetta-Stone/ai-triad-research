// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2333: true from `px` of window width up. An environment with no matchMedia (the jsdom unit tests) reads as wide; a browser always has it.

import { useEffect, useState } from 'react';

const query = (px: number): MediaQueryList | null => (typeof window.matchMedia === 'function' ? window.matchMedia(`(min-width: ${px}px)`) : null);

export function useMinWidth(px: number): boolean {
  const [matches, setMatches] = useState(() => query(px)?.matches ?? true);
  useEffect(() => {
    const mq = query(px);
    if (!mq) return;
    const handler = (e: MediaQueryListEvent) => setMatches(e.matches);
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }, [px]);
  return matches;
}
