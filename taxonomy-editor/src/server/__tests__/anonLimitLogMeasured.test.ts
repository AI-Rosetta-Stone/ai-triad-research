// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/723 (Diagnostics p/324#19): the 'Anonymous request refused' warn carries the limit and the MEASURED figure (bytes for the
// save-size rule, an entry count for the entry rules), so a refusal can be sized from the log. The 403 body is unchanged:
// it still carries only the limit. Real request context, real save check.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ServerResponse } from 'http';

const h = vi.hoisted(() => ({ warn: vi.fn() }));
vi.mock('../logger.js', () => {
  const l = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() });
  return { log: { server: l(), api: { ...l(), warn: h.warn }, ai: l(), security: l() }, getRequestId: () => 'r' };
});
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));

import { runWithUser } from '../security/userContext.js';
import { refuseAnonDebateSave, ANON_DEBATE_MAX_TOTAL_ENTRIES, anonDebateLimitsConfig } from '../routes/anonDebateLimits.js';
import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/builtinContext.js';

const DEBATERS = ['accelerationist', 'safetyist', 'skeptic'];
const entry = (type: string, speaker: string, content = 'x') => ({ id: `${type}-${Math.random()}`, type, speaker, content, taxonomy_refs: [] });
const quick = (over: Record<string, unknown> = {}) => ({
  id: 'd1', protocol_id: 'structured', active_povers: DEBATERS, user_is_pover: false, _saveVersion: 1,
  adaptive_staging: { enabled: true, pacing: 'moderate', step_mode: false, phase_bounds_override: { maxConfrontationRounds: 1, maxArgumentationRounds: 1, maxConcludingRounds: 1 } },
  transcript: DEBATERS.map(d => entry('opening', d)),
  ...over,
});
const ANON = { userId: 'anonymous', storageUserId: 'anon-0f8fad5b-d9cb-469f-a165-8c7c0e2c1a11', isAnonymous: true, anonymousSessionId: '0f8fad5b-d9cb-469f-a165-8c7c0e2c1a11' };
function res() {
  const out = { status: 0, body: undefined as Record<string, unknown> | undefined };
  const r = { writeHead: (s: number) => { out.status = s; }, end: (b?: string) => { out.body = b ? JSON.parse(b) : undefined; } } as unknown as ServerResponse;
  return { r, out };
}
const savedAuth = process.env.AUTH_OPTIONAL;
beforeEach(() => { h.warn.mockClear(); process.env.AUTH_OPTIONAL = '1'; delete process.env.AUTH_DISABLED; });
afterEach(() => { if (savedAuth === undefined) delete process.env.AUTH_OPTIONAL; else process.env.AUTH_OPTIONAL = savedAuth; });
const refusal = () => h.warn.mock.calls.map(c => c[0] as Record<string, unknown>).find(f => f.component === 'anon-limits' && f.code);

describe('t/723: the refusal log line carries limit and measured', () => {
  it('save size: detail bytes, limit = the cap, measured = the real byte count above it', () => {
    const max = anonDebateLimitsConfig().saveMaxBytes;
    const session = quick({ transcript: [...DEBATERS.map(d => entry('opening', d)), entry('statement', 'skeptic', 'y'.repeat(max))] });
    const { r, out } = res();
    expect(runWithUser(ANON as never, () => refuseAnonDebateSave(r, session, BUILTIN_AI_CONTEXT))).toBe(true);
    const line = refusal();
    expect(line).toMatchObject({ code: 'anon_debate_turns', detail: 'bytes', limit: max });
    expect(line?.measured).toBe(Buffer.byteLength(JSON.stringify(session), 'utf8'));
    expect(line?.measured as number).toBeGreaterThan(max);
    expect(out.status).toBe(403);
    expect(out.body).toMatchObject({ code: 'anon_debate_turns', limit: max });
    expect(out.body).not.toHaveProperty('measured'); // the body is unchanged
  });
  it('total entries: measured = the transcript length', () => {
    const n = ANON_DEBATE_MAX_TOTAL_ENTRIES + 3;
    const session = quick({ transcript: Array.from({ length: n }, () => entry('system', 'system')) });
    runWithUser(ANON as never, () => refuseAnonDebateSave(res().r, session, BUILTIN_AI_CONTEXT));
    expect(refusal()).toMatchObject({ detail: 'total_entries', limit: ANON_DEBATE_MAX_TOTAL_ENTRIES, measured: n });
  });
  it('a shape refusal has no limit and no measured figure (null, not missing)', () => {
    runWithUser(ANON as never, () => refuseAnonDebateSave(res().r, quick({ protocol_id: 'deliberation' }), BUILTIN_AI_CONTEXT));
    expect(refusal()).toMatchObject({ code: 'anon_debate_kind', detail: 'protocol', limit: null, measured: null });
  });
});
