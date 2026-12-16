// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Analytics event emitter — web-only, no-op in Electron.
 *
 * Listens to Zustand store changes for user-meaningful events, buffers them
 * in memory, and flushes to POST /api/analytics/event every 30s or on
 * beforeunload. Generates a per-tab session_id.
 */

import { getClientConfig } from './clientConfig';
import { withClientBuild } from '../bridge/clientBuild';
import { pageAddress } from './siteAddress';
import { gatedInterval, noteAuthMeAnswer } from './pollGate';

interface AnalyticsEvent {
  user: string;
  session_id: string;
  timestamp: string;
  event_type: string;
  category: string;
  detail: Record<string, unknown>;
  duration_ms?: number;
}

const isWeb = import.meta.env.VITE_TARGET === 'web';

let sessionId = '';
let user = '_anonymous';
let buffer: AnalyticsEvent[] = [];
let stopFlushTimer: (() => void) | null = null;
let initialized = false;

function getSessionId(): string {
  if (!sessionId) {
    sessionId = sessionStorage.getItem('analytics_session_id') || crypto.randomUUID();
    sessionStorage.setItem('analytics_session_id', sessionId);
  }
  return sessionId;
}

function emit(eventType: string, category: string, detail: Record<string, unknown> = {}, durationMs?: number): void {
  if (!isWeb || !initialized) return;
  const evt: AnalyticsEvent = {
    user,
    session_id: getSessionId(),
    timestamp: new Date().toISOString(),
    event_type: eventType,
    category,
    detail,
  };
  if (durationMs != null) evt.duration_ms = durationMs;
  buffer.push(evt);
}

/** Sends the buffer by sendBeacon (survives a hidden or closing tab) and empties it (t/1982). */
function beaconFlush(): void {
  if (buffer.length === 0) return;
  // sendBeacon cannot carry request headers, so these beacon posts have no X-Client-Build (t/1987); the 30 s flush above does.
  navigator.sendBeacon(
    pageAddress('/api/analytics/event'),
    new Blob([JSON.stringify({ events: buffer })], { type: 'application/json' }),
  );
  buffer = [];
}

async function flush(): Promise<void> {
  if (buffer.length === 0) return;
  const batch = buffer;
  buffer = [];
  try {
    await fetch(pageAddress('/api/analytics/event'), withClientBuild({
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ events: batch }),
    }));
  } catch {
    /* telemetry — silent by design */
    // Re-queue on failure (drop if buffer gets too large)
    if (buffer.length < getClientConfig().analytics.bufferRequeueLimit) {
      buffer.unshift(...batch);
    }
  }
}

/**
 * Resolve the analytics event `user` id (t/2978). It MUST equal the id the reads
 * query by, or per-user analytics silently mismatch: authenticated users key on the
 * DERIVED storage id (`/api/user/profile`.userId = deriveStorageUserId) — the same id
 * "Your Activity" and the engagement self-filter (analytics.ts) use — NOT the raw
 * principal from `/api/auth/me` (which rewrites e.g. `a@b.com` → `a-at-b-com`, so a
 * raw-written event never matches a derived-id query). Anonymous users keep the
 * per-session/cookie anon key (auth/me.user): profile.userId for anon would collapse
 * every anonymous user into the single id deriveStorageUserId('_local','_local').
 */
export async function resolveAnalyticsUser(): Promise<string> {
  try {
    const [profRes, meRes] = await Promise.all([
      fetch(pageAddress('/api/user/profile'), withClientBuild({})),
      fetch(pageAddress('/api/auth/me'), withClientBuild({})),
    ]);
    const prof = profRes.ok ? (await profRes.json()) as { userId?: string; isAnonymous?: boolean } : null;
    if (prof && prof.isAnonymous === false && prof.userId) return prof.userId;
    const me = meRes.ok ? (await meRes.json()) as { user?: string; anonymous?: boolean } : null;
    noteAuthMeAnswer(me); // t/1982: only an answer with a real boolean counts, so a failed or empty load never marks anyone anonymous
    return me?.user || '_anonymous';
  } catch { /* telemetry — silent by design */ return '_anonymous'; }
}

/** Initialize analytics. Call once after app loads. No-op in Electron. */
export async function initAnalytics(): Promise<void> {
  if (!isWeb || initialized) return;
  initialized = true;

  // Resolve user identity — MUST match the read-side id (t/2978).
  user = await resolveAnalyticsUser();

  // Session start event
  emit('session.start', 'navigation', { userAgent: navigator.userAgent });

  // Subscribe to Zustand store changes (lazy import to avoid circular deps)
  try {
    const { useTaxonomyStore } = await import('../hooks/useTaxonomyStore');
    useTaxonomyStore.subscribe(
      (state, prev) => {
        if (state.activeTab !== prev.activeTab) {
          trackTabSwitch(state.activeTab);
        }
        if (state.selectedNodeId !== prev.selectedNodeId && state.selectedNodeId) {
          trackNodeSelect(state.selectedNodeId);
        }
        if (state.toolbarPanel !== prev.toolbarPanel && state.toolbarPanel) {
          trackPanelOpen(state.toolbarPanel);
        }
      },
    );
  } catch { /* telemetry — silent by design (store not available yet) */ }

  // Flush every 30s, only while the poll gate allows (t/1982: no timer in a hidden or idle anonymous tab);
  // a hidden tab flushes once by beacon below instead.
  stopFlushTimer = gatedInterval(() => { void flush(); }, 30_000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') beaconFlush(); });

  // Flush on page unload
  window.addEventListener('beforeunload', () => {
    emit('session.end', 'navigation');
    beaconFlush();
  });
}

/** Emit a tab switch event. */
export function trackTabSwitch(tab: string): void {
  emit('tab.switch', 'navigation', { tab });
}

/** Emit a node selection event. */
export function trackNodeSelect(nodeId: string, nodeLabel?: string): void {
  emit('node.select', 'taxonomy', { nodeId, label: nodeLabel });
}

/** Emit a toolbar panel open event. */
export function trackPanelOpen(panel: string): void {
  emit('panel.open', 'navigation', { panel });
}

/** Emit a search event. */
export function trackSearch(query: string, resultCount?: number, durationMs?: number): void {
  emit('search', 'search', { query, resultCount }, durationMs);
}

/** Emit a debate lifecycle event. */
export function trackDebateEvent(eventType: string, detail: Record<string, unknown> = {}): void {
  emit(eventType, 'debate', detail);
}

/** Emit a debate-complete event with round count, duration, and optional quality score. */
export function trackDebateComplete(
  debateId: string | undefined,
  turnCount: number,
  durationMs: number,
  qualityScore?: number,
): void {
  emit('debate.complete', 'debate', { debateId, turnCount, qualityScore }, durationMs);
}

/** Emit a debate-abandon event (cancelled, closed, or deleted before completion). */
export function trackDebateAbandon(debateId: string | undefined, reason: string): void {
  emit('debate.abandon', 'debate', { debateId, reason });
}

/** Emit a debate-start event. */
export function trackDebateStart(debateId: string, topic: string, protocol: string): void {
  emit('debate.start', 'debate', { debateId, topic, protocol });
}

/** Emit a debate turn-completed event. */
export function trackDebateTurn(debateId: string, round: number, speaker: string): void {
  emit('debate.turn', 'debate', { debateId, round, speaker });
}

/** Emit a debate extraction event (taxonomy edit applied from reflection). */
export function trackDebateExtraction(debateId: string | undefined, editType: string, nodeId: string): void {
  emit('debate.extraction', 'debate', { debateId, editType, nodeId });
}

/** Emit a taxonomy node mutation event (create, edit, or delete). */
export function trackNodeMutation(action: 'create' | 'edit' | 'delete', pov: string, nodeId: string): void {
  emit(`node.${action}`, 'taxonomy', { pov, nodeId });
}

/** Emit an AI call event with optional token and cost details. */
export function trackAICall(
  model: string,
  durationMs?: number,
  tokens?: { tokens_in?: number; tokens_out?: number; estimated_cost_usd?: number },
): void {
  emit('ai.call', 'ai', { model, ...tokens }, durationMs);
}

/** Emit an export event. */
export function trackExport(format: string, debateId?: string): void {
  emit(`export.${format}`, 'export', { format, debateId });
}

/** Emit a config change event. */
export function trackConfigChange(setting: string, value: unknown): void {
  emit('config.change', 'config', { setting, value });
}

/** Detail shape for `view.dwell` (t/2466). See docs/ux/usage-analytics-instrumentation.md §2.3. */
export interface ViewDwellDetail {
  subject_type: 'node' | 'tab' | 'panel';
  subject_id: string;
  pov: string | null;
  cat: string | null;
  tab: string;
  engaged_ms: number;
  wall_ms: number;
  engaged: boolean;
  capped: boolean;
  close_reason: 'subject_change' | 'idle' | 'hidden' | 'unload';
}

/**
 * Emit a `view.dwell` event on visit close (DwellTracker, t/2466). `duration_ms`
 * on the wire event reuses `engaged_ms` — the existing schema field, per §2.3.
 */
export function trackViewDwell(category: string, detail: ViewDwellDetail): void {
  emit('view.dwell', category, detail as unknown as Record<string, unknown>, detail.engaged_ms);
}

/** Stop the flush timer. */
export function stopAnalytics(): void {
  stopFlushTimer?.();
  stopFlushTimer = null;
  void flush();
  initialized = false;
}
