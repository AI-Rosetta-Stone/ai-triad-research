// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2555: moved verbatim from DebateTab.tsx (split by concern; DebateTab.tsx re-exports the public names).

import { useEffect, useState, useCallback, useSyncExternalStore } from 'react';
import { subscribeRunning, runningCountByTool } from '../../navigation/runningSignal';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { useDebateStore } from '../../hooks/useDebateStore';
import type { CommunityDebate } from '../../hooks/useCommunityStore';
import { DebateWorkspace } from '../debate-workspace';
import type { DebateSession } from '../../types/debate';
import { api } from '@bridge';
import { loadDocument } from '../../utils/loadDocument';
import { absolutePageAddress } from '../../lib/siteAddress';
import { SOURCE_TYPE_LABELS, formatDateLong } from './debateDetailShared';


// ── Community Debate Detail ──

// t/1520/t/4672: iPad/iOS Safari drops auth cookies when window.open'ing a new tab, so on
// mobile navigate in-place via the hash router instead. Mirrors web-bridge.ts isMobilePlatform().
function isMobilePlatform(): boolean {
  return /iPad|iPhone|iPod|Android/i.test(navigator.userAgent)
    || (navigator.maxTouchPoints > 1 && /Macintosh/i.test(navigator.userAgent));
}

/** t/4899 (Design #1): true while the reader's own debate is running. Loading a community debate
 *  in place replaces the global activeDebate, and every in-flight step's createDebateGuard then
 *  discards its output, so we must not load while one runs. The running signal covers a whole run
 *  (between steps too); debateGenerating covers one-off steps outside a leased run. */
function useOwnDebateRunInFlight(): boolean {
  const runningCount = useSyncExternalStore(subscribeRunning, () => runningCountByTool('debate'));
  const generatingOwn = useDebateStore(s => !!s.debateGenerating && !s.communityReadOnly);
  return runningCount > 0 || generatingOwn;
}

export function CommunityDebateDetail({ debate, onExport, exportStatus }: {
  debate: CommunityDebate;
  onExport: (format?: string) => void;
  exportStatus: string | null;
}) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const activeDebate = useDebateStore(s => s.activeDebate);
  const ownRunInFlight = useOwnDebateRunInFlight();

  useEffect(() => {
    if (ownRunInFlight) return; // never replace a running debate; re-runs once it finishes
    let cancelled = false;
    setError(null);
    setLoading(true);
    api.loadCommunityDebateSession(debate.id).then(raw => {
      if (cancelled) return;
      if (raw && typeof raw === 'object' && 'found' in (raw as Record<string, unknown>) && !(raw as Record<string, unknown>).found) {
        setError('Debate not found — it may have been removed.');
        setLoading(false);
        return;
      }
      // t/4899: load community debates in-place (read-only), not as an interstitial
      useDebateStore.getState().loadDebateFromData(raw, { readOnly: true });
      setLoading(false);
    }).catch(err => {
      if (cancelled) return;
      getGlobalRecorder()?.record({
        type: 'system.error',
        component: 'community-debate-detail',
        level: 'error',
        message: 'Failed to load community debate detail',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      setError('Could not load debate.');
      setLoading(false);
    });
    return () => { cancelled = true; };
  }, [debate.id, ownRunInFlight]);

  const handleOpenWindow = useCallback(() => {
    // iPad/iOS Safari drops auth cookies when window.open'ing a new tab (t/1520), so on mobile
    // load the popout in this tab instead of a new window. t/843: a full-document load, never a
    // bare `location.hash =` — a fragment navigation fires popstate, WebHistory restores /debate
    // from it, and DEBATE_ROUTE then closes the very debate the reader asked for.
    const hash = `debate-window?id=${encodeURIComponent(debate.id)}&source=community`;
    if (isMobilePlatform()) {
      loadDocument(`${absolutePageAddress('/')}#${hash}`);
    } else {
      window.open(`${absolutePageAddress('/')}#${hash}`, '_blank');
    }
  }, [debate.id]);

  // t/4672 (PI) intent — a tapped community debate lands directly in the debate view, with no
  // interstitial — is met by the in-place render below (t/4899) at every width. t/843: the old
  // auto-navigation to #debate-window on mobile is gone; it is what cleared the selection.

  if (ownRunInFlight && activeDebate?.id !== debate.id) {
    return (
      <div className="debate-detail-summary debate-detail-busy-state" role="status">
        <div className="debate-detail-header">
          <h2 className="debate-detail-title">{debate.title}</h2>
        </div>
        <p className="debate-tab-loading-text">
          Your debate is still running. Opening this community debate here would interrupt it,
          so it will open here when the run finishes.
        </p>
        <button type="button" className="btn btn-secondary" onClick={handleOpenWindow}>
          Open in a new window now
        </button>
      </div>
    );
  }

  if (error) {
    return (
      <div className="debate-detail-summary debate-detail-error-state">
        <div className="debate-detail-header">
          <h2 className="debate-detail-title">{debate.title}</h2>
        </div>
        <p className="debate-tab-error-text">{error}</p>
      </div>
    );
  }

  if (loading || !activeDebate || activeDebate.id !== debate.id) {
    return (
      <div className="debate-detail-summary debate-detail-loading-state">
        <div className="debate-detail-header">
          <h2 className="debate-detail-title">{debate.title}</h2>
        </div>
        {loading && <p className="debate-tab-loading-text">Loading debate...</p>}
      </div>
    );
  }

  const meta = debate.community_metadata;
  return (
    <div className="community-debate-in-place">
      {/* t/1316: attribution moved into Details (shared by/on, access). */}
      {/* t/4899 (Design #2): real export of the loaded read-only debate, never a no-op handler. */}
      <DebateWorkspace onExport={onExport} exportStatus={exportStatus} />
    </div>
  );
}

function CommunityStatsSection({ full }: { full: DebateSession | null }) {
  if (!full) return null;
  const turnCount = full.transcript?.filter(t => t.type === 'statement' || t.type === 'opening').length ?? 0;
  const anNodeCount = full.argument_network?.nodes?.length ?? 0;
  const anEdgeCount = full.argument_network?.edges?.length ?? 0;
  return (
    <div className="debate-detail-section">
      <h3>Statistics</h3>
      <div className="debate-detail-stats">
        <div className="debate-detail-stat">
          <span className="debate-detail-stat-value">{turnCount}</span>
          <span className="debate-detail-stat-label">Turns</span>
        </div>
        {anNodeCount > 0 && (
          <div className="debate-detail-stat">
            <span className="debate-detail-stat-value">{anNodeCount}</span>
            <span className="debate-detail-stat-label">Arguments</span>
          </div>
        )}
        {anEdgeCount > 0 && (
          <div className="debate-detail-stat">
            <span className="debate-detail-stat-value">{anEdgeCount}</span>
            <span className="debate-detail-stat-label">Relations</span>
          </div>
        )}
      </div>
    </div>
  );
}

function CommunitySourceSection({ full }: { full: DebateSession | null }) {
  if (!full?.source_type) return null;
  return (
    <div className="debate-detail-section">
      <h3>Source</h3>
      <div className="debate-detail-meta-row">
        <span className="debate-detail-label">Type:</span>
        <span>{SOURCE_TYPE_LABELS[full.source_type] ?? full.source_type}</span>
      </div>
    </div>
  );
}

export function CommunityConfigSection({ full }: { full: DebateSession | null }) {
  if (!(full && full.audience)) return null;
  return (
    <div className="debate-detail-section">
      <h3>Configuration</h3>
      {full.audience && (
        <div className="debate-detail-meta-row">
          <span className="debate-detail-label">Audience:</span>
          <span>{full.audience.replace(/_/g, ' ')}</span>
        </div>
      )}
    </div>
  );
}

function CommunityInfoSection({ debate }: { debate: CommunityDebate }) {
  if (!debate.community_metadata) return null;
  return (
    <div className="debate-detail-section">
      <h3>Community Info</h3>
      <div className="debate-detail-meta-row">
        <span className="debate-detail-label">Submitted:</span>
        <span>{formatDateLong(debate.community_metadata.submitted_at)}</span>
      </div>
      <div className="debate-detail-meta-row">
        <span className="debate-detail-label">Approved:</span>
        <span>{formatDateLong(debate.community_metadata.approved_at)}</span>
      </div>
    </div>
  );
}
