// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2778 slice 4: the batch tools refuse another topic, a flag with no value and a pack that does not load, before touching a file;
// with neither the flag nor the env var they go on as before.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertBuiltinAiTopic, isBatchToolEntry, requireBuiltinAiTopic, topicPackOf, type BatchTool } from './batchToolTopic.js';
import { main as computeInterpretationDivergence } from './computeInterpretationDivergence.js';
import { main as assignWeights } from './assignWeights.js';
import { main as modulateEdgeWeights } from './modulateEdgeWeights.js';
import { main as relinkVocabulary } from './relinkVocabulary.js';
import { ActionableError } from './errors.js';
import { BUILTIN_AI_CONTEXT } from '../topic/browser.js';

const PACK_B = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'topic', '__fixtures__', 'two-pack', 'pack-b');
const TOOL: BatchTool = { goal: 'G', scope: 'S', location: 'L', nextSteps: ['N'] };
const caught = async (run: () => unknown): Promise<unknown> => { try { await run(); } catch (e) { return e; } return undefined; };

describe('topicPackOf', () => {
  it('takes the flag, in either form, over the env var; the env var alone; or nothing', () => {
    expect(topicPackOf(['--dry-run', '--topic-pack', 'a'], { AI_TRIAD_TOPIC_PACK: 'e' }, TOOL)).toBe('a');
    expect(topicPackOf(['--topic-pack=b', '--dry-run'], {}, TOOL)).toBe('b');
    expect(topicPackOf(['--dry-run'], { AI_TRIAD_TOPIC_PACK: 'e' }, TOOL)).toBe('e');
    expect(topicPackOf(['--dry-run'], {}, TOOL)).toBeUndefined();
  });

  it.each([[['--topic-pack']], [['--topic-pack', '']], [['--topic-pack', '  ']], [['--topic-pack', '--dry-run']], [['--topic-pack=']]])(
    'refuses a flag with no value (%j), even when the env var is set', async (argv) => {
      const err = await caught(() => topicPackOf(argv, { AI_TRIAD_TOPIC_PACK: 'e' }, TOOL));
      expect(err).toBeInstanceOf(ActionableError);
      expect(err).toMatchObject({ goal: 'G', location: 'L', problem: '--topic-pack has no pack directory', nextSteps: ['Leave --topic-pack out to run the built-in AI topic, the only one this tool writes'] });
    });
});

describe('requireBuiltinAiTopic and assertBuiltinAiTopic', () => {
  it('returns the built-in topic when no pack is named', async () => {
    expect(await requireBuiltinAiTopic(TOOL, [], {})).toBe(BUILTIN_AI_CONTEXT);
    expect(await requireBuiltinAiTopic(TOOL, [], { AI_TRIAD_TOPIC_PACK: '' })).toBe(BUILTIN_AI_CONTEXT);
  });

  it('a pack that does not load stays an error, never the AI topic', async () => {
    expect(await caught(() => requireBuiltinAiTopic(TOOL, ['--topic-pack', path.join(PACK_B, 'nope')], {}))).toMatchObject({ code: 'topic_pack_not_found' });
  });

  it('refuses by topic id, not by camp keys', () => {
    expect(() => assertBuiltinAiTopic(BUILTIN_AI_CONTEXT, TOOL)).not.toThrow();
    expect(() => assertBuiltinAiTopic({ ...BUILTIN_AI_CONTEXT, id: 'ai-lookalike' }, TOOL)).toThrow("topic 'ai-lookalike' is not the built-in AI topic; S");
  });
});

describe('isBatchToolEntry', () => {
  it('is true for the tool\'s own file, with or without an extension, and false otherwise', () => {
    for (const f of ['tool.ts', 'tool.js', 'tool.mjs', 'tool']) expect(isBatchToolEntry('tool', path.join('lib', 'debate', f))).toBe(true);
    for (const f of ['tool.test.ts', 'mytool.ts', 'vitest.mjs']) expect(isBatchToolEntry('tool', path.join('lib', f))).toBe(false);
    expect(isBatchToolEntry('tool', undefined)).toBe(process.argv[1] !== undefined && isBatchToolEntry('tool', process.argv[1]));
  });
});

describe.each([
  ['assignWeights', assignWeights],
  ['modulateEdgeWeights', modulateEdgeWeights],
  ['relinkVocabulary', relinkVocabulary],
  ['computeInterpretationDivergence', computeInterpretationDivergence],
])('%s (t/2778)', (name, main) => {
  const savedArgv = process.argv;
  let tmp: string;
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'batch-topic-'));   // no .aitriad.json above it: getting past the topic check ends in resolveRepoRoot's error
    vi.spyOn(process, 'cwd').mockReturnValue(tmp);
    vi.stubEnv('AI_TRIAD_TOPIC_PACK', undefined);
  });
  afterEach(() => {
    process.argv = savedArgv;
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  const run = (...args: string[]) => { process.argv = ['node', `${name}.ts`, ...args]; return caught(main); };
  const refused = { location: `${name}.main`, problem: expect.stringMatching(new RegExp(`^topic '[^']+' is not the built-in AI topic; ${name} `)) };

  it('refuses another topic named by the flag, before reading anything, with an error naming itself', async () => {
    const err = await run('--topic-pack', PACK_B);
    expect(err).toBeInstanceOf(ActionableError);
    expect(err).toMatchObject(refused);
  });

  it('refuses another topic named by AI_TRIAD_TOPIC_PACK', async () => {
    vi.stubEnv('AI_TRIAD_TOPIC_PACK', PACK_B);
    expect(await run('--dry-run')).toMatchObject(refused);
  });

  it('refuses a flag with no value', async () => {
    expect(await run('--topic-pack')).toMatchObject({ location: `${name}.main`, problem: '--topic-pack has no pack directory' });
  });

  it('goes on as before with neither', async () => {
    expect(await run('--dry-run')).toMatchObject({ location: 'taxonomyLoader.resolveRepoRoot' });
  });
});
