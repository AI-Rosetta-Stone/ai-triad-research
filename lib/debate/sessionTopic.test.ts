import { describe, it, expect } from 'vitest';
import { checkSessionTopic, assertExportTopic } from './sessionTopic.js';
import { debateToMarkdown, type ExportableDebateSession } from './debateExport.js';
import { formatDebateMarkdown } from './formatters.js';

import { BUILTIN_AI_CONTEXT } from '../topic/browser.js';   // t/2778: the export takes the topic's camps (condition 1)
describe('checkSessionTopic (t/2855)', () => {
  it('equal ids: ok', () => expect(checkSessionTopic({ id: 's', topic_id: 'ai' }, 'ai', 'r')).toEqual({ ok: true }));
  it('no id on the session: ok and silent', () => {
    expect(checkSessionTopic({ id: 's' }, 'ai', 'r')).toEqual({ ok: true });
    expect(checkSessionTopic({ id: 's', topic_id: '' }, 'ai', 'r')).toEqual({ ok: true });
  });
  it('another id: not ok, naming both', () => {
    expect(checkSessionTopic({ id: 's', topic_id: 'tidal-power' }, 'ai', 'r')).toEqual({ ok: false, sessionTopicId: 'tidal-power', readerTopicId: 'ai' });
  });
});

const camps = (id: string) => ({ id, camps: [], campKeys: [] }) as never;

describe('export refusal', () => {
  const session = { id: 's1', title: 'T', created_at: '', updated_at: '', topic_id: 'tidal-power', phase: 'done', topic: { original: 'q' }, active_povers: [], user_is_pover: false, transcript: [] } as unknown as ExportableDebateSession;
  it('assertExportTopic refuses another topic with both ids and a code', () => {
    expect(() => assertExportTopic(session, 'ai', 'x')).toThrow(/tidal-power.*"ai"/);
    try { assertExportTopic(session, 'ai', 'x'); } catch (e) { expect((e as { code?: string }).code).toBe('session_topic_mismatch'); }
  });
  it('no reader topic given: the reader is the built-in AI topic, so another topic debates are refused', () => {
    expect(() => assertExportTopic(session, undefined, 'x')).toThrow(/tidal-power.*"ai-policy"/);
    expect(() => assertExportTopic({ ...session, topic_id: undefined } as never, undefined, 'x')).not.toThrow();
    expect(() => assertExportTopic({ ...session, topic_id: 'ai-policy' } as never, undefined, 'x')).not.toThrow();
  });
  it('debateToMarkdown refuses before building, and exports when the topic matches', () => {
    expect(() => debateToMarkdown(session, { camps: camps('ai') })).toThrow(/session_topic_mismatch|tidal-power/);
    expect(debateToMarkdown(session, { camps: camps('tidal-power') })).toContain('# T');
  });
  it('no camps passed (the built-in AI topic): a pack-a debate is refused through formatDebateMarkdown and debateToMarkdown, and a debate with no topic_id still exports', () => {
    const packA = { ...session, topic_id: 'pack-a' } as ExportableDebateSession;
    expect(() => formatDebateMarkdown(packA as never, BUILTIN_AI_CONTEXT)).toThrow(/session_topic_mismatch|pack-a/);
    expect(() => debateToMarkdown(packA, { camps: BUILTIN_AI_CONTEXT,})).toThrow(/session_topic_mismatch|pack-a/);
    try { debateToMarkdown(packA, { camps: BUILTIN_AI_CONTEXT,}); } catch (e) { expect((e as { code?: string }).code).toBe('session_topic_mismatch'); }
    const old = { ...session, topic_id: undefined } as ExportableDebateSession;
    expect(debateToMarkdown(old, { camps: BUILTIN_AI_CONTEXT,})).toContain('# T');
    expect(formatDebateMarkdown(old as never, BUILTIN_AI_CONTEXT)).toContain('T');
  });
  it('formatDebateMarkdown refuses another topic', () => {
    expect(() => formatDebateMarkdown(session as never, camps('ai'))).toThrow(/tidal-power/);
  });
  it('an older session without topic_id exports under any topic', () => {
    const old = { ...session, topic_id: undefined } as ExportableDebateSession;
    expect(debateToMarkdown(old, { camps: camps('ai') })).toContain('# T');
  });
});
