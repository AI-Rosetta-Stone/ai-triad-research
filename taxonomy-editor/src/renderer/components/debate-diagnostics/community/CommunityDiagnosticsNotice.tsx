// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import type { CommunityDiagnosticsState } from './useCommunityDiagnostics';
import './CommunityDiagnostics.css';

export function CommunityDiagnosticsNotice({ state, onRetry }: { state: CommunityDiagnosticsState; onRetry: () => void }) {
  if (state === 'idle') return null;
  if (state === 'loading') return <p className="community-diag-notice" role="status">Loading diagnostics…</p>;
  return (
    <p className="community-diag-notice" role="alert">
      Couldn&apos;t load this debate&apos;s diagnostics. <button type="button" className="btn" onClick={onRetry}>Retry</button>
    </p>
  );
}
