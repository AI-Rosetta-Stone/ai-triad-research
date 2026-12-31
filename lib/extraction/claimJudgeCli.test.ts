// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runCli } from './claimJudgeCli.js';
import { cacheKey, claimHash, JUDGE_PROMPT_HASH, keyVariant, type JudgeClaim } from './claimJudge.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const tmpDirs: string[] = [];

function setup(): { dir: string; items: string; out: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claimjudge-'));
  tmpDirs.push(dir);
  const items = path.join(dir, 'items.json');
  fs.writeFileSync(
    items,
    JSON.stringify({
      mutations: [{ id: 'm1', type: 't', claim: 'c1', original: 'o', evidence: [{ id: 's1', text: 'x' }], window: 'w', expected: 'fail' }],
      paraphrases: [{ id: 'p1', type: 't', claim: 'c2', original: 'o', evidence: [{ id: 's1', text: 'x' }], window: 'w', expected: 'accept' }],
      skipped: [],
    }),
  );
  return { dir, items, out: path.join(dir, 'out') };
}

const io = () => ({ log: vi.fn(), error: vi.fn() });

afterEach(() => {
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe('runCli (t/1282)', () => {
  it('dry run: exit 0, no client created, no output directory', async () => {
    const { items, out } = setup();
    const createClient = vi.fn();
    const code = await runCli(['--items', items, '--out-dir', out, '--repo-root', repoRoot], {}, { createClient, ...io() });
    expect(code).toBe(0);
    expect(createClient).not.toHaveBeenCalled();
    expect(fs.existsSync(out)).toBe(false);
  });

  it('refuses a missing --items or --out-dir with exit 2', async () => {
    const e = io();
    expect(await runCli(['--out-dir', 'x'], {}, e)).toBe(2);
    expect(e.error).toHaveBeenCalledWith(expect.stringContaining('--items and --out-dir are required'));
  });

  it('refuses an unreadable items file with exit 2', async () => {
    const { dir, out } = setup();
    expect(await runCli(['--items', path.join(dir, 'nope.json'), '--out-dir', out], {}, io())).toBe(2);
  });

  it('--confirm-spend without --max-usd is refused (exit 2) before any client or key use', async () => {
    const { items, out } = setup();
    const createClient = vi.fn();
    const e = io();
    const code = await runCli(['--items', items, '--out-dir', out, '--repo-root', repoRoot, '--confirm-spend'], { GEMINI_API_KEY: 'k' }, { createClient, ...e });
    expect(code).toBe(2);
    expect(e.error).toHaveBeenCalledWith(expect.stringContaining('--max-usd'));
    expect(createClient).not.toHaveBeenCalled();
    expect(fs.existsSync(out)).toBe(false);
  });

  it('a bad --max-usd is refused (exit 2)', async () => {
    const { items, out } = setup();
    const createClient = vi.fn();
    const code = await runCli(['--items', items, '--out-dir', out, '--repo-root', repoRoot, '--confirm-spend', '--max-usd', '0'], { GEMINI_API_KEY: 'k' }, { createClient, ...io() });
    expect(code).toBe(2);
    expect(createClient).not.toHaveBeenCalled();
  });

  it('an unpriced model with --max-usd is refused (exit 2) before any client', async () => {
    const { items, out } = setup();
    const reg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'ai-models.json'), 'utf8')) as { models: { id: string }[]; pricing?: Record<string, unknown> };
    const unpriced = reg.models.find((m) => !(reg.pricing && m.id in reg.pricing));
    expect(unpriced).toBeDefined();
    const createClient = vi.fn();
    const e = io();
    const code = await runCli(['--items', items, '--out-dir', out, '--repo-root', repoRoot, '--model', unpriced!.id, '--confirm-spend', '--max-usd', '3.9'], { GEMINI_API_KEY: 'k', GROQ_API_KEY: 'k', OPENAI_API_KEY: 'k' }, { createClient, ...e });
    expect(code).toBe(2);
    expect(e.error).toHaveBeenCalledWith(expect.stringContaining('has no price'));
    expect(createClient).not.toHaveBeenCalled();
  });

  it('--confirm-spend with no API key exits 2 before any call', async () => {
    const { items, out } = setup();
    const createClient = vi.fn();
    const e = io();
    const code = await runCli(['--items', items, '--out-dir', out, '--repo-root', repoRoot, '--confirm-spend', '--max-usd', '3.9'], {}, { createClient, ...e });
    expect(code).toBe(2);
    expect(e.error).toHaveBeenCalledWith(expect.stringContaining('no API key'));
    expect(createClient).not.toHaveBeenCalled();
  });

  it('a capped run with a stub client writes both verdict files and exits 0', async () => {
    const { items, out } = setup();
    const generateText = vi.fn(async () => ({ text: JSON.stringify({ verdicts: [{ n: 1, v: 'fail', label: 'unsupported', reason: 'r' }, { n: 2, v: 'accept' }] }) }));
    const createClient = vi.fn(() => ({ generateText, getCostSummary: () => ({ accumulatedCostUsd: 0.01, limitCostUsd: 0.01, pricedCalls: 1, unpricedCalls: 0 }) }));
    const code = await runCli(['--items', items, '--out-dir', out, '--repo-root', repoRoot, '--confirm-spend', '--max-usd', '3.9'], { GEMINI_API_KEY: 'k' }, { createClient: createClient as never, ...io() });
    expect(code).toBe(0);
    expect(generateText).toHaveBeenCalledWith(expect.any(String), 'gemini-3.1-pro-preview', expect.objectContaining({ maxCostUsd: 3.9 }));
    expect(JSON.parse(fs.readFileSync(path.join(out, 'verdicts.json'), 'utf8'))).toEqual({ m1: 'fail', p1: 'accept' });
    expect(JSON.parse(fs.readFileSync(path.join(out, 'cost.json'), 'utf8'))).toEqual({ usd: 0.01, unpriced_calls: 0, priced_calls: 1, model: 'gemini-3.1-pro-preview', max_usd: 3.9, judged: 2, errors: 0, stopped: 0, items: 2 });
  });

  it('the cache file is keyed with the real call parameters (temperature 0, jsonMode, maxTokens 32768)', async () => {
    const { items, out, dir } = setup();
    const cacheFile = path.join(dir, 'cache.json');
    const generateText = vi.fn(async () => ({ text: JSON.stringify({ verdicts: [{ n: 1, v: 'accept' }, { n: 2, v: 'accept' }] }) }));
    const createClient = () => ({ generateText, getCostSummary: () => ({ accumulatedCostUsd: 0, limitCostUsd: 0, pricedCalls: 1, unpricedCalls: 0 }) });
    const code = await runCli(['--items', items, '--out-dir', out, '--repo-root', repoRoot, '--cache', cacheFile, '--confirm-spend', '--max-usd', '3.9'], { GEMINI_API_KEY: 'k' }, { createClient: createClient as never, ...io() });
    expect(code).toBe(0);
    // The options the model call actually received match the keyed parameters (not only the key).
    expect(generateText).toHaveBeenCalledWith(expect.any(String), 'gemini-3.1-pro-preview', expect.objectContaining({ temperature: 0, jsonMode: true, maxTokens: 32768 }));
    const keys = Object.keys(JSON.parse(fs.readFileSync(cacheFile, 'utf8')) as Record<string, unknown>);
    const params = { temperature: 0, jsonMode: true, maxTokens: 32768 };
    const mk = (c: string): JudgeClaim => ({ proposition: c, windowId: 'w', evidence: [{ id: 's1', text: 'x' }] });
    const want = ['c1', 'c2'].map((c) => cacheKey(claimHash(mk(c)), 'gemini-3.1-pro-preview', JUDGE_PROMPT_HASH, keyVariant(mk(c), params)));
    expect(keys.sort()).toEqual(want.sort());
    const wrong = cacheKey(claimHash(mk('c1')), 'gemini-3.1-pro-preview', JUDGE_PROMPT_HASH, keyVariant(mk('c1'), { ...params, maxTokens: 4096 }));
    expect(keys).not.toContain(wrong);
  });

  it('keeps the whole raw reply under <out-dir>/unusable/ when a reply gives fewer verdicts than claims (t/1474)', async () => {
    const { items, out } = setup();
    const raw = JSON.stringify({ verdicts: [{ n: 1, v: 'accept' }] }); // two items asked, one answered
    const generateText = vi.fn(async () => ({ text: raw }));
    const createClient = vi.fn(() => ({ generateText, getCostSummary: () => ({ accumulatedCostUsd: 0.01, limitCostUsd: 0.01, pricedCalls: 1, unpricedCalls: 0 }) }));
    await runCli(['--items', items, '--out-dir', out, '--repo-root', repoRoot, '--confirm-spend', '--max-usd', '3.9'], { GEMINI_API_KEY: 'k' }, { createClient: createClient as never, ...io() });
    const dir = path.join(out, 'unusable');
    const files = fs.readdirSync(dir).sort();
    expect(files.length).toBeGreaterThanOrEqual(1);
    expect(files[0]).toMatch(/^reply-001-1of2\.txt$/);
    expect(fs.readFileSync(path.join(dir, files[0]), 'utf8')).toBe(raw);
  });

  it('records stop reason, token counts (thinking derived), claims and cost for EVERY call in calls.json, and logs the peak', async () => {
    const { items, out } = setup();
    let spent = 0;
    const generateText = vi.fn(async () => {
      spent += 0.01;
      return { text: JSON.stringify({ verdicts: [{ n: 1, v: 'fail', label: 'unsupported', reason: 'r' }, { n: 2, v: 'accept' }] }), stopReason: 'stop', rawStopReason: 'STOP', usage: { promptTokens: 1000, completionTokens: 4300, totalTokens: 5300 }, diagnostics: { thoughtsTokenCount: 4000 } };
    });
    const createClient = vi.fn(() => ({ generateText, getCostSummary: () => ({ accumulatedCostUsd: spent, limitCostUsd: spent, pricedCalls: 1, unpricedCalls: 0 }) }));
    const e = io();
    await runCli(['--items', items, '--out-dir', out, '--repo-root', repoRoot, '--confirm-spend', '--max-usd', '3.9'], { GEMINI_API_KEY: 'k' }, { createClient: createClient as never, ...e });
    const calls = JSON.parse(fs.readFileSync(path.join(out, 'calls.json'), 'utf8'));
    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual({
      call: 1, claims: 2, stop_reason: 'stop', raw_stop_reason: 'STOP', max_tokens: 32768, prompt_tokens: 1000, completion_tokens: 300, total_tokens: 5300,
      thinking_tokens_derived: 4000, output_tokens_incl_thinking: 4300, reply_chars: expect.any(Number), cost_usd: 0.01,
    });
    expect(e.log).toHaveBeenCalledWith(expect.stringContaining('peak output tokens (thinking included) 4300 of 32768'));
  });

  it('records null, not a guess, when the provider reports no usage or stop reason', async () => {
    const { items, out } = setup();
    const generateText = vi.fn(async () => ({ text: JSON.stringify({ verdicts: [{ n: 1, v: 'accept' }, { n: 2, v: 'accept' }] }) }));
    let unpriced = 0;
    generateText.mockImplementation(async () => { unpriced++; return { text: JSON.stringify({ verdicts: [{ n: 1, v: 'accept' }, { n: 2, v: 'accept' }] }) }; });
    const createClient = vi.fn(() => ({ generateText, getCostSummary: () => ({ accumulatedCostUsd: 0, limitCostUsd: 0, pricedCalls: 0, unpricedCalls: unpriced }) }));
    await runCli(['--items', items, '--out-dir', out, '--repo-root', repoRoot, '--confirm-spend', '--max-usd', '3.9'], { GEMINI_API_KEY: 'k' }, { createClient: createClient as never, ...io() });
    expect(JSON.parse(fs.readFileSync(path.join(out, 'calls.json'), 'utf8'))[0]).toMatchObject({ stop_reason: null, raw_stop_reason: null, prompt_tokens: null, thinking_tokens_derived: null, output_tokens_incl_thinking: null });
    // t/3875: a call of unknown cost is recorded as unknown, never as $0.
    expect(JSON.parse(fs.readFileSync(path.join(out, 'calls.json'), 'utf8'))[0].cost_usd).toBeNull();
    expect(JSON.parse(fs.readFileSync(path.join(out, 'cost.json'), 'utf8'))).toMatchObject({ usd: null, unpriced_calls: 1 });
  });

  it('a reply the client reports as cut at the output ceiling is not parsed: the items error with the truncation reason, and the ceiling flag is honoured', async () => {
    const { items, out } = setup();
    const generateText = vi.fn(async () => ({ text: '{"verdicts": [{"n": 1, "v": "accept"}', stopReason: 'max_tokens' }));
    const createClient = vi.fn(() => ({ generateText, getCostSummary: () => ({ accumulatedCostUsd: 0.01, limitCostUsd: 0.01, pricedCalls: 1, unpricedCalls: 0 }) }));
    const e = io();
    await runCli(['--items', items, '--out-dir', out, '--repo-root', repoRoot, '--max-output-tokens', '16384', '--confirm-spend', '--max-usd', '3.9'], { GEMINI_API_KEY: 'k' }, { createClient: createClient as never, ...e });
    expect(generateText).toHaveBeenCalledWith(expect.any(String), expect.any(String), expect.objectContaining({ maxTokens: 16384 }));
    expect(JSON.parse(fs.readFileSync(path.join(out, 'verdicts.json'), 'utf8'))).toEqual({}); // the partial "accept" was NOT taken
    expect(e.error).toHaveBeenCalledWith(expect.stringContaining('truncated at the output ceiling (maxTokens 16384'));
  });

  it('refuses a bad --max-output-tokens with exit 2', async () => {
    const { items, out } = setup();
    const createClient = vi.fn();
    for (const bad of ['10', 'abc', '70000']) {
      expect(await runCli(['--items', items, '--out-dir', out, '--repo-root', repoRoot, '--max-output-tokens', bad, '--confirm-spend', '--max-usd', '3.9'], { GEMINI_API_KEY: 'k' }, { createClient: createClient as never, ...io() })).toBe(2);
    }
    expect(createClient).not.toHaveBeenCalled();
  });

  it('stops at the cap: writes what it has and exits 3', async () => {
    const { dir, out } = setup();
    const items = path.join(dir, 'two.json');
    const mk = (id: string, window: string) => ({ id, type: 't', claim: id, original: 'o', evidence: [{ id: 's1', text: 'x' }], window, expected: 'fail' });
    fs.writeFileSync(items, JSON.stringify({ mutations: [mk('a', 'w1'), mk('b', 'w2')], paraphrases: [] }));
    let spent = 0;
    const generateText = vi.fn(async () => {
      spent = 1;
      return { text: JSON.stringify({ verdicts: [{ n: 1, v: 'accept' }] }) };
    });
    const createClient = () => ({ generateText, getCostSummary: () => ({ accumulatedCostUsd: spent, limitCostUsd: spent, pricedCalls: 1, unpricedCalls: 0 }) });
    const e = io();
    const code = await runCli(['--items', items, '--out-dir', out, '--repo-root', repoRoot, '--confirm-spend', '--max-usd', '0.5'], { GEMINI_API_KEY: 'k' }, { createClient: createClient as never, ...e });
    expect(code).toBe(3);
    expect(generateText).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fs.readFileSync(path.join(out, 'verdicts.json'), 'utf8'))).toEqual({ a: 'accept' });
    expect(JSON.parse(fs.readFileSync(path.join(out, 'cost.json'), 'utf8'))).toMatchObject({ usd: 1, max_usd: 0.5, judged: 1, stopped: 1, items: 2 });
    expect(e.error).toHaveBeenCalledWith(expect.stringContaining('STOPPED'));
  });

  it('stops on the limit total, not on spend: a call of unknown cost reaches the cap (t/3875)', async () => {
    const { dir, out } = setup();
    const items = path.join(dir, 'two.json');
    const mk = (id: string, window: string) => ({ id, type: 't', claim: id, original: 'o', evidence: [{ id: 's1', text: 'x' }], window, expected: 'fail' });
    fs.writeFileSync(items, JSON.stringify({ mutations: [mk('a', 'w1'), mk('b', 'w2')], paraphrases: [] }));
    let calls = 0;
    const generateText = vi.fn(async () => {
      calls++;
      return { text: JSON.stringify({ verdicts: [{ n: 1, v: 'accept' }] }) };
    });
    const createClient = () => ({ generateText, getCostSummary: () => ({ accumulatedCostUsd: 0, limitCostUsd: calls, pricedCalls: 0, unpricedCalls: calls }) });
    const code = await runCli(['--items', items, '--out-dir', out, '--repo-root', repoRoot, '--confirm-spend', '--max-usd', '0.5'], { GEMINI_API_KEY: 'k' }, { createClient: createClient as never, ...io() });
    expect(code).toBe(3);
    expect(generateText).toHaveBeenCalledTimes(1);
  });

  it('importing the module does not run the CLI', async () => {
    expect(typeof runCli).toBe('function');
  });
});
