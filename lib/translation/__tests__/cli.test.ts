// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { handleLine } from '../../claims/jsonLinesBridge.js';
import { createLoader } from '../../dictionary/loader.js';
import { createTranslationBridge, dictionaryConfigHash, runCli } from '../cli.js';
import { buildFallbackPrompt, fallbackPromptSha256, fallbackPromptTemplate, FALLBACK_PROMPT_PATH, renderFallbackPrompt } from '../llmFallback.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const write = (p: string, v: unknown): void => {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(v));
};
const sense = (name: string, phrases: string[]) => ({ $schema_version: '1.0.0', canonical_form: name, display_form: name, definition: `${name} definition`, primary_camp_origin: 'safetyist', characteristic_phrases: phrases });

function fixtureDictionary(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'translation-cli-'));
  dirs.push(dir);
  write(path.join(dir, 'schema', 'version.json'), { schema_version: '1.0.0', created_at: 'x', updated_at: '2026-01-01' });
  write(path.join(dir, 'standardized', 'risk_existential.json'), sense('risk_existential', ['extinction risk catastrophic', 'existential catastrophe']));
  write(path.join(dir, 'standardized', 'risk_empirical.json'), sense('risk_empirical', ['measured failure rate', 'benchmark results']));
  write(path.join(dir, 'colloquial', 'risk.json'), {
    $schema_version: '1.0.0', colloquial_term: 'risk', status: 'do_not_use_bare', translation_required: true,
    resolves_to: [{ standardized_term: 'risk_existential', when: 'x', default_for_camp: 'safetyist' }, { standardized_term: 'risk_empirical', when: 'y', default_for_camp: 'accelerationist' }],
    entries: {},
  });
  write(path.join(dir, 'sense_embeddings.json'), { $schema_version: '1.0.0', model: 'fixture-model', dimensions: 2, entries: { risk_existential: { hash: 'a', embedding: [1, 0] }, risk_empirical: { hash: 'b', embedding: [0, 1] } } });
  return dir;
}

const bridgeOver = (dir: string, embed: ((t: string) => Promise<number[]>) | null) =>
  createTranslationBridge({
    loader: createLoader(dir),
    senseEmbeddings: new Map([['risk_existential', { hash: 'a', embedding: [1, 0] }], ['risk_empirical', { hash: 'b', embedding: [0, 1] }]]),
    embedContext: embed,
    embeddingModelId: 'fixture-model',
    onnxId: 'abc123def456',
    configHash: 'dict:test',
    warn: vi.fn(),
  });
const ask = async (b: ReturnType<typeof bridgeOver>, req: unknown) => JSON.parse(await handleLine(JSON.stringify(req), b.handler));

describe('translation bridge', () => {
  it('settles by phrase with no embedding call, echoing the id and carrying both versions', async () => {
    const embed = vi.fn(async () => [0, 1]);
    const b = bridgeOver(fixtureDictionary(), embed);
    const r = await ask(b, { id: 'o1', term: 'risk', context_before: 'extinction', context_after: 'catastrophic' });
    expect(r).toMatchObject({ id: 'o1', stage: 'phrase', sense_id: 'risk_existential', config_hash: 'dict:test' });
    expect(r.resolver_version).toMatch(/^code:[0-9a-f]{12}\|embed:fixture-model\|onnx:abc123def456$/);
    expect(embed).not.toHaveBeenCalled();
  });

  it('settles by the embedding ensemble when no phrase matches, and reports a leftover with a null sense when it cannot', async () => {
    const dir = fixtureDictionary();
    expect(await ask(bridgeOver(dir, async () => [0, 1]), { id: 'o2', term: 'risk', context: 'plain words here nothing else' })).toMatchObject({ stage: 'ensemble', sense_id: 'risk_empirical' });
    const left = await ask(bridgeOver(dir, null), { id: 'o3', term: 'risk', context_before: 'plain', context_after: 'words' });
    expect(left).toMatchObject({ id: 'o3', stage: 'leftover', sense_id: null });
  });

  it('passes an emoji in the context through unchanged and still echoes the id', async () => {
    const r = await ask(bridgeOver(fixtureDictionary(), null), { id: '🚀-1', term: 'risk', context_before: 'launch 🚀 extinction', context_after: 'catastrophic 🚀' });
    expect(r).toMatchObject({ id: '🚀-1', stage: 'phrase', sense_id: 'risk_existential' });
  });

  it('refuses a bad request on that line only', async () => {
    const b = bridgeOver(fixtureDictionary(), null);
    expect(await ask(b, { id: 'a' })).toMatchObject({ id: 'a', error: { code: 'invalid_request' } });
    expect(await ask(b, { id: 'b', term: 'risk' })).toMatchObject({ id: 'b', error: { code: 'invalid_request' } });
    expect(await ask(b, { id: 'c', op: 'nope' })).toMatchObject({ id: 'c', error: { code: 'unknown_op' } });
    expect(await ask(b, { id: 'd', term: 'nosuchterm', context: 'x' })).toMatchObject({ id: 'd', stage: 'leftover', sense_id: null });
    expect(await ask(b, { id: 'e', op: 'prompt', term: 'nosuchterm', context: 'x' })).toMatchObject({ id: 'e', error: { code: 'unknown_term' } });
  });

  it('op info and op prompt serve the one prompt template file, with its sha', async () => {
    const b = bridgeOver(fixtureDictionary(), async () => [1, 0]);
    const info = await ask(b, { id: 'i', op: 'info' });
    expect(info.prompt_path).toBe(FALLBACK_PROMPT_PATH);
    expect(info.prompt_sha256).toBe(createHash('sha256').update(fs.readFileSync(FALLBACK_PROMPT_PATH, 'utf8').replace(/\r\n/g, '\n').replace(/\n$/, ''), 'utf8').digest('hex'));
    const p = await ask(b, { id: 'p', op: 'prompt', term: 'risk', context_before: 'the', context_after: 'of it' });
    expect(p.prompt_sha256).toBe(info.prompt_sha256);
    expect(p.prompt).toContain('"risk"');
    expect(p.prompt).toContain('risk_existential');
    expect(p.prompt).not.toContain('{{');
  });
});

describe('the model-stage prompt template', () => {
  it('has exactly the three placeholders, and rendering substitutes each once without re-expanding values', () => {
    const tpl = fallbackPromptTemplate();
    expect([...tpl.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]).sort()).toEqual(['context', 'senses', 'term']);
    const out = renderFallbackPrompt({ term: 'T', context: 'has {{senses}} inside', senses: 'S' });
    expect(out).toContain('has {{senses}} inside');
    expect(out).toContain('"T"');
  });

  it('buildFallbackPrompt renders through the file (the single source)', () => {
    const prompt = buildFallbackPrompt({
      occurrence: { colloquial_term: 'risk', offset: 0, length: 4, context_before: '', context_after: '' },
      signals: { risk_existential: { embedding_similarity: 0.5, phrase_signal: 0.3, phrase_matches: [], combined_score: 0.47 } },
      candidateSenses: [{ canonical_form: 'risk_existential', display_form: 'Risk', definition: 'd', primary_camp_origin: 'safetyist', characteristic_phrases: ['a'] }] as never,
      config: { max_candidate_senses: 3 } as never,
      largerContext: 'CTX',
    });
    expect(prompt.startsWith(fallbackPromptTemplate().split('{{')[0])).toBe(true);
    expect(prompt).toContain('CTX');
    expect(fallbackPromptSha256()).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('translation cli process loop', () => {
  it('serves lines in order with an injected embedder, then exits 0; refuses a missing dictionary with 2', async () => {
    const dir = fixtureDictionary();
    const out: string[] = [];
    const input = Readable.from([`${JSON.stringify({ id: 'a', term: 'risk', context: 'extinction risk catastrophic' })}\n${JSON.stringify({ id: 'b', op: 'info' })}\n`]);
    expect(await runCli(['--dictionary', dir], { input, write: (l) => out.push(l), embedContext: async () => [1, 0] })).toBe(0);
    expect(out.map((l) => JSON.parse(l).id)).toEqual(['a', 'b']);
    expect(JSON.parse(out[0]).config_hash).toBe(dictionaryConfigHash(dir, fs.readFileSync(path.join(dir, 'sense_embeddings.json'), 'utf8')));
    expect(await runCli(['--dictionary', path.join(dir, 'nope')], { input: Readable.from([]), write: () => {}, embedContext: null })).toBe(2);
  });
});
