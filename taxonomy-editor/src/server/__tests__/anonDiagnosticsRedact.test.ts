// @vitest-environment node
// t/1331 (D-26), TL p/16#781: provider-key patterns in the kept diagnostics are redacted server-side before the write.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { warnMock } = vi.hoisted(() => ({ warnMock: vi.fn() }));
vi.mock('../logger.js', () => ({ log: { api: { warn: warnMock, info: vi.fn(), error: vi.fn(), debug: vi.fn() }, server: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } } }));
const hosted = vi.hoisted(() => ({ anon: true }));
vi.mock('../security/userContext.js', () => ({ isHostedAnonymousRequest: () => hosted.anon }));

import { redactAnonDiagnosticKeys } from '../routes/anonDiagnosticsRedact.js';

const KEYS: Record<string, string> = {
  google: 'AIza' + 'B'.repeat(35),
  anthropic: 'sk-ant-api03-' + 'c'.repeat(40),
  openai: 'sk-' + 'd'.repeat(48),
  openaiProject: 'sk-proj-' + 'e'.repeat(40),
  xai: 'xai-' + 'f'.repeat(40),
  groq: 'gsk_' + 'g'.repeat(40),
};

beforeEach(() => { warnMock.mockClear(); hosted.anon = true; });

describe('redactAnonDiagnosticKeys', () => {
  it.each(Object.entries(KEYS))('redacts a %s key in raw_prompt and keeps the surrounding text', (_n, key) => {
    const put = { id: 'd', diagnostics: { entries: { e1: { raw_prompt: `use ${key} now` } } } };
    expect(redactAnonDiagnosticKeys(put, 'PUT /api/debates')).toBe(1);
    expect(put.diagnostics.entries.e1.raw_prompt).toBe('use [redacted] now');
  });
  it('redacts a Bearer token and keeps the word Bearer', () => {
    const put = { diagnostics: { raw: 'Authorization: Bearer abcdef0123456789ABCDEF.tok-en' } };
    expect(redactAnonDiagnosticKeys(put, 'PUT /api/debates')).toBe(1);
    expect(put.diagnostics.raw).toBe('Authorization: Bearer [redacted]');
  });
  it('covers all three subtrees in a PUT and in a PATCH meta and changedFields', () => {
    const k = KEYS.google;
    const trails = () => ({ e1: { attempts: [{ stage_diagnostics: { prompt: k } }] } });
    const put = { diagnostics: { a: [k, { b: k }] }, dialectical_diagnostics: [{ r: k }], turn_validations: trails() };
    expect(redactAnonDiagnosticKeys(put, 'PUT /api/debates')).toBe(4);
    expect(JSON.stringify(put)).not.toContain(k);
    const d = { meta: { diagnostics: { a: k }, turn_validations: trails() }, changedFields: { dialectical_diagnostics: [k] } };
    expect(redactAnonDiagnosticKeys(d, 'PATCH /api/debates/:id')).toBe(3);
    expect(JSON.stringify(d)).not.toContain(k);
  });
  it('logs a WARN with the count only, never the key', () => {
    redactAnonDiagnosticKeys({ diagnostics: { a: KEYS.openai, b: KEYS.xai } }, 'PUT /api/debates');
    expect(warnMock).toHaveBeenCalledTimes(1);
    expect(warnMock.mock.calls[0][0]).toMatchObject({ redacted: 2 });
    expect(JSON.stringify(warnMock.mock.calls)).not.toContain('ddddd');
    expect(JSON.stringify(warnMock.mock.calls)).not.toContain('AIza');
  });
  it('leaves clean diagnostics, ordinary words that start like a key, and text outside the diagnostics subtrees alone', () => {
    const put = { transcript: [{ text: KEYS.google }], diagnostics: { a: 'the skeleton and sk-short and a task-force', b: 'Bearer of bad news' } };
    const before = JSON.stringify(put);
    expect(redactAnonDiagnosticKeys(put, 'PUT /api/debates')).toBe(0);
    expect(JSON.stringify(put)).toBe(before);
    expect(warnMock).not.toHaveBeenCalled();
  });
  it('does nothing for a signed-in save', () => {
    hosted.anon = false;
    const put = { diagnostics: { a: KEYS.google } };
    expect(redactAnonDiagnosticKeys(put, 'PUT /api/debates')).toBe(0);
    expect(put.diagnostics.a).toBe(KEYS.google);
  });
  it('survives non-objects and a very deep payload without throwing', () => {
    expect(redactAnonDiagnosticKeys(null, 'x')).toBe(0);
    expect(redactAnonDiagnosticKeys('s', 'x')).toBe(0);
    let deep: Record<string, unknown> = { k: KEYS.google };
    for (let i = 0; i < 500; i++) deep = { n: deep };
    expect(() => redactAnonDiagnosticKeys({ diagnostics: deep }, 'x')).not.toThrow();
  });
});
