// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.
// aipack-exempt: runs a copy of a fixture pack; BUILTIN_AI_CONTEXT is the topic whose data root must not change

// @vitest-environment node
// t/3136: a debate on another topic writes into its own pack, never into the AI topic's data folder. The calibration logger is not mocked and
// AI_TRIAD_DATA_ROOT points at a stand-in AI folder holding a marked dictionary term, evidence entry, document title, conflict and crux.
// t/3138: the reads come from the pack too.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { BUILTIN_AI_CONTEXT, createTopicContext } from '../topic/browser.js';
import { DebateEngine, type DebateConfig } from './debateEngine.js';
import { loadTaxonomyFor, resolveSourcesDir } from './taxonomyLoader.js';
import { resolveRunDataRoot, runConflicts, runSourcesDir, runVocabulary } from './runDataRoot.js';
import { selectTopic } from './topicSelect.js';
import type { DebateSession } from './types.js';

const FIXTURE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'topic', '__fixtures__', 'two-pack', 'pack-a');
const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const MARK = 'MARKED-AI';
const NODES = ['bld', 'stw', 'wit'].flatMap(p => [`${p}-desires-001`, `${p}-beliefs-002`, `${p}-intentions-003`]);

function put(file: string, content: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(content));
}

/** The same kinds of file in either folder, each carrying `word`, so a prompt shows whose was read. */
function seed(root: string, taxonomyDir: string, word: string): void {
  put(path.join(root, 'dictionary', 'standardized', 't.json'), { canonical_form: `${word}-term`, display_form: `${word} term`, definition: `${word} definition`, primary_camp_origin: 'builder' });
  const facts = [{ claim: `${word} evidence: the arrays produced 40 GWh.`, label: 'output', doc_id: `doc-${word}`, specificity: 'precise', doc_position: 'supports' }];
  put(path.join(root, taxonomyDir, 'source_evidence_index.json'), Object.fromEntries(NODES.map(id => [id, { facts, keyPoints: [] }])));
  put(path.join(root, 'sources', `doc-${word}`, 'metadata.json'), { title: `${word} report on the northern strait` });
  put(path.join(root, 'conflicts', 'conflicts.json'), { conflicts: [{ claim_label: `${word} conflict`, description: 'd', linked_taxonomy_nodes: ['sit-001'] }] });
}

/** Every file under a folder with its bytes. */
function snapshot(dir: string): Record<string, string> {
  const files = fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter(e => e.isFile());
  return Object.fromEntries(files.map(e => { const file = path.join(e.parentPath, e.name); return [path.relative(dir, file), fs.readFileSync(file, 'base64')]; }));
}

const evaluation = JSON.stringify({ cruxes: [], claims: [], overall_assessment: { strongest_unaddressed_claim_id: null, debate_is_engaging_real_disagreement: true, notes: '' } });

describe('a debate on another topic and the data folders (t/3136)', () => {
  let tmp: string;
  let pack: string;
  let aiRoot: string;
  let before: Record<string, string>;
  let session: DebateSession;
  let conflicts: string[];
  let sourcesDir: string | null;
  const prompts: string[] = [];

  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 't3136-'));
    pack = path.join(tmp, 'pack');
    aiRoot = path.join(tmp, 'ai-data');
    fs.cpSync(FIXTURE, pack, { recursive: true });
    fs.mkdirSync(path.join(aiRoot, 'calibration', 'core'), { recursive: true });
    fs.writeFileSync(path.join(aiRoot, 'calibration', 'core', 'crux-registry.json'), JSON.stringify({ entries: [{ description: `${MARK} crux` }] }));
    // The AI data folder's own layout: the taxonomy folder is the one .aitriad.json names.
    seed(aiRoot, JSON.parse(fs.readFileSync(path.join(REPO, '.aitriad.json'), 'utf-8').replace(/^\uFEFF/, '')).taxonomy_dir, MARK);
    seed(pack, path.join('taxonomy', 'data'), 'PACKS-OWN');
    before = snapshot(aiRoot);
    vi.stubEnv('AI_TRIAD_DATA_ROOT', aiRoot);
    const topic = await selectTopic(pack, tmp);
    const plan = JSON.stringify({
      strategic_goal: 'Press the measured output of the arrays against the plan.', planned_moves: [{ move: 'CHALLENGE', detail: 'Test the output claim against what was measured.' }],
      argument_sketch: 'The arrays have to be judged on measured output, cost and who is accountable for both.', target_nodes: NODES,
    });
    const reply = (prompt: string): string => {
      if (prompt.startsWith('You are an independent, neutral evaluator')) return evaluation;
      return prompt.includes('"strategic_goal"') ? plan : '{"response":"stub"}';
    };
    const adapter = { generateText: async (prompt: string) => { prompts.push(prompt); return reply(prompt); }, registry: { backends: [], models: [] } };
    // The command line's own reads, which it hands to the engine or puts in the situation text.
    const vocab = runVocabulary(topic.ctx, () => REPO);
    conflicts = runConflicts(topic.ctx).map(c => c.claim_label);
    sourcesDir = runSourcesDir(topic.ctx);
    const config: DebateConfig = {
      topic: topic.ctx.issue, sourceType: 'topic', activePovers: topic.defaultSeats, model: 'gemini-2.0-flash', rounds: 2, responseLength: 'medium',
      domainPhrase: topic.domainPhrase, personas: topic.personas, embedFn: async () => [1, 0, 0],
      vocabulary: { standardizedTerms: vocab.standardized as never, colloquialTerms: vocab.colloquial as never },
    };
    session = await new DebateEngine(config, adapter as never, loadTaxonomyFor(topic.ctx), topic.ctx).run();
  }, 60_000);

  afterAll(() => { vi.unstubAllEnvs(); fs.rmSync(tmp, { recursive: true, force: true }); });

  it('reads the pack\'s own dictionary, evidence, titles, conflicts and sources (t/3138)', () => {
    expect(prompts.some(p => p.includes('PACKS-OWN-term'))).toBe(true);
    expect(prompts.some(p => p.includes('PACKS-OWN evidence'))).toBe(true);
    // The fixture pack already has sources of its own; the planted AI one must not be among the titles.
    expect(Object.keys(session.doc_meta ?? {})).toContain('doc-PACKS-OWN');
    expect(Object.keys(session.doc_meta ?? {})).not.toContain(`doc-${MARK}`);
    expect(conflicts).toEqual(['PACKS-OWN conflict']);
    expect(sourcesDir).toBe(path.join(pack, 'sources'));
  });

  it('leaves the AI data folder as it was, and puts nothing marked from it in a prompt', () => {
    expect(snapshot(aiRoot)).toEqual(before);
    expect(prompts.filter(p => p.includes(MARK))).toEqual([]);
  });

  it('writes its calibration row into the pack', () => {
    const rows = Object.keys(snapshot(pack)).filter(f => f.endsWith('calibration-log.jsonl'));
    expect(rows.length).toBeGreaterThan(0);
  });
});

describe('resolveRunDataRoot (t/3136)', () => {
  const other = (packRoot: string) => ({ id: 'tidal-power', packRoot });

  it('gives the AI topic the same folder as before', () => {
    vi.stubEnv('AI_TRIAD_DATA_ROOT', os.tmpdir());
    expect(resolveRunDataRoot(BUILTIN_AI_CONTEXT, () => '.')).toBe(path.resolve(os.tmpdir()));
    vi.unstubAllEnvs();
  });

  it('gives the AI topic the same sources folder as before: with AI_TRIAD_DATA_ROOT, with only .aitriad.json, and with neither (t/3057 ruling, t/3136#2)', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 't3138-'));
    const bare = path.join(root, 'bare');
    const configured = path.join(root, 'configured');
    const env = path.join(root, 'env');
    for (const dir of [path.join(bare, 'sources'), path.join(configured, 'data', 'sources'), path.join(env, 'sources')]) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(configured, '.aitriad.json'), JSON.stringify({ data_root: 'data' }));
    const both = (repo: string) => [runSourcesDir(BUILTIN_AI_CONTEXT, () => repo), resolveSourcesDir(repo)];
    try {
      vi.stubEnv('AI_TRIAD_DATA_ROOT', env);
      expect(both(configured)).toEqual([path.join(env, 'sources'), path.join(env, 'sources')]);
      vi.stubEnv('AI_TRIAD_DATA_ROOT', '');
      expect(both(configured)).toEqual([path.join(configured, 'data', 'sources'), path.join(configured, 'data', 'sources')]);
      // With neither, the old resolver throws for want of .aitriad.json, and so does the run's.
      expect(() => runSourcesDir(BUILTIN_AI_CONTEXT, () => bare)).toThrow('Configuration file not found');
      expect(() => resolveSourcesDir(bare)).toThrow('Configuration file not found');
    } finally {
      vi.unstubAllEnvs();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('gives another topic its pack, nothing when the host says storage, and refuses a folder that is not there', () => {
    expect(resolveRunDataRoot(other(FIXTURE), () => '.')).toBe(FIXTURE);
    expect(resolveRunDataRoot(other('virtual'), () => '.', true)).toBeUndefined();
    expect(() => resolveRunDataRoot(other(path.join(FIXTURE, 'nowhere')), () => '.')).toThrow('is not a folder');
  });

  it('writes the calibration row of a storage-backed pack run to the host\'s root (Quality, #8504)', async () => {
    vi.stubEnv('AI_TRIAD_DATA_ROOT', os.tmpdir());
    const hostRoot = fs.mkdtempSync(path.join(os.tmpdir(), 't3138-host-'));
    try {
      const topic = await selectTopic(FIXTURE, FIXTURE);
      const stored = createTopicContext(topic.ctx.manifest, { packRoot: path.join(FIXTURE, 'virtual') });   // no such folder: read through storage
      const adapter = { generateText: async (prompt: string) => prompt.startsWith('You are an independent, neutral evaluator') ? evaluation : '{"response":"stub"}', registry: { backends: [], models: [] } };
      const config: DebateConfig = {
        topic: 't', sourceType: 'topic', activePovers: topic.defaultSeats, model: 'm', rounds: 1, responseLength: 'medium', personas: topic.personas,
        packOnStorage: true, calibrationDataRoot: hostRoot,
      };
      await new DebateEngine(config, adapter as never, loadTaxonomyFor(topic.ctx), stored).run();
      expect(Object.keys(snapshot(hostRoot)).filter(f => f.endsWith('calibration-log.jsonl')).length).toBeGreaterThan(0);
    } finally {
      vi.unstubAllEnvs();
      fs.rmSync(hostRoot, { recursive: true, force: true });
    }
  }, 60_000);

  it('stops a run before the first AI call when the pack folder is not there', async () => {
    vi.stubEnv('AI_TRIAD_DATA_ROOT', os.tmpdir()); // nothing real is reachable even if the refusal regressed
    const topic = await selectTopic(FIXTURE, FIXTURE);
    const lost = createTopicContext(topic.ctx.manifest, { packRoot: path.join(FIXTURE, 'nowhere') });
    let calls = 0;
    const adapter = { generateText: async () => { calls++; return '{}'; }, registry: { backends: [], models: [] } };
    const config: DebateConfig = { topic: 't', sourceType: 'topic', activePovers: topic.defaultSeats, model: 'm', rounds: 1, responseLength: 'medium', personas: topic.personas };
    await expect(new DebateEngine(config, adapter as never, loadTaxonomyFor(topic.ctx), lost).run()).rejects.toThrow('is not a folder');
    expect(calls).toBe(0);
  });
});
