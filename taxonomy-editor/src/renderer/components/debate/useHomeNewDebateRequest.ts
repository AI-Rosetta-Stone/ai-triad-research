// t/1491 (t/1487 D): consumes the debate store's pendingNewDebate, set by Home. Same pattern as pendingOpenCommunityId:
// Home sets the request and switches to the Debate tab; the tab, once mounted, runs the quota pre-check the plain
// '+ New Debate' path runs, opens New Debate prefilled, and clears the request. A quota refusal still clears it.
import { useEffect } from 'react';
import { useDebateStore } from '../../hooks/useDebateStore';

export interface HomePrefill { topic: string; sourceType?: 'document' | 'url' }

export function useHomeNewDebateRequest(
  checkQuota: () => Promise<boolean>,
  setPrefill: (p: HomePrefill) => void,
  setShowDialog: (open: boolean) => void,
): void {
  const pending = useDebateStore(s => s.pendingNewDebate);
  const clear = useDebateStore(s => s.clearPendingNewDebate);
  useEffect(() => {
    if (!pending) return;
    clear(); // consume first: the quota await must not let a re-render open the dialog twice
    void checkQuota().then((ok) => {
      if (!ok) return;
      setPrefill({ topic: pending.topic ?? '', sourceType: pending.sourceType });
      setShowDialog(true);
    });
  }, [pending, clear, checkQuota, setPrefill, setShowDialog]);
}
