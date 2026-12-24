// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.
// aipack-exempt: runs a copy of a fixture pack; BUILTIN_AI_CONTEXT is the topic whose data root must not change

// @vitest-environment node
// t/3136: a debate on another topic writes into its own pack, never into the AI topic's data folder. The calibration logger is not mocked and
// AI_TRIAD_DATA_ROOT points at a stand-in AI folder holding a marked crux.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { BUILTIN_AI_CONTEXT, createTopicContext } from '../topic/browser.js';
import { DebateEngine, type DebateConfig } from './debateEngine.js';
import { loadTaxonomyFor } from './taxonomyLoader.js';
import { resolveRunDataRoot } from './runDataRoot.js';
import { selectTopic } from './topicSelect.js';

const FIXTURE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'topic', '__fixtures__', 'two-pack', 'pack-a');
const MARK = 'MARKED-AI-CRUX';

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
  const prompts: string[] = [];

  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 't3136-'));
    pack = path.join(tmp, 'pack');
    aiRoot = path.join(tmp, 'ai-data');
    fs.cpSync(FIXTURE, pack, { recursive: true });
    fs.mkdirSync(path.join(aiRoot, 'calibration', 'core'), { recursive: true });
    fs.writeFileSync(path.join(aiRoot, 'calibration', 'core', 'crux-registry.json'), JSON.stringify({ entries: [{ description: MARK }] }));
    before = snapshot(aiRoot);
    vi.stubEnv('AI_TRIAD_DATA_ROOT', aiRoot);
    const topic = await selectTopic(pack, tmp);
    const adapter = {
      generateText: async (prompt: string) => { prompts.push(prompt); return prompt.startsWith('You are an independent, neutral evaluator') ? evaluation : '{"response":"stub"}'; },
      registry: { backends: [], models: [] },
    };
    const config: DebateConfig = {
      topic: topic.ctx.issue, sourceType: 'topic', activePovers: topic.defaultSeats, model: 'gemini-2.0-flash', rounds: 2, responseLength: 'medium',
      domainPhrase: topic.domainPhrase, personas: topic.personas, embedFn: async () => [1, 0, 0],
    };
    await new DebateEngine(config, adapter as never, loadTaxonomyFor(topic.ctx), topic.ctx).run();
  }, 60_000);

  afterAll(() => { vi.unstubAllEnvs(); fs.rmSync(tmp, { recursive: true, force: true }); });

  it('leaves the AI data folder as it was, and puts none of its crux in a prompt', () => {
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

  it('gives another topic its pack, nothing when the host says storage, and refuses a folder that is not there', () => {
    expect(resolveRunDataRoot(other(FIXTURE), () => '.')).toBe(FIXTURE);
    expect(resolveRunDataRoot(other('virtual'), () => '.', true)).toBeUndefined();
    expect(() => resolveRunDataRoot(other(path.join(FIXTURE, 'nowhere')), () => '.')).toThrow('is not a folder');
  });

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
