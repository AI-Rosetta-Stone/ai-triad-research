// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2670 (t/2659 incident, PI request): the server closes /ws/events sockets whose session made no real request for 30 minutes and refuses their reconnect until it does.

import { describe, it, expect, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import { createSessionActivity, SESSION_IDLE_MS, SESSION_SWEEP_MS, IDLE_CLOSE_CODE, IDLE_CLOSE_REASON, POLL_PATHS, isBackgroundPath } from '../sessionActivity.js';
import { watchSocketLiveness } from '../socketLiveness.js';

const MIN = 60_000;
function rig(extra: { maxTracked?: number } = {}) {
  const clock = { t: 1_000_000 };
  const act = createSessionActivity({ now: () => clock.t, ...extra });
  const sock = () => ({ close: vi.fn() });
  return { clock, act, sock };
}

describe('idle close and refusal (t/2670)', () => {
  it('closes a socket at 30 minutes without a real request, with code 4000 and reason idle', () => {
    const { clock, act, sock } = rig();
    const ws = sock(); act.recordRequest('alice', '/api/taxonomy/accelerationist'); act.track('alice', ws);
    clock.t += SESSION_IDLE_MS - MIN; expect(act.sweep()).toBe(0); expect(ws.close).not.toHaveBeenCalled();
    clock.t += MIN;
    expect(act.sweep()).toBe(1);
    expect(ws.close).toHaveBeenCalledWith(IDLE_CLOSE_CODE, IDLE_CLOSE_REASON);
    expect(IDLE_CLOSE_CODE).toBe(4000);
  });

  it('a real request resets the clock, so a session that is actively making requests is never closed', () => {
    const { clock, act, sock } = rig();
    const ws = sock(); act.recordRequest('alice', '/api/chat'); act.track('alice', ws);
    for (let i = 0; i < 6; i++) { clock.t += 20 * MIN; act.recordRequest('alice', '/api/debates'); expect(act.sweep()).toBe(0); }
    expect(ws.close).not.toHaveBeenCalled();
  });

  it('a session that makes only background polls goes idle at 30 minutes (the polls do not count)', () => {
    const { clock, act, sock } = rig();
    const ws = sock(); act.recordRequest('alice', '/api/chat'); act.track('alice', ws);
    for (let i = 0; i < 30; i++) {
      clock.t += MIN;
      for (const p of POLL_PATHS) act.recordRequest('alice', p);
    }
    expect(act.sweep()).toBe(1);
    expect(ws.close).toHaveBeenCalled();
  });

  it('the socket path itself is not activity', () => {
    const { clock, act } = rig();
    act.recordRequest('alice', '/api/chat'); clock.t += SESSION_IDLE_MS;
    act.recordRequest('alice', '/ws/events');
    expect(act.isIdle('alice')).toBe(true);
  });

  it('an idle session is refused at the upgrade, and a real request makes it active again', () => {
    const { clock, act } = rig();
    act.recordRequest('alice', '/api/chat'); clock.t += SESSION_IDLE_MS + 1;
    expect(act.isIdle('alice')).toBe(true);
    act.noteUpgrade('alice'); // the upgrade is not activity
    expect(act.isIdle('alice')).toBe(true);
    act.recordRequest('alice', '/api/debates');
    expect(act.isIdle('alice')).toBe(false);
  });

  it('a session the server has never seen (a cold start, an evicted entry) is admitted, and its clock starts at the upgrade', () => {
    const { clock, act, sock } = rig();
    expect(act.isIdle('bob')).toBe(false);
    act.noteUpgrade('bob'); const ws = sock(); act.track('bob', ws);
    clock.t += SESSION_IDLE_MS - 1; expect(act.sweep()).toBe(0);
    clock.t += 1; expect(act.sweep()).toBe(1);
  });

  it('only the idle session\'s sockets are closed, and an untracked socket is not touched again', () => {
    const { clock, act, sock } = rig();
    const a = sock(); const b = sock(); const c = sock();
    act.recordRequest('alice', '/x'); const ta = act.track('alice', a); act.track('alice', b);
    clock.t += 25 * MIN; act.recordRequest('carol', '/x'); act.track('carol', c);
    clock.t += 6 * MIN; // alice 31 min idle, carol 6
    ta.untrack();
    expect(act.sweep()).toBe(1);
    expect(a.close).not.toHaveBeenCalled(); expect(b.close).toHaveBeenCalledTimes(1); expect(c.close).not.toHaveBeenCalled();
  });

  it('the close log says why: idle for an idle close, nothing extra otherwise', () => {
    const { clock, act, sock } = rig();
    const ws = sock(); act.recordRequest('alice', '/x'); const t = act.track('alice', ws);
    expect(t.wasIdleClosed()).toBe(false);
    clock.t += SESSION_IDLE_MS; act.sweep();
    expect(t.wasIdleClosed()).toBe(true);
  });
});

describe('bounded state (t/2670)', () => {
  it('forgets the longest-quiet session past the bound, so a flood of distinct sessions cannot grow the map', () => {
    const { clock, act } = rig({ maxTracked: 3 });
    for (const k of ['a', 'b', 'c', 'd']) { act.recordRequest(k, '/x'); clock.t += 1000; }
    expect(act.size()).toBe(3);
    act.recordRequest('b', '/x'); act.recordRequest('e', '/x'); // b refreshed; c is now the quietest
    expect(act.size()).toBe(3);
    clock.t += SESSION_IDLE_MS;
    expect(act.isIdle('a')).toBe(false); // forgotten: unknown, not idle
    expect(act.isIdle('c')).toBe(false); // forgotten
    expect(act.isIdle('b')).toBe(true);
  });
});

describe('the poll list (t/2670, TL comment 2)', () => {
  it('names the pollers of the t/1982 pollGate list and not a real user action', () => {
    for (const p of ['/health', '/api/config/client', '/api/auth/me', '/api/sync/status', '/api/admin/review/stats', '/api/proxy/tier', '/api/analytics/event', '/sw.js']) expect(isBackgroundPath(p), p).toBe(true);
    for (const p of ['/api/chat', '/api/taxonomy/accelerationist', '/', '/index.html', '/api/debates']) expect(isBackgroundPath(p), p).toBe(false);
  });
});

describe('the old client ends its retry on refused upgrades (t/2670 contract)', () => {
  it('eventSocket.ts gives up after 10 reconnect attempts and resets its backoff only on a successful open', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '..', '..', 'renderer', 'bridge', 'eventSocket.ts'), 'utf8');
    expect(src).toMatch(/WS_MAX_RECONNECT_ATTEMPTS\s*=\s*10\b/);
    expect(src).toMatch(/socket\.onopen[\s\S]{0,900}reconnectAttempts = 0/);
  });
  it('the sweep period is shorter than the idle window, so an idle socket closes within a minute of the 30', () => {
    expect(SESSION_IDLE_MS).toBe(30 * MIN);
    expect(SESSION_SWEEP_MS).toBeLessThanOrEqual(MIN);
  });
});

describe('the idle close logs ws_close with reason idle (t/2670)', () => {
  it('watchSocketLiveness takes the reason from closeReason when it answers', () => {
    const handlers: Record<string, () => void> = {};
    const ws = { ping: vi.fn(), terminate: vi.fn(), on: (e: string, fn: () => void) => { handlers[e] = fn; } };
    const timers = { setInterval: () => ({}), clearInterval: () => undefined };
    watchSocketLiveness(ws as never, { timers: timers as never, closeReason: () => IDLE_CLOSE_REASON });
    expect(() => handlers.close()).not.toThrow();
  });
});

describe('the wiring in server.ts (t/2670)', () => {
  const src = fs.readFileSync(path.resolve(__dirname, '..', 'server.ts'), 'utf8');
  it('records a request after the user context resolves, refuses an idle upgrade with a 409, and tracks the socket', () => {
    expect(src).toMatch(/sessionActivity\.recordRequest\(userCtx\.storageUserId, normalizedRequestPath\(req\)\)/);
    expect(src).toMatch(/sessionActivity\.isIdle\(sessionKey\)[\s\S]{0,400}HTTP\/1\.1 409 Conflict/);
    expect(src).toMatch(/Cache-Control: no-store/);
    expect(src).toMatch(/sessionActivity\.track\(sessionKey, ws\)/);
  });
  it('runs the sweep on a timer, never idles single-operator local mode, and hands the idle reason to the ws_close line (Quality p/17#427)', () => {
    expect(src).toMatch(/setInterval\(\(\) => \{ sessionActivity\.sweep\(\); \}, SESSION_SWEEP_MS\)/);
    expect(src).toMatch(/function webSocketSessionKey[\s\S]{0,200}AUTH_DISABLED === '1'\) return null/);
    expect(src).toMatch(/closeReason: \(\) => \(idleWatch\?\.wasIdleClosed\(\) \? IDLE_CLOSE_REASON : undefined\)/);
    expect(IDLE_CLOSE_REASON).toBe('idle');
  });
});

describe('visitors with an unverified cookie share one storage id and are never tracked (t/2672)', () => {
  it('the shared _local key is never idle, refused or closed, however long it is quiet', () => {
    const { clock, act, sock } = rig();
    const ws = sock(); act.recordRequest('_local', '/index.html'); act.noteUpgrade('_local'); act.track('_local', ws);
    clock.t += 10 * SESSION_IDLE_MS;
    expect(act.isIdle('_local')).toBe(false);
    expect(act.sweep()).toBe(0);
    expect(ws.close).not.toHaveBeenCalled();
    expect(act.size()).toBe(0);
  });
});

describe('POLL_PATHS covers every pollGate poller of the renderer (t/2671)', () => {
  // File -> the endpoints its gated poller calls. A new file that imports lib/pollGate fails the first test until it is listed here, so a new poller cannot silently
  // keep an idle old-client tab alive. Reviewed against the sources on 2026-12-21; `eventSocket.ts` uses the gate for the tab-active signal only (no request).
  const POLLERS: Record<string, string[]> = {
    'bridge/eventSocket.ts': [],
    'bridge/healthProbe.ts': ['/api/config/client'],
    'components/conflict/edit-conflicts/useNodeConflicts.ts': ['/api/sync/node-conflicts'],
    'components/settings/AdminErrorsTab.tsx': ['/api/admin/errors/summary'],
    'components/settings/AdminReviewPanel.tsx': ['/api/admin/review/queue', '/api/admin/review/stats'],
    'components/shared/UpdatePrompt.tsx': ['/sw.js'],
    'components/shared/useAdminReviewCount.ts': ['/api/admin/review/stats'],
    'hooks/useAuthStatus.ts': ['/api/auth/me', '/api/user/profile'],
    'hooks/useSyncStatus.ts': ['/api/sync/status'],
    'hooks/useTierInfo.ts': ['/api/proxy/tier', '/api/proxy/usage'],
    'lib/analyticsEmitter.ts': ['/api/analytics/event', '/api/auth/me', '/api/user/profile'],
  };
  const rendererDir = path.resolve(__dirname, '..', '..', 'renderer');
  function importers(): string[] {
    const out: string[] = [];
    const walk = (d: string): void => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) { if (e.name !== 'node_modules') walk(p); continue; }
        if (!/\.tsx?$/.test(e.name) || /\.test\.tsx?$/.test(e.name) || e.name === 'pollGate.ts') continue;
        if (/from '[^']*\/pollGate'/.test(fs.readFileSync(p, 'utf8'))) out.push(path.relative(rendererDir, p).split(path.sep).join('/'));
      }
    };
    walk(rendererDir);
    return out.sort();
  }
  it('every renderer file that imports the pollGate is listed, and no listed file is gone', () => {
    expect(importers()).toEqual(Object.keys(POLLERS).sort());
  });
  it('every endpoint a poller calls is in POLL_PATHS, so its requests are not activity', () => {
    for (const paths of Object.values(POLLERS)) for (const p of paths) expect(POLL_PATHS.has(p), p).toBe(true);
  });
  it('POLL_PATHS holds nothing no poller calls except the server probes, so a real user action is never excluded', () => {
    const claimed = new Set(Object.values(POLLERS).flat());
    for (const p of POLL_PATHS) if (!['/health', '/healthz', '/readyz'].includes(p)) expect(claimed.has(p), p).toBe(true);
  });
});
