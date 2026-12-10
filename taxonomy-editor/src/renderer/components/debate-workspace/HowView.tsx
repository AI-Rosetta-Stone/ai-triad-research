// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1812: the body of the How (details) view: an error line with Retry when the Diagnostics list could not be loaded (the theory page still shows), a
// one-line Loading until a deep link's list is ready, then HowDetails, loaded on demand (a failed chunk is an alert with Retry, not a crash).

import type { DebateSession } from '@lib/debate/types';
import { RetryableLazy } from './RetryableLazy';
import { landOnStatement } from './landOnStatement';

const loadHowDetails = () => import('./HowDetails');

export interface HowViewState {
  item: string;
  at: string | null;
  open: (item: string, at?: string) => void;
  ready: boolean;
  registryFailed: boolean;
  retryRegistry: () => void;
  /** t/1850 */
  entryId?: string | null;
  tab?: string | null;
  hosted?: boolean;
  openEntry?: (id: string | null) => void;
  setEntryTab?: (tab: string) => void;
}

export function HowView({ debate, how }: { debate: DebateSession; how: HowViewState }) {
  return (
    <>
      {how.registryFailed && (
        <p className="how-error" role="alert">
          The Diagnostics list could not be loaded, so only Theory and Mechanisms is shown. <button type="button" className="btn btn-sm" onClick={how.retryRegistry}>Retry</button>
        </p>
      )}
      {how.ready
        ? <RetryableLazy section="How (details)" load={loadHowDetails} fallback={<p className="how-loading" role="status">Loading…</p>}
            props={{ debate, item: how.item, at: how.at, onOpen: how.open, onSelectEntry: (id: string) => landOnStatement(debate.id, id),
              entry: how.entryId ?? null, tab: how.tab ?? null, hosted: !!how.hosted, onOpenEntry: how.openEntry, onTab: how.setEntryTab }} />
        : <p className="how-loading" role="status">Loading…</p>}
    </>
  );
}
