// t/2855 (PA t/2855#7): the harvest on save and the resume check the saved debate's own topic.
import { describe, it, expect } from 'vitest';
import { harvestDebateTestedForSession } from './harvestOnSave.js';
import { assertExportTopic } from './sessionTopic.js';
import { BUILTIN_AI_CONTEXT } from '../topic/browser.js';

describe('harvestDebateTestedForSession and a debate of another topic', () => {
  it('skips a debate saved under another topic before reading any taxonomy file, even with AI-looking ids', () => {
    const session = { id: 's1', topic_id: 'tidal-power', transcript: [{ taxonomy_refs: ['acc-beliefs-001'] }] } as never;
    const r = harvestDebateTestedForSession(session, '/no/such/repo', BUILTIN_AI_CONTEXT);
    expect(r).toEqual({ entriesCreated: 0, nodesUpdated: [], skipped: 'session-topic-mismatch' });
  });
});

describe('resume check', () => {
  const checkpoint = { id: 'c1', topic_id: 'tidal-power' };
  it('refuses a checkpoint of another topic, naming both ids, with the resume goal', () => {
    try { assertExportTopic(checkpoint, 'ai-policy', 'cli --resume', 'Resume debate from checkpoint'); throw new Error('no throw'); } catch (e) {
      const err = e as { code?: string; message: string };
      expect(err.code).toBe('session_topic_mismatch');
      expect(err.message).toContain('tidal-power');
      expect(err.message).toContain('ai-policy');
      expect(err.message).toContain('Resume debate from checkpoint');
    }
  });
  it('accepts the same topic and a checkpoint with no topic_id', () => {
    expect(() => assertExportTopic(checkpoint, 'tidal-power', 'cli --resume', 'Resume debate from checkpoint')).not.toThrow();
    expect(() => assertExportTopic({ id: 'old' }, 'ai-policy', 'cli --resume', 'Resume debate from checkpoint')).not.toThrow();
  });
});
