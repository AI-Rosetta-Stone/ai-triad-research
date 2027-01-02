// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3932 (release item 6 of t/3885): a whole Test my draft run sends the same prompts, to the same models, with the
// same reply limits and temperature (t/3936), through the app's store actions and through lib/debate/draftTest/run.ts. The command is what the
// prompts were measured with (t/3810, t/3894). Scripted replies and fake embeddings on a small made-up taxonomy: no AI
// call, no model download, no data repo.
//
// It lives in scripts/__tests__ because it imports both the renderer and the main process, which no folder under src/
// may do (.dependency-cruiser.cjs); see communityGlossaryBridgeContract.test.ts (t/1531).

import { describe, it, expect, vi, afterAll } from 'vitest';
import { DEFAULT_TEMPERATURE } from '../../../lib/ai-client/defaults';

type Call = { prompt: string; model: string; maxTokens: unknown; temperature: unknown; timeoutMs: unknown };

const h = await vi.hoisted(async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  // Set before anything imports: the app and the command both resolve the data root from this.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'draft-parity-'));
  const previousRoot = process.env.AI_TRIAD_DATA_ROOT;
  process.env.AI_TRIAD_DATA_ROOT = root;

  const vector = (text: string): number[] => {
    const v = new Array<number>(384).fill(0);
    for (const word of text.toLowerCase().match(/[a-z]+/g) ?? []) {
      let n = 0;
      for (const c of word) n = (n * 31 + c.charCodeAt(0)) % 384;
      v[n] += 1;
    }
    const length = Math.hypot(...v) || 1;
    return v.map(x => x / length);
  };

  /** How many problems each list-writing reply names: two parts of ten put the third over the 18-line limit. */
  const PROBLEMS = 10;
  const reply = (prompt: string): string => {
    if (prompt.includes('THE SAME PROBLEM TWICE')) return '{"same":[[1,2]]}';
    if (prompt.includes('WHAT EACH PROBLEM DOES TO ITS PART')) return '{"problems":[{"n":1,"effect":"cannot work"}]}';
    if (prompt.includes('YOUR REASONS')) return '{"why":[{"problem":"L1","words_take_for_granted":"x"}]}';
    if (prompt.includes('"answer":"objection|condition|none"')) {
      return JSON.stringify({ parts: [1, 2, 3].map(part => ({ part, answer: part === 2 ? 'none' : 'objection', need: 'A named day.' })), taxonomy_ids: [] });
    }
    if (prompt.includes('"supported": true or false')) {
      return JSON.stringify(Array.from({ length: 80 }, (_, i) => ({ id: `C${i + 1}`, supported: true, why: 'x' })));
    }
    const who = /representing the (\w+) perspective/.exec(prompt)?.[1] ?? 'other';
    const said = (name: string): string => `${name} says the moment is unclear.`;
    if (prompt.includes('"draft_words"')) {
      return JSON.stringify({ problems: Array.from({ length: PROBLEMS }, (_, i) => ({
        draft_words: 'plan', what_goes_wrong: `Gap number ${i + 1} is unclear.`, critic: '', to_find_out: '',
        sources: [{ statement: 'S1', sentence: `On "plan": ${said('accelerationist')}` }],
        changes: [{ change: 'accelerationist fix: name the day.', objections: [], statements: ['S1'] }],
      })) });
    }
    if (prompt.includes('LATER ROUND')) {
      return JSON.stringify({ verdicts: ['F1', 'F2', 'F3', 'F4'].map(fix => ({ fix, answer: 'object', reason: `${who} still objects.` })), new_problems: [{ quote: 'plan', what_goes_wrong: `${who} sees another gap.`, critic: '' }], new_fixes: [], own: [], taxonomy_ids: [] });
    }
    if (who === 'skeptic') return '{"position":"none","problems":[],"taxonomy_ids":[]}';
    return JSON.stringify({ position: 'objection', problems: [{ quote: 'plan', what_goes_wrong: said(who), critic: 'A critic.' }], fixes: [{ problem: 'N1', change: `${who} fix: name the day.`, cost: 'slower' }], notes: [], taxonomy_ids: [] });
  };

  return {
    fs, path, root, previousRoot, vector, reply,
    handlers: new Map<string, (...a: unknown[]) => unknown>(),
    state: {} as Record<string, unknown>,
    debate: {} as Record<string, unknown>,
    sent: { app: [] as Call[], cmd: [] as Call[] },
    /** The wording switch (t/4030), held here so it outlasts the module reset between command runs. */
    wording: { on: false },
    /** The limit of each command call that asked the adapter not to send it again. */
    once: [] as unknown[],
  };
});

const APP = h.path.resolve(import.meta.dirname, '../..');

vi.mock('../../../lib/debate/draftTest/callCount', async original => ({ ...(await original<object>()), draftWording: h.wording }));

vi.mock('electron', () => ({ app: { getAppPath: () => APP, getPath: () => h.root, isPackaged: false, on: () => {} }, ipcMain: { handle: (channel: string, fn: (...a: unknown[]) => unknown) => { h.handlers.set(channel, fn); } }, BrowserWindow: { getAllWindows: () => [] }, safeStorage: {}, net: {} }));
vi.mock('../../src/main/ipc/trustedHandle.js', () => import('../../src/main/__tests__/trustedPassThrough.js'));
// The workers are build outputs; the file is read directly here.
vi.mock('../../src/main/embeddingsWriteRunner.js', () => ({
  runEmbeddingsWrite: async () => { throw new Error('no writes'); },
  runEmbeddingsRead: async (job: { filePath: string; ids: string[] }) => {
    const all = JSON.parse(h.fs.readFileSync(job.filePath, 'utf8')).nodes;
    return Object.fromEntries(job.ids.filter(id => all[id]).map(id => [id, all[id]]));
  },
}));
vi.mock('../../../lib/embeddings/onnxEmbedding', async original => ({
  ...(await original<object>()), computeEmbeddings: async (texts: string[]) => texts.map(h.vector),
}));
vi.mock('../../src/main/embeddingModel.js', () => ({ embedWithLocalModel: async (texts: string[]) => texts.map(h.vector), localModelInfo: () => ({}) }));
vi.mock('../../../lib/debate/aiAdapter', () => ({ createCLIAdapter: () => ({ generateText: async (prompt: string, model: string, o: { maxTokens?: number; temperature?: number; timeoutMs?: number; retryTimeout?: boolean }) => { if (o.retryTimeout === false) h.once.push(o.timeoutMs); h.sent.cmd.push({ prompt, model, maxTokens: o.maxTokens, temperature: o.temperature, timeoutMs: o.timeoutMs }); return h.reply(prompt); } }) }));
vi.mock('@bridge', () => ({ api: {
  fetchRelevantNodes: (payload: unknown) => h.handlers.get('fetch-relevant-nodes')!({}, payload),
  generateText: async (prompt: string, model: string, timeoutMs: unknown, temperature: unknown, o: { maxTokens?: number }) => { h.sent.app.push({ prompt, model, maxTokens: o.maxTokens, temperature, timeoutMs }); return { text: h.reply(prompt) }; },
} }));
vi.mock('../../src/renderer/hooks/useDebateStore/store', () => ({ useDebateStore: { getState: () => h.debate, setState: () => {} } }));
vi.mock('../../src/renderer/hooks/useTaxonomyStore', () => ({ useTaxonomyStore: { getState: () => h.state }, backendForModelWithFallback: (model: string) => (model.startsWith('gemini') ? 'gemini' : 'claude') }));

const CAMPS = { accelerationist: 'acc', safetyist: 'saf', skeptic: 'skp' } as const;
const DRAFT = ['# First', 'The plan reviews every model before release.', '# Second', 'The plan keeps a public record of each review.', '# Third', 'The plan lets the developer appeal a refusal.'].join('\n\n');
const MODEL = 'claude-sonnet-5-6';
/** Stands for the command's --out folder in its options. */
const OUT = '<out>';

/** A taxonomy of a few nodes per camp, with the embeddings the fake model would give them. */
function writeTaxonomy(): Record<string, unknown> {
  const dir = h.path.join(h.root, 'taxonomy', 'Origin');
  h.fs.mkdirSync(dir, { recursive: true });
  const embeddings: Record<string, { vector: number[] }> = {};
  const node = (id: string, category: string, words: string) => {
    embeddings[id] = { vector: h.vector(words) };
    return { id, category, label: words, description: `About ${words}.`, parent_id: null, children: [] };
  };
  const files: Record<string, unknown> = Object.fromEntries(Object.entries(CAMPS).map(([camp, prefix]) => [camp, {
    nodes: ['Beliefs', 'Desires', 'Intentions'].flatMap(category => ['review', 'release', 'record', 'appeal'].map((word, i) =>
      node(`${prefix}-${category.toLowerCase()}-00${i + 1}`, category, `${camp} ${category} on model ${word}`))),
  }]));
  files.situations = { nodes: [{ ...node('cc-001', 'Situations', 'a model is reviewed before release'), interpretations: {} }] };
  files.policy_actions = { policies: [{ id: 'pol-1', action: 'Review models before release', description: 'A review.' }] };
  for (const [name, value] of Object.entries(files)) h.fs.writeFileSync(h.path.join(dir, `${name}.json`), JSON.stringify(value));
  h.fs.writeFileSync(h.path.join(dir, 'embeddings.json'), JSON.stringify({ nodes: embeddings }));
  return files;
}

/** The whole draft through the app's store actions. */
async function runApp(files: Record<string, unknown>): Promise<{ agenda: string[]; look: () => Promise<void> }> {
  const { BUILTIN_AI_CONTEXT } = await import('../../../lib/topic/index');
  const { registerTaxonomyHandlers } = await import('../../src/main/ipc/taxonomyHandlers');
  const { createDraftRunSlice } = await import('../../src/renderer/hooks/useDebateStore/slices/draftRunSlice');
  const { splitDraft } = await import('@lib/debate/draftTest/parts');
  const { initialAgenda } = await import('@lib/debate/draftTest/agenda');
  const { POV_KEYS } = await import('@lib/debate/types');
  registerTaxonomyHandlers(BUILTIN_AI_CONTEXT);
  // Running the command resets the modules, and with them the topic the test setup bound.
  (await import('../../src/renderer/topic/documentTopic')).bindDocumentTopic(BUILTIN_AI_CONTEXT);
  const { accelerationist, safetyist, skeptic, situations, policy_actions } = files as Record<string, { policies?: unknown }>;
  Object.assign(h.state, { accelerationist, safetyist, skeptic, situations, policyRegistry: policy_actions.policies });

  const parts = splitDraft(DRAFT);
  h.debate = {
    activeDebate: { id: 'd1', title: 'T', use: 'test_draft', transcript: [], active_povers: [...POV_KEYS], topic: { original: 'q', final: 'q' }, draft_test: { parts, agenda: initialAgenda(parts), ai_companies: { run: 'claude', check: 'gemini' } } },
    debateModel: MODEL, debateTemperature: 0.3, communityReadOnly: false, debateWarnings: [], debateError: null,
  };
  const get = () => ({ ...h.debate, saveDebate: async () => {}, runUnderDebateLease: async (_caller: string, work: (lease: { isValid: () => boolean }) => Promise<void>) => work({ isValid: () => true }) });
  const slice = createDraftRunSlice((patch: object) => { Object.assign(h.debate, patch); }, get as never, {} as never);
  await slice.debateDraftAgenda();
  expect(h.debate.debateError).toBeNull();
  const { agenda } = (h.debate.activeDebate as { draft_test: { agenda: string[] } }).draft_test;
  /** The first look, on the draft as it was before the run. */
  const look = async (): Promise<void> => {
    Object.assign(h.debate, { activeDebate: { ...(h.debate.activeDebate as object), transcript: [], draft_test: { parts: splitDraft(DRAFT), agenda: initialAgenda(splitDraft(DRAFT)) } } });
    await slice.lookAtDraft();
    expect(h.debate.debateError).toBeNull();
  };
  return { agenda, look };
}

/** What the app kept of its calls (t/3990). */
const kept = async (): Promise<{ step: string; model: string; prompt: string; answer?: string }[]> => {
  const { draftCallPrompt } = await import('@lib/debate/draftTest/callLog');
  const log = (h.debate.activeDebate as { diagnostics: Parameters<typeof draftCallPrompt>[0] }).diagnostics;
  return log.draft_calls!.map(c => ({ step: c.step, model: c.model, prompt: draftCallPrompt(log, c), answer: c.answer }));
};

/** Every call in every calls.json the command wrote. */
const written = (dir: string): { step: string; answer?: string }[] => h.fs.readdirSync(dir, { recursive: true, encoding: 'utf8' })
  .filter(name => name.endsWith('calls.json'))
  .flatMap(name => JSON.parse(h.fs.readFileSync(h.path.join(dir, name), 'utf8')).draft_calls);

/** The same parts through the command, one run each, later ones given the earlier parts' saved lists. */
async function runCommand(runs: string[][]): Promise<void> {
  const draftFile = h.path.join(h.root, 'draft.md');
  const out = h.path.join(h.root, 'out');
  h.fs.writeFileSync(draftFile, DRAFT);
  const log = vi.spyOn(console, 'log');
  const argv = process.argv;
  try {
    for (const options of runs) {
      process.argv = ['node', 'run.ts', '--draft', draftFile, '--out', out, '--model', MODEL, ...options.map(o => (o === OUT ? out : o))];
      log.mockClear();
      vi.resetModules(); // run.ts runs on import
      await import('../../../lib/debate/draftTest/run');
      await vi.waitFor(() => { expect(log.mock.calls.some(c => String(c[0]).startsWith('spent so far'))).toBe(true); }, { timeout: 60_000, interval: 50 });
    }
  } finally {
    process.argv = argv;
    log.mockRestore();
  }
}

afterAll(() => {
  if (h.previousRoot === undefined) delete process.env.AI_TRIAD_DATA_ROOT;
  else process.env.AI_TRIAD_DATA_ROOT = h.previousRoot;
  h.fs.rmSync(h.root, { recursive: true, force: true });
});

describe('Test my draft: the app and the command (t/3932)', () => {
  it.each([false, true])('send the same prompts, models, reply limits and temperature for a whole draft and its first look (wording %s)', { timeout: 120_000 }, async wording => {
    h.wording.on = wording;
    h.sent.app.length = 0;
    h.sent.cmd.length = 0;
    h.once.length = 0;
    h.fs.rmSync(h.path.join(h.root, 'out'), { recursive: true, force: true });
    const files = writeTaxonomy();
    const { agenda, look } = await runApp(files);
    const reader = h.sent.app.map(c => c.model).find(m => m !== MODEL)!;
    await runCommand(agenda.map((id, i) => ['--ids', id, '--match', 'part', '--check-model', reader, ...(i > 0 ? ['--earlier', OUT] : [])]));

    // The run is the whole thing: every part, every kind of call, a second reader of another company, ideas given.
    const has = (text: string) => h.sent.app.filter(c => c.prompt.includes(text)).length;
    expect(agenda).toHaveLength(3);
    expect(reader).toBeDefined();
    for (const marker of ['LATER ROUND', '"draft_words"', '"supported": true or false', 'THE SAME PROBLEM TWICE', 'WHAT EACH PROBLEM DOES TO ITS PART', 'YOUR REASONS', '=== TAXONOMY CONTEXT ===']) expect(has(marker)).toBeGreaterThan(0);
    // The last part's list is over the limit and cut to it; 20 earlier lines, 18 sent.
    const blocks = h.sent.app.map(c => /=== EARLIER PARTS ===\n([\s\S]*?)\n=== END EARLIER PARTS ===/.exec(c.prompt)?.[1].split('\n').length ?? 0);
    expect(Math.max(...blocks)).toBe(18);
    expect(blocks).toContain(9); // the first part's list, two of its problems joined (t/4009)

    expect(h.sent.cmd).toHaveLength(h.sent.app.length);
    h.sent.app.forEach((call, i) => expect(h.sent.cmd[i], `call ${i + 1} of ${h.sent.app.length}`).toEqual(call));
    // Not the dialog's value, and never left out (t/3936).
    expect(new Set(h.sent.app.map(c => c.temperature))).toEqual(new Set([DEFAULT_TEMPERATURE]));
    // The second reading's longer limit (t/3974), compared call by call above.
    expect(new Set(h.sent.app.map(c => c.timeoutMs))).toEqual(new Set([undefined, 300_000]));
    // The command's adapter re-sends a timed-out call unless told not to: told so for the second readings alone.
    expect(h.once).toEqual(h.sent.cmd.filter(c => c.timeoutMs === 300_000).map(() => 300_000));

    // Both keep every call of the parts, each under the model it went to (t/3990).
    const app = await kept();
    expect(app.map(c => [c.prompt, c.model])).toEqual(h.sent.app.map(c => [c.prompt, c.model]));
    expect(app.every(c => c.answer === h.reply(c.prompt))).toBe(true);
    expect(app.filter(c => c.step === 'check').every(c => c.model === reader)).toBe(true);
    const out = h.path.join(h.root, 'out');
    expect(new Set(app.map(c => c.step))).toEqual(new Set(['turn', 'summary', 'check', 'join', 'mark', 'why', ...(wording ? ['wording'] : [])]));
    expect(written(out).map(c => c.step).sort()).toEqual(app.map(c => c.step).sort());

    h.sent.app.length = 0;
    h.sent.cmd.length = 0;
    await look();
    await runCommand([['--first-look']]);
    expect(h.sent.app.length).toBeGreaterThan(0);
    expect(h.sent.cmd).toEqual(h.sent.app);
    for (const calls of [await kept(), written(out)]) {
      const first = calls.filter(c => c.step === 'first_look');
      expect(first).toHaveLength(h.sent.app.length);
      expect(first.every(c => c.answer !== undefined)).toBe(true);
    }
    expect(new Set(h.sent.app.map(c => c.temperature))).toEqual(new Set([DEFAULT_TEMPERATURE]));
  });
});
