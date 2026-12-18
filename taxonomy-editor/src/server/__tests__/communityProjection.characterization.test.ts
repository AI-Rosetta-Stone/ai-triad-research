// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2560 (t/2446 follow-up, TL ruling (c) p/374#287): characterization pins for the community read projection
// (projectStoredForRead and the allowlist projectors in community.ts) as they are on main, tests only: what each type keeps and
// drops, the chat and debate transcript-entry projections, neutral evaluations and their cruxes, adaptive staging, the
// dropped-field logs (test and production wording) and the extra-keys info log, and inquiries served as stored.

import { describe, it, expect, afterEach, vi } from 'vitest';
import { projectStoredForRead } from '../community/community.js';
import { log } from '../logger.js';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

const META = { submitted_by_display: 'Ada', original_id: 'x' };

describe('projectStoredForRead: chats (t/2560 pins)', () => {
  it('keeps the chat allowlist, drops everything else, and serves the stored community_metadata', () => {
    const stored = {
      id: 'c1', title: 'T', created_at: 'a', updated_at: 'b', mode: 'explore', pover: 'safetyist', chat_model: 'm1',
      temperature: 0.3, pov_tag: 'p', tag_mode: 'auto', transcript: [], community_metadata: META,
      source_content: 'SECRET', config: { k: 1 }, diagnostics: {},
    };
    const out = projectStoredForRead('chats', stored);
    expect(out).toEqual({
      id: 'c1', title: 'T', created_at: 'a', updated_at: 'b', mode: 'explore', pover: 'safetyist', chat_model: 'm1',
      temperature: 0.3, pov_tag: 'p', tag_mode: 'auto', transcript: [], community_metadata: META,
    });
  });

  it('projects each transcript entry: non-objects dropped, optional fields only when present, raw fields kept', () => {
    const full = {
      id: 'e1', timestamp: 't', speaker: 'user', content: 'hi', taxonomy_refs: ['r'], policy_refs: ['p'], metadata: { m: 1 },
      url_context_metadata: { u: 1 }, raw_prompt: 'RP', raw_response: 'RR', model: 'secret-model', extra: 'x',
    };
    const bare = { id: 'e2', timestamp: 't2', speaker: 'ai', content: 'yo', taxonomy_refs: [] };
    const out = projectStoredForRead('chats', { id: 'c2', transcript: [full, null, 'str', 5, bare] });
    expect(out.transcript).toEqual([
      { id: 'e1', timestamp: 't', speaker: 'user', content: 'hi', taxonomy_refs: ['r'], policy_refs: ['p'], metadata: { m: 1 }, url_context_metadata: { u: 1 }, raw_prompt: 'RP', raw_response: 'RR' },
      { id: 'e2', timestamp: 't2', speaker: 'ai', content: 'yo', taxonomy_refs: [] },
    ]);
    expect(Object.keys((out.transcript as Array<Record<string, unknown>>)[1])).toEqual(['id', 'timestamp', 'speaker', 'content', 'taxonomy_refs']);
  });

  it('a transcript that is not an array is dropped', () => {
    expect(projectStoredForRead('chats', { id: 'c3', transcript: 'nope' })).not.toHaveProperty('transcript');
  });
});

describe('projectStoredForRead: debates (t/2560 pins)', () => {
  it('projects transcript entries to the community fields, dropping model ids and owner-only fields', () => {
    const entry = {
      id: 'd-e1', timestamp: 't', type: 'statement', speaker: 'skeptic', content: 'c', taxonomy_refs: ['n'], policy_refs: ['pol'],
      summaries: { s: 1 }, display_tier: 2, caveats: ['cv'], status: 'ok', errorMessage: 'em',
      model: 'm', provider_model: 'pm', intervention_metadata: {}, degraded: true, addressing: 'a', raw_prompt: 'x',
    };
    const out = projectStoredForRead('debates', { id: 'd1', transcript: [entry, null, { id: 'd-e2', content: 'only' }] });
    const t = out.transcript as Array<Record<string, unknown>>;
    expect(t).toHaveLength(2);
    expect(t[0]).toEqual({
      id: 'd-e1', timestamp: 't', type: 'statement', speaker: 'skeptic', content: 'c', taxonomy_refs: ['n'], policy_refs: ['pol'],
      summaries: { s: 1 }, display_tier: 2, caveats: ['cv'], status: 'ok', errorMessage: 'em',
    });
    expect(Object.keys(t[1])).toEqual(['id', 'timestamp', 'type', 'speaker', 'content', 'taxonomy_refs']);
  });

  it('keeps context_summaries, phase, audience and active_povers; drops owner-only keys', () => {
    const out = projectStoredForRead('debates', {
      id: 'd2', phase: 'closed', audience: 'policymakers', active_povers: ['skeptic'], context_summaries: [{ up_to_entry_id: 'e3', summary: 'so far' }],
      source_content: 'SECRET', source_ref: 'r', prompt_config: {}, debate_model: 'm', speaker_models: {}, stages: [], origin: 'gui',
    });
    expect(out).toMatchObject({ id: 'd2', phase: 'closed', audience: 'policymakers', active_povers: ['skeptic'], context_summaries: [{ up_to_entry_id: 'e3', summary: 'so far' }] });
    for (const k of ['source_content', 'source_ref', 'prompt_config', 'debate_model', 'speaker_models', 'stages', 'origin']) expect(out).not.toHaveProperty(k);
  });

  it('neutral evaluations keep their community keys, and cruxes keep theirs (status included, embedding dropped)', () => {
    const ev = {
      checkpoint: 'c', timestamp: 't', overall_assessment: 'o', claims: [],
      diagnostics_prompt: 'p', diagnostics_raw: 'r', evaluation_invalid: false,
      cruxes: [
        { id: 'x1', description: 'd', disagreement_type: 'empirical', speakers_involved: ['a'], status: 'open', confidence: 0.5, embedding: [0.1] },
        null, 'str',
      ],
    };
    const out = projectStoredForRead('debates', { id: 'd3', neutral_evaluations: [ev, null] });
    expect(out.neutral_evaluations).toEqual([{
      checkpoint: 'c', timestamp: 't', overall_assessment: 'o', claims: [],
      cruxes: [{ id: 'x1', description: 'd', disagreement_type: 'empirical', speakers_involved: ['a'], status: 'open', confidence: 0.5 }],
    }]);
  });

  it('adaptive staging keeps enabled, step_mode and the current phase only', () => {
    const out = projectStoredForRead('debates', { id: 'd4', adaptive_staging: { enabled: true, step_mode: 'auto', phase_state: { current_phase: 'p2', secret: 1 }, other: 2 } });
    expect(out.adaptive_staging).toEqual({ enabled: true, step_mode: 'auto', phase_state: { current_phase: 'p2' } });
    const bare = projectStoredForRead('debates', { id: 'd5', adaptive_staging: { enabled: false } });
    expect(bare.adaptive_staging).toEqual({ enabled: false });
    expect(projectStoredForRead('debates', { id: 'd6', adaptive_staging: 'x' })).not.toHaveProperty('adaptive_staging');
  });
});

describe('projectStoredForRead: op-eds and inquiries (t/2560 pins)', () => {
  it('an op-ed keeps its allowlist and drops a transcript', () => {
    const out = projectStoredForRead('opeds', { id: 'o1', params: { p: 1 }, voice_count: 3, outlet: 'X', tag: 't', set_id: 's', schema_version: 2, transcript: [{ id: 'e' }], secret: 1 });
    expect(out).toMatchObject({ id: 'o1', params: { p: 1 }, voice_count: 3, outlet: 'X', tag: 't', set_id: 's', schema_version: 2 });
    expect(out).not.toHaveProperty('transcript');
    expect(out).not.toHaveProperty('secret');
  });

  it('an inquiry is served exactly as stored', () => {
    const stored = { id: 'q1', anything: { deep: true }, secret: 'kept' };
    expect(projectStoredForRead('inquiries', stored)).toBe(stored);
  });
});

describe('projectStoredForRead: logs (t/2560 pins)', () => {
  it('extra stored keys: one info log with the type, id and count (community_metadata does not count)', () => {
    const info = vi.spyOn(log.server, 'info');
    projectStoredForRead('chats', { id: 'c9', title: 'T', community_metadata: META, junk1: 1, junk2: 2 });
    expect(info).toHaveBeenCalledWith({ type: 'chats', id: 'c9', extraKeys: 2 }, 'Community read: stored item held non-allowlisted keys; served projected (t/940)');
  });

  it('no extra keys: no info log', () => {
    const info = vi.spyOn(log.server, 'info');
    projectStoredForRead('chats', { id: 'c10', title: 'T', community_metadata: META });
    expect(info).not.toHaveBeenCalled();
  });

  it('under test or development, dropped fields WARN with the first 20 names', () => {
    const warn = vi.spyOn(log.server, 'warn');
    vi.stubEnv('NODE_ENV', 'development');
    const junk = Object.fromEntries(Array.from({ length: 22 }, (_, i) => [`k${i}`, i]));
    projectStoredForRead('chats', { id: 'c11', ...junk });
    expect(warn).toHaveBeenCalledWith(
      { type: 'chat', droppedFields: Array.from({ length: 20 }, (_, i) => `k${i}`) },
      'sanitizeForCommunity: dropped 22 unknown field(s) from chat submission (t/196 — check if these should be allowlisted)',
    );
  });

  it('in production, dropped fields log at debug with the count only', () => {
    const warn = vi.spyOn(log.server, 'warn');
    const debug = vi.spyOn(log.server, 'debug');
    vi.stubEnv('NODE_ENV', 'production');
    projectStoredForRead('opeds', { id: 'o9', a: 1, b: 2, c: 3 });
    expect(warn).not.toHaveBeenCalled();
    expect(debug).toHaveBeenCalledWith({ type: 'oped', fieldCount: 3 }, 'sanitizeForCommunity: dropped 3 field(s) from oped (prod — debug only)');
  });

  it('nothing dropped: neither log', () => {
    const warn = vi.spyOn(log.server, 'warn');
    const debug = vi.spyOn(log.server, 'debug');
    projectStoredForRead('chats', { id: 'c12', title: 'T' });
    expect(warn).not.toHaveBeenCalled();
    expect(debug).not.toHaveBeenCalled();
  });
});
