// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1812 (TL review of #6603): a lazy chunk that fails to load (a tab opened before a deploy asks for a chunk that is gone, or the network drops) must not
// take the app down: Suspense does not catch errors. The failure is caught at section size and offers Retry, which builds a new lazy import and remounts.

import { lazy, Suspense, useMemo, useState, type ComponentType, type ReactNode } from 'react';
import { SectionErrorBoundary } from './SectionErrorBoundary';

interface Props<P extends object> {
  section: string;
  /** A stable loader (module level): `() => import('./X')`. */
  load: () => Promise<{ default: ComponentType<P> }>;
  fallback: ReactNode;
  props: P;
}

export function RetryableLazy<P extends object>({ section, load, fallback, props }: Props<P>) {
  const [attempt, setAttempt] = useState(0);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- a new attempt is a new lazy component, on purpose
  const Lazy = useMemo(() => lazy(load), [load, attempt]);
  return (
    <SectionErrorBoundary key={attempt} section={section} onRetry={() => setAttempt(a => a + 1)}>
      <Suspense fallback={fallback}><Lazy {...(props as P & React.JSX.IntrinsicAttributes)} /></Suspense>
    </SectionErrorBoundary>
  );
}
