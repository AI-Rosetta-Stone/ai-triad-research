// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { handleLine } from './jsonLinesBridge.js';
import { createLoader } from '../dictionary/loader.js';
import { containsPhrase, stem } from '../translation/containment.js';
import { applyExecutionProvider, createTranslationBridge, onnxIdentity, dictionaryConfigHash, runCli } from '../translation/cli.js';
import { translateDocument } from '../translation/pipeline.js';
import { DEFAULT_ENSEMBLE, DEFAULT_ROUTING } from '../translation/validationScore.js';
import { buildFallbackPrompt, fallbackTaxonomyClause, fallbackPromptSha256, fallbackPromptTemplate, FALLBACK_PROMPT_PATH, renderFallbackPrompt } from '../translation/llmFallback.js';
import { BUILTIN_AI_CONTEXT } from '../topic/builtinContext.js';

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
    topic: BUILTIN_AI_CONTEXT,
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
    expect(info.prompt_sha256).toBe(createHash('sha256').update(fs.readFileSync(FALLBACK_PROMPT_PATH, 'utf8').replace(/\r\n/g, '\n').replace(/\n$/, '').replace('{{taxonomy_clause}}', 'an AI policy research taxonomy'), 'utf8').digest('hex'));
    const p = await ask(b, { id: 'p', op: 'prompt', term: 'risk', context_before: 'the', context_after: 'of it' });
    expect(p.prompt_sha256).toBe(info.prompt_sha256);
    expect(p.prompt).toContain('"risk"');
    expect(p.prompt).toContain('risk_existential');
    expect(p.prompt).not.toContain('{{');
  });
});

describe('translation bridge: pinned details (Quality p/40#108)', () => {
  it("maps the local stages' 'unresolved' to stage 'leftover', and keeps phrase and ensemble as named", async () => {
    const dir = fixtureDictionary();
    expect((await ask(bridgeOver(dir, null), { id: 'u', term: 'risk', context: 'plain words' })).stage).toBe('leftover');
    expect((await ask(bridgeOver(dir, async () => [1, 0]), { id: 'e', term: 'risk', context: 'plain words' })).stage).toBe('ensemble');
    expect((await ask(bridgeOver(dir, null), { id: 'p', term: 'risk', context: 'existential catastrophe' })).stage).toBe('phrase');
  });

  it("a request with 'context' alone puts all of it BEFORE the term; 'context_after' alone goes after", async () => {
    const dir = fixtureDictionary();
    const before = await ask(bridgeOver(dir, async () => [1, 0]), { id: 'b', op: 'prompt', term: 'risk', context: 'BEFOREWORD' });
    expect(before.prompt).toContain('BEFOREWORD risk');
    expect(before.prompt).not.toContain('risk BEFOREWORD');
    const after = await ask(bridgeOver(dir, async () => [1, 0]), { id: 'a', op: 'prompt', term: 'risk', context_after: 'AFTERWORD' });
    expect(after.prompt).toContain('risk AFTERWORD');
  });

  it('the prompt reply carries prompt_sha256 and prompt_path, and an unknown term is refused as unknown_term', async () => {
    const b = bridgeOver(fixtureDictionary(), async () => [1, 0]);
    const ok = await ask(b, { id: 'p', op: 'prompt', term: 'risk', context: 'x' });
    expect(ok.prompt_sha256).toBe(fallbackPromptSha256(BUILTIN_AI_CONTEXT));
    expect(ok.prompt_path).toBe(FALLBACK_PROMPT_PATH);
    expect(await ask(b, { id: 'q', op: 'prompt', term: 'zzz', context: 'x' })).toMatchObject({ error: { code: 'unknown_term' } });
    expect(await ask(b, { id: 'r', op: 'frobnicate' })).toMatchObject({ error: { code: 'unknown_op' } });
  });

  it('reads the prompt template with CRLF line endings and a trailing newline as the same text', () => {
    const lf = fs.readFileSync(FALLBACK_PROMPT_PATH, 'utf8').replace(/\r\n/g, '\n');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prompt-crlf-'));
    dirs.push(dir);
    const f = path.join(dir, 'p.md');
    fs.writeFileSync(f, lf.replace(/\n/g, '\r\n'));
    expect(fallbackPromptTemplate(f)).toBe(fallbackPromptTemplate());
    expect(fallbackPromptTemplate(f)).not.toContain('\r');
    expect(fallbackPromptTemplate(f).endsWith('\n')).toBe(false);
  });
});

describe('containment pins (Quality p/40#103)', () => {
  it("the 'ies' rule folds 'cries' and 'policies' but leaves 4-letter words to the plain-s rule", () => {
    expect(stem('policies')).toBe('policy');
    expect(stem('cries')).toBe('cry');
    expect(stem('ties')).toBe('tie');
    expect(stem('dies')).toBe('die');
  });

  it('normalises to NFC before splitting words: a decomposed accent matches the composed phrase', () => {
    expect(containsPhrase('café culture', 'the cafe\u0301 culture')).toBe(true);
  });

  it('uses the Unicode word class, so a non-ASCII phrase matches whole words only', () => {
    expect(containsPhrase('Zürich model', 'the zürich model')).toBe(true);
    expect(containsPhrase('rich model', 'the zürich model')).toBe(false);
    expect(containsPhrase('日本 モデル', '日本 モデル です')).toBe(true);
  });
});

describe('translation bridge: op locate (t/1468, PowerShell p/95#61)', () => {
  const fixtureWithStatus = () => {
    const dir = fixtureDictionary();
    // the fixture's 'risk' term has status do_not_use_bare
    return dir;
  };

  it('finds the term with UTF-16 offsets that round-trip through substring, even after an emoji, and echoes the id', async () => {
    const text = 'Launch 🚀🚀 and the risk of it, plus Risk again.';
    const r = await ask(bridgeOver(fixtureWithStatus(), null), { id: 'loc-1', op: 'locate', text, context_chars: 5 });
    expect(r).toMatchObject({ id: 'loc-1', lowercase_length_changed: false });
    expect(r.occurrences).toHaveLength(2);
    for (const o of r.occurrences) {
      expect(text.substring(o.start, o.end)).toBe(o.quote);
      expect(o.term).toBe('risk');
      expect(o.context_before.length).toBeLessThanOrEqual(5);
    }
    expect(r.occurrences.map((o: { quote: string }) => o.quote)).toEqual(['risk', 'Risk']);
    expect(r.occurrences[0].start).toBe(text.indexOf('risk'));
    expect(r.occurrences[0].start).toBe([...text.slice(0, text.indexOf('risk'))].length + 2); // two emoji: +2 UTF-16 units
  });

  it('an occurrence as returned by locate can be passed straight to resolve', async () => {
    const b = bridgeOver(fixtureWithStatus(), null);
    const text = 'the extinction risk catastrophic outcome';
    const [occ] = (await ask(b, { id: 'l', op: 'locate', text })).occurrences;
    const res = await ask(b, { id: 'r', ...occ });
    expect(res).toMatchObject({ id: 'r', stage: 'phrase', sense_id: 'risk_existential' });
  });

  it('skips a term that is a substring of a longer word, a quoted span and a code span; empty text finds nothing', async () => {
    const b = bridgeOver(fixtureWithStatus(), null);
    expect((await ask(b, { id: 'a', op: 'locate', text: 'brisk walk, riskless, risky' })).occurrences).toEqual([]);
    expect((await ask(b, { id: 'b', op: 'locate', text: 'He said <q canonical-bypass>the risk is high</q> there.' })).occurrences).toEqual([]);
    expect((await ask(b, { id: 'c', op: 'locate', text: 'use `risk` here' })).occurrences).toEqual([]);
    expect((await ask(b, { id: 'd', op: 'locate', text: '' })).occurrences).toEqual([]);
  });

  it("a text with U+0130 ('İ' lowercases to two units in JavaScript) is located with the original offsets and is NOT flagged, because the locator lowers per code point (t/1763, PowerShell p/95#104)", async () => {
    const b = bridgeOver(fixtureWithStatus(), null);
    const text = `${'İ '.repeat(20)}and the risk, then Risk.`;
    expect(text.toLowerCase().length).not.toBe(text.length); // the premise: whole-text toLowerCase changes the length here
    const r = await ask(b, { id: 'e', op: 'locate', text });
    expect(r.lowercase_length_changed).toBe(false);
    expect(r.occurrences.map((o: { quote: string }) => o.quote)).toEqual(['risk', 'Risk']);
    for (const o of r.occurrences) expect(text.substring(o.start, o.end)).toBe(o.quote);
    expect(r.occurrences[0].start).toBe(text.indexOf('risk'));
  });

  it('refuses a bad request', async () => {
    const b = bridgeOver(fixtureWithStatus(), null);
    expect(await ask(b, { id: 'f', op: 'locate' })).toMatchObject({ error: { code: 'invalid_request' } });
    expect(await ask(b, { id: 'g', op: 'locate', text: 'x', context_chars: -1 })).toMatchObject({ error: { code: 'invalid_request' } });
    expect(await ask(b, { id: 'h', op: 'locate', text: 'x', context_chars: 'many' })).toMatchObject({ error: { code: 'invalid_request' } });
  });
});

describe('translation bridge: camp default and the offered senses (PowerShell p/95#63)', () => {
  it("returns camp_default_sense for a given camp, null for no camp, an unknown camp or an unknown term; the stage and sense_id do not depend on it", async () => {
    const b = bridgeOver(fixtureDictionary(), null);
    const base = { op: 'resolve', term: 'risk', context: 'plain words' };
    expect(await ask(b, { id: '1', ...base, camp: 'safetyist' })).toMatchObject({ camp_default_sense: 'risk_existential', stage: 'leftover', sense_id: null });
    expect(await ask(b, { id: '2', ...base, camp: 'accelerationist' })).toMatchObject({ camp_default_sense: 'risk_empirical' });
    expect((await ask(b, { id: '3', ...base })).camp_default_sense).toBeNull();
    expect((await ask(b, { id: '4', ...base, camp: 'skeptic' })).camp_default_sense).toBeNull();
    expect((await ask(b, { id: '5', term: 'nosuchterm', context: 'x', camp: 'safetyist' })).camp_default_sense).toBeNull();
  });

  it('the prompt reply lists the sense ids it offers, and each of them appears in the prompt text', async () => {
    const r = await ask(bridgeOver(fixtureDictionary(), async () => [1, 0]), { id: 'p', op: 'prompt', term: 'risk', context: 'plain words' });
    expect([...r.senses].sort()).toEqual(['risk_empirical', 'risk_existential']);
    for (const s of r.senses) expect(r.prompt).toContain(`### ${s} `);
  });
});

describe('translation bridge: the offered senses (Quality p/40#112)', () => {
  /** 'risk' with FOUR senses whose embeddings sit at known angles to a context embedding of [1, 0]. */
  function fourSenseDictionary(): { dir: string; embeddings: Map<string, { hash: string; embedding: number[] }> } {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'translation-four-'));
    dirs.push(dir);
    write(path.join(dir, 'schema', 'version.json'), { schema_version: '1.0.0', created_at: 'x', updated_at: 'x' });
    // deliberately NOT in score order, so a missing sort or a reversed one shows
    const vec: Record<string, number[]> = { risk_c: [0.6, 0.8], risk_a: [1, 0], risk_d: [0, 1], risk_b: [0.8, 0.6] };
    for (const name of Object.keys(vec)) write(path.join(dir, 'standardized', `${name}.json`), sense(name, [`${name} phrase`]));
    write(path.join(dir, 'colloquial', 'risk.json'), {
      $schema_version: '1.0.0', colloquial_term: 'risk', status: 'do_not_use_bare', translation_required: true,
      resolves_to: Object.keys(vec).map((n) => ({ standardized_term: n, when: 'x', default_for_camp: n })), entries: {},
    });
    write(path.join(dir, 'sense_embeddings.json'), { $schema_version: '1.0.0', model: 'fixture-model', dimensions: 2, entries: Object.fromEntries(Object.entries(vec).map(([n, v]) => [n, { hash: n, embedding: v }])) });
    return { dir, embeddings: new Map(Object.entries(vec).map(([n, v]) => [n, { hash: n, embedding: v }])) };
  }

  it('lists the TOP 3 of 4 senses, best local score first (a missing slice or a reversed sort fails here)', async () => {
    const { dir, embeddings } = fourSenseDictionary();
    const b = createTranslationBridge({ loader: createLoader(dir), senseEmbeddings: embeddings, embedContext: async () => [1, 0], embeddingModelId: 'fixture-model', configHash: 'dict:test', warn: vi.fn(), topic: BUILTIN_AI_CONTEXT });
    const r = await ask(b, { id: 'p', op: 'prompt', term: 'risk', context: 'plain words' });
    expect(r.senses).toEqual(['risk_a', 'risk_b', 'risk_c']); // cosines 1.0, 0.8, 0.6; risk_d (0) is left out
    for (const s of r.senses) expect(r.prompt).toContain(`### ${s} `);
    expect(r.prompt).not.toContain('### risk_d ');
  });

  it('with the embedder reversed the order reverses with it, so the list follows the scores and not the dictionary order', async () => {
    const { dir, embeddings } = fourSenseDictionary();
    const b = createTranslationBridge({ loader: createLoader(dir), senseEmbeddings: embeddings, embedContext: async () => [0, 1], embeddingModelId: 'fixture-model', configHash: 'dict:test', warn: vi.fn(), topic: BUILTIN_AI_CONTEXT });
    expect((await ask(b, { id: 'q', op: 'prompt', term: 'risk', context: 'plain words' })).senses).toEqual(['risk_d', 'risk_c', 'risk_b']);
  });

  it("an empty camp string is no camp, and context_chars 5000 is accepted while 5001 is refused", async () => {
    const b = bridgeOver(fixtureDictionary(), null);
    expect((await ask(b, { id: 'c', term: 'risk', context: 'x', camp: '' })).camp_default_sense).toBeNull();
    expect((await ask(b, { id: 'l1', op: 'locate', text: 'the risk', context_chars: 5000 })).error).toBeUndefined();
    expect(await ask(b, { id: 'l2', op: 'locate', text: 'the risk', context_chars: 5001 })).toMatchObject({ error: { code: 'invalid_request' } });
  });
});

describe('translation bridge: execution provider (t/1476)', () => {
  it('pins the CPU EP by default and with --cpu, by setting AI_TRIAD_ONNX_FORCE_CPU in the given env', () => {
    for (const argv of [[], ['--dictionary', 'x'], ['--cpu']]) {
      const env: NodeJS.ProcessEnv = {};
      expect(applyExecutionProvider(argv, env)).toBe('cpu');
      expect(env.AI_TRIAD_ONNX_FORCE_CPU).toBe('1');
    }
  });
  it('--gpu opts out: it returns gpu and removes a CPU pin the caller had set', () => {
    const env: NodeJS.ProcessEnv = { AI_TRIAD_ONNX_FORCE_CPU: '1' };
    expect(applyExecutionProvider(['--gpu'], env)).toBe('gpu');
    expect('AI_TRIAD_ONNX_FORCE_CPU' in env).toBe(false);
  });
  it('onnxIdentity ends |ep:cpu or |ep:gpu, so the two resolver_versions never look the same (t/1502)', () => {
    expect(onnxIdentity('model-abc', 'cpu')).toBe('model-abc|ep:cpu');
    expect(onnxIdentity('model-abc', 'gpu')).toBe('model-abc|ep:gpu');
    expect(onnxIdentity(undefined, 'cpu')).toBe('unknown|ep:cpu');
    const mk = (ep: 'cpu' | 'gpu') => createTranslationBridge({ loader: createLoader(fixtureDictionary()), senseEmbeddings: new Map(), embedContext: null, embeddingModelId: 'm', onnxId: onnxIdentity('model-abc', ep), configHash: 'c', warn: () => {}, topic: BUILTIN_AI_CONTEXT }).resolverVersion;
    expect(mk('cpu')).toMatch(/\|onnx:model-abc\|ep:cpu$/);
    expect(mk('gpu')).not.toBe(mk('cpu'));
  });
  it('refuses --cpu with --gpu', () => {
    expect(() => applyExecutionProvider(['--cpu', '--gpu'], {})).toThrow(/both given/);
  });
  it('runCli sets the pin in the real process environment before it starts, and exits 2 for both flags', async () => {
    const before = process.env.AI_TRIAD_ONNX_FORCE_CPU;
    try {
      delete process.env.AI_TRIAD_ONNX_FORCE_CPU;
      await runCli(['--dictionary', path.join(os.tmpdir(), 'no-such-dictionary-t1476')], { input: Readable.from([]), write: () => {}, embedContext: null });
      expect(process.env.AI_TRIAD_ONNX_FORCE_CPU).toBe('1');
      expect(await runCli(['--cpu', '--gpu'], { input: Readable.from([]), write: () => {}, embedContext: null })).toBe(2);
    } finally {
      if (before === undefined) delete process.env.AI_TRIAD_ONNX_FORCE_CPU;
      else process.env.AI_TRIAD_ONNX_FORCE_CPU = before;
    }
  });
});

describe('the model-stage prompt template', () => {
  it('has exactly the four placeholders, and rendering substitutes each once without re-expanding values', () => {
    const tpl = fallbackPromptTemplate();
    expect([...tpl.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]).sort()).toEqual(['context', 'senses', 'taxonomy_clause', 'term']);
    const out = renderFallbackPrompt({ term: 'T', context: 'has {{senses}} inside', senses: 'S', taxonomyClause: 'a research taxonomy on X' });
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
      topic: BUILTIN_AI_CONTEXT,
    });
    expect(prompt.startsWith(fallbackPromptTemplate().split('{{')[0])).toBe(true);
    expect(prompt).toContain('CTX');
    expect(fallbackPromptSha256(BUILTIN_AI_CONTEXT)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('the AI topic renders the first line exactly as before t/2758; another topic names its own domain', () => {
    const v = { term: 'T', context: 'C', senses: 'S' };
    expect(renderFallbackPrompt({ ...v, taxonomyClause: fallbackTaxonomyClause(BUILTIN_AI_CONTEXT) }).split('\n')[0]).toBe('You are a terminology disambiguation expert for an AI policy research taxonomy.');
    const other = renderFallbackPrompt({ ...v, taxonomyClause: fallbackTaxonomyClause({ id: 'orchard-trade', domainPhrase: 'orchard trade policy' }) });
    expect(other.split('\n')[0]).toBe('You are a terminology disambiguation expert for a research taxonomy on orchard trade policy.');
    expect(other).not.toContain('AI');
    // prompt_sha256 is the hash of the template as rendered for the topic: the AI topic keeps the hash the file had before t/2758 (so no recorded run changes its config hash), and another topic differs
    expect(fallbackPromptSha256(BUILTIN_AI_CONTEXT)).toBe('b7a01a6b45852ed47fbc8c3494b80bf95a4c3d1c4085c6c0254285507a801baa');
    expect(fallbackPromptSha256({ id: 'orchard-trade', domainPhrase: 'orchard trade policy' })).not.toBe(fallbackPromptSha256(BUILTIN_AI_CONTEXT));
  });
});

describe('translateDocument reaches the model stage with the topic', () => {
  const run = async (topic: { id: string; domainPhrase: string }): Promise<string> => {
    const prompts: string[] = [];
    const adapter = { generateText: async (prompt: string) => { prompts.push(prompt); return '{"resolved_to":"risk_existential","confidence":"medium","rationale":"r"}'; } };
    const config = {
      ensemble: DEFAULT_ENSEMBLE,
      routing: { ...DEFAULT_ROUTING, top_score_threshold: 0.99, margin_threshold: 0.99 }, // nothing resolves locally, so the occurrence goes to the model
      llm_fallback: { enabled: true, provider: 'anthropic', model: 'm', endpoint: null, fallback_context_tokens: 50, max_retries: 0, timeout_seconds: 5, max_candidate_senses: 3 },
    };
    const result = await translateDocument('The risk is large.', {
      config, loader: createLoader(fixtureDictionary()), senseEmbeddings: { entries: {} } as never, adapter, topic,
    });
    expect(result.records.some((r) => r.method === 'llm_assisted')).toBe(true);
    expect(prompts).toHaveLength(1);
    return prompts[0];
  };

  it('names the AI taxonomy for the AI topic and its own domain for another', async () => {
    expect((await run(BUILTIN_AI_CONTEXT)).split('\n')[0]).toBe('You are a terminology disambiguation expert for an AI policy research taxonomy.');
    const other = await run({ id: 'orchard-trade', domainPhrase: 'orchard trade policy' });
    expect(other.split('\n')[0]).toBe('You are a terminology disambiguation expert for a research taxonomy on orchard trade policy.');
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

  it('--topic-pack writes the prompt for that topic; a missing pack stops the start with 2 and is never swapped for the AI topic', async () => {
    const dir = fixtureDictionary();
    const req = `${JSON.stringify({ id: 'p', op: 'prompt', term: 'risk', context: 'extinction risk catastrophic' })}\n`;
    const pack = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../topic/__fixtures__/two-pack/pack-b');
    const ask = async (extra: string[]) => {
      const out: string[] = [];
      const code = await runCli(['--dictionary', dir, ...extra], { input: Readable.from([req]), write: (l) => out.push(l), embedContext: async () => [1, 0] });
      return { code, out };
    };
    const packed = await ask(['--topic-pack', pack]);
    expect(packed.code).toBe(0);
    expect(JSON.parse(packed.out[0]).prompt.split('\n')[0]).toBe('You are a terminology disambiguation expert for a research taxonomy on orchard trade policy.');
    const builtin = await ask([]);
    expect(JSON.parse(builtin.out[0]).prompt.split('\n')[0]).toBe('You are a terminology disambiguation expert for an AI policy research taxonomy.');
    expect(JSON.parse(builtin.out[0]).prompt_sha256).not.toBe(JSON.parse(packed.out[0]).prompt_sha256);
    const missing = await ask(['--topic-pack', path.join(dir, 'no-pack')]);
    expect(missing.code).toBe(2);
    expect(missing.out).toEqual([]);
    // a flag with no usable value is refused, not read as 'no topic' (which would start the AI topic)
    for (const extra of [['--topic-pack'], ['--topic-pack', ''], ['--topic-pack', '  '], ['--topic-pack', '--gpu']]) {
      const r = await ask(extra);
      expect(r.code, extra.join(' ')).toBe(2);
      expect(r.out).toEqual([]);
    }
  });
});
