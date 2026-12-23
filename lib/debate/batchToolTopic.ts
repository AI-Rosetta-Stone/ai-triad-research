// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * The topic of a batch tool that reads and writes only the built-in AI topic's files (t/2778; PA rulings t/2778#9 and #68, Debate Engine p/396#203).
 *
 * The tools take `--topic-pack <dir>`, else AI_TRIAD_TOPIC_PACK, as the other command lines do, and refuse any other topic BEFORE reading or
 * writing a file. With neither set the run is the built-in AI topic, as before. A flag with no value and a pack that does not load are errors:
 * neither ever starts the AI topic by accident.
 */
import path from 'node:path';
import { ActionableError } from './errors.js';
import { selectTopic } from './topicSelect.js';
import { BUILTIN_AI_CONTEXT, type TopicContext } from '../topic/browser.js';
import type { CampSlice } from './campSlice.js';

const FLAG = '--topic-pack';

/** One batch tool, as its refusal names it. */
export interface BatchTool {
  goal: string;
  /** What the tool touches, for the refusal's problem line. */
  scope: string;
  location: string;
  nextSteps: string[];
}

/** Refuse a topic that is not the built-in AI one. */
export function assertBuiltinAiTopic(topic: Pick<CampSlice, 'id'>, tool: BatchTool): void {
  if (topic.id === BUILTIN_AI_CONTEXT.id) return;
  throw new ActionableError({
    goal: tool.goal,
    problem: `topic '${topic.id}' is not the built-in AI topic; ${tool.scope}`,
    location: tool.location,
    nextSteps: tool.nextSteps,
  });
}

/** The pack directory the run names: the flag (`--topic-pack <dir>` or `--topic-pack=<dir>`), else AI_TRIAD_TOPIC_PACK; undefined when neither is set. */
export function topicPackOf(argv: readonly string[], env: Readonly<Record<string, string | undefined>>, tool: BatchTool): string | undefined {
  const at = argv.findIndex(a => a === FLAG || a.startsWith(`${FLAG}=`));
  if (at < 0) return env.AI_TRIAD_TOPIC_PACK;
  const value = argv[at] === FLAG ? argv[at + 1] : argv[at].slice(FLAG.length + 1);
  if (value === undefined || value.trim() === '' || value.startsWith('--')) {
    throw new ActionableError({
      goal: tool.goal,
      problem: `${FLAG} has no pack directory`,
      location: tool.location,
      nextSteps: [`Leave ${FLAG} out to run the built-in AI topic, the only one this tool writes`],
    });
  }
  return value;
}

/** The run's topic, which is the built-in AI one or the run stops. Call it before the tool reads or writes anything. */
export async function requireBuiltinAiTopic(
  tool: BatchTool,
  argv: readonly string[] = process.argv.slice(2),
  env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<TopicContext> {
  const { ctx } = await selectTopic(topicPackOf(argv, env, tool), process.cwd());
  assertBuiltinAiTopic(ctx, tool);
  return ctx;
}

/** Whether node was started on this tool, by file name with or without its extension, so that importing it runs nothing. */
export function isBatchToolEntry(name: string, argv1: string | undefined = process.argv[1]): boolean {
  return argv1 !== undefined && path.basename(argv1).replace(/\.[cm]?[jt]s$/, '') === name;
}
