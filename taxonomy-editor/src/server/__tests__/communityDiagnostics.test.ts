// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3052 (D-262: b): publication can't be undone, so these pin what stays private.

import { describe, it, expect } from 'vitest';
import { buildPublishedDiagnostics, scrubString, DIAGNOSTIC_ENTRY_FIELDS, DIAGNOSTIC_OVERVIEW_FIELDS } from '../community/communityDiagnostics.js';

// Built from parts so the repo holds no key-shaped literal.
const a = (n: number) => 'a1B2'.repeat(64).slice(0, n);
const scrubbed = (s: string) => scrubString(s, { redactions: 0 });

const SECRETS: [string, string][] = [
  ['openai', 'sk-' + a(40)],
  ['google', 'AIza' + a(35)],
  ['gemini', 'AQ.' + a(30)],
  ['groq', 'gsk_' + a(40)],
  ['xai', 'xai-' + a(40)],
  ['tavily', 'tvly-' + a(24)],
  ['github', 'ghp_' + a(36)],
  ['github pat', 'github_pat_' + a(40)],
  ['aws', 'AKIA' + 'ABCD2345'.repeat(2)],
  ['jwt', ['eyJ' + a(20), 'eyJ' + a(30), a(40)].join('.')],
  ['bearer', 'Bearer ' + a(32)],
  ['pem', ['-----BEGIN RSA ', 'PRIVATE KEY-----\n', a(60), '\n-----END RSA ', 'PRIVATE KEY-----'].join('')],
];

describe('scrubString (t/3051#8)', () => {
  it.each(SECRETS)('removes a %s key from the middle of a string', (_name, secret) => {
    const out = scrubbed(`before text ${secret} after text`);
    expect(out).not.toContain(secret);
    expect(out).not.toContain(a(16));
    expect(out.startsWith('before text ')).toBe(true);
    expect(out.endsWith(' after text')).toBe(true);
  });

  it.each(SECRETS)('removes a %s key that follows an escaped newline or tab', (_name, secret) => {
    for (const escape of ['\\n', '\\t', '\\r']) expect(scrubbed(`{"k":"line${escape}${secret}"}`)).not.toContain(secret);
  });

  it('redacts a spaced user name that ends the path, and keeps the sentence after it', () => {
    expect(scrubbed('in C:\\Users\\Jane Doe')).toBe('in C:\\Users\\<user>');
    expect(scrubbed('in /home/Jane Van Doe. Next')).toBe('in /home/<user>. Next');
    expect(scrubbed('C:/Users/jane and more')).toBe('C:/Users/<user> and more');
  });

  it('redacts an unterminated private key to the end', () => {
    const out = scrubbed(['x -----BEGIN ', 'PRIVATE KEY-----\n', a(60)].join(''));
    expect(out).toBe('x <redacted-key>');
  });

  it('removes URL credentials and a SAS signature', () => {
    expect(scrubbed(`see https://bob:${a(12)}@host.example/x`)).toBe('see https://<redacted>@host.example/x');
    expect(scrubbed(`https://acc.blob.core.windows.net/c?sv=1&sig=${a(30)}%3D&se=2`)).toBe('https://acc.blob.core.windows.net/c?sv=1&sig=<redacted-key>&se=2');
  });

  it('redacts every email and only the user name of a home path', () => {
    expect(scrubbed('ask jane.doe+x@mail.example.org today')).toBe('ask <email> today');
    expect(scrubbed('at C:\\Users\\Jane Doe\\repos\\x.ts')).toBe('at C:\\Users\\<user>\\repos\\x.ts');
    expect(scrubbed('json "C:\\\\Users\\\\jane\\\\a"')).toBe('json "C:\\\\Users\\\\<user>\\\\a"');
    expect(scrubbed('cd /Users/jane/src && ls /home/jane')).toBe('cd /Users/<user>/src && ls /home/<user>');
    expect(scrubbed('C:/Users/jane and more')).toBe('C:/Users/<user> and more');
  });

  it('leaves ordinary words that resemble a prefix', () => {
    const text = `task-${a(30)} risk-${a(30)} a@b and Bearer of news`;
    expect(scrubbed(text)).toBe(text);
  });

  it('stays linear on hostile input', () => {
    const start = performance.now();
    for (const chunk of ['eyJ-', 'sk-', '-----BEGIN PRIVATE KEY-----', 'a.@', '://', '/home/']) scrubbed(chunk.repeat(20_000));
    expect(performance.now() - start).toBeLessThan(5_000);
  });
});

const session = () => ({
  diagnostics: {
    enabled: true,
    entries: {
      E1: { prompt: `key sk-${a(30)}`, model: 'm-1', a_new_field: 'private', stage_diagnostics: [{ stage: 'brief', work_product: { [`jane@x.example`]: 'ok' } }] },
      GONE: { prompt: 'deleted statement prompt' },
    },
    overview: { total_ai_calls: 2, a_new_total: 9 },
  },
  argument_network: { nodes: [{ id: 'AN-1', text: 'kept claim', source_entry_id: 'E1' }, { id: 'AN-2', text: 'deleted claim', source_entry_id: 'GONE' }] },
  commitments: { prometheus: { asserted: ['kept claim', 'deleted claim', 'untraceable claim'], conceded: ['deleted claim'], challenged: ['kept claim'] } },
  crux_tracker: [
    { id: 'AN-1', description: 'kept claim', attacking_claim_ids: ['AN-1'] },
    { id: 'AN-1', description: 'mixed crux', attacking_claim_ids: ['AN-1', 'AN-2'] },
    { id: 'AN-1', description: 'untraceable crux', attacking_claim_ids: [] },
    { id: 'AN-2', description: 'deleted crux, attacked by a published claim', attacking_claim_ids: ['AN-1'] },
  ],
  extraction_summary: { total_turns: 2, plateau_last_an_id: 'AN-2' },
  convergence_signals: [{ entry_id: 'E1', round: 1 }, { entry_id: 'GONE', round: 1 }],
  turn_validations: { E1: { attempts: [] }, GONE: { attempts: [] } },
  convergence_tracker: { issues: [] },
  stage_models: { brief: 'm-1' },
  config: { rounds: 3, source_content: 'owner only', model_tier: 'x' },
  source_content: 'owner only',
});

describe('buildPublishedDiagnostics (t/3051#11, #12)', () => {
  const built = buildPublishedDiagnostics(session(), new Set(['E1']))!;
  const doc = built.document as Record<string, any>;

  it('pins the approved key lists', () => {
    expect([...DIAGNOSTIC_ENTRY_FIELDS].sort()).toEqual([
      'argument_network_context', 'claim_extraction', 'commitment_context', 'convergence_signals', 'edge_tensions', 'edges_used',
      'entailment_repairs', 'evaluator_warning', 'extracted_claims', 'extraction_coverage', 'extraction_status', 'extraction_trace',
      'input_tokens', 'lookahead', 'model', 'output_tokens', 'overgen', 'prompt', 'quality_gate', 'raw_response', 'response_time_ms',
      'scope_drift_check', 'scope_drift_warnings', 'selection_reasoning', 'stage_diagnostics', 'taxonomy_context', 'topic_alignment',
    ]);
    expect([...DIAGNOSTIC_OVERVIEW_FIELDS].sort()).toEqual([
      'claims_accepted', 'claims_rejected', 'disagreement_type_counts', 'embedding_turn_count', 'move_type_counts', 'situation_citations',
      'total_ai_calls', 'total_elapsed_ms', 'total_input_tokens', 'total_output_tokens', 'total_response_time_ms',
    ]);
  });

  it('publishes only named keys, and config.rounds alone', () => {
    expect(Object.keys(doc).sort()).toEqual(['commitments', 'config', 'convergence_signals', 'crux_tracker', 'diagnostics', 'extraction_summary', 'stage_models', 'turn_validations']);
    expect(Object.keys(doc.diagnostics)).toEqual(['entries', 'overview']);
    expect(Object.keys(doc.diagnostics.entries.E1).sort()).toEqual(['model', 'prompt', 'stage_diagnostics']);
    expect(doc.diagnostics.overview).toEqual({ total_ai_calls: 2 });
    expect(doc.config).toEqual({ rounds: 3 });
    expect(JSON.stringify(doc)).not.toContain('owner only');
  });

  it('drops everything tied to a deleted statement', () => {
    expect(Object.keys(doc.diagnostics.entries)).toEqual(['E1']);
    expect(Object.keys(doc.turn_validations)).toEqual(['E1']);
    expect(doc.convergence_signals).toEqual([{ entry_id: 'E1', round: 1 }]);
    expect(doc.commitments.prometheus).toEqual({ asserted: ['kept claim'], conceded: [], challenged: ['kept claim'] });
    expect(doc.crux_tracker.map((c: { description: string }) => c.description)).toEqual(['kept claim']);
    expect(doc.extraction_summary).toEqual({ total_turns: 2 });
    expect(JSON.stringify(doc)).not.toMatch(/deleted|AN-2|GONE|untraceable/);
  });

  it('scrubs values and object keys, and counts without keeping the value', () => {
    expect(doc.diagnostics.entries.E1.prompt).toBe('key <redacted-key>');
    expect(Object.keys(doc.diagnostics.entries.E1.stage_diagnostics[0].work_product)).toEqual(['<email>']);
    expect(built.redactions).toBe(2);
  });

  it('bounds depth instead of overflowing', () => {
    let deep: unknown = 'bottom';
    for (let i = 0; i < 50_000; i++) deep = [deep];
    const s = { diagnostics: { entries: { E1: { overgen: deep } } } };
    expect(() => JSON.stringify(buildPublishedDiagnostics(s, new Set(['E1'])))).not.toThrow();
  });

  it('is null when no published statement has diagnostics', () => {
    expect(buildPublishedDiagnostics({}, new Set(['E1']))).toBeNull();
    expect(buildPublishedDiagnostics(null, new Set(['E1']))).toBeNull();
    expect(buildPublishedDiagnostics(session(), new Set(['E9']))).toBeNull();
  });
});
