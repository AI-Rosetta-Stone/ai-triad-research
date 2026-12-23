/**
 * Which topic a command-line or MCP debate runs under (t/2813, 3 A / A7.4).
 *
 * Without a `topicPack` the run is the built-in AI topic, exactly as before (BUILTIN_AI_CONTEXT, camps in declared order). With one, the pack's own
 * topic.json is read through lib/topic's loader and the run takes that context's taxonomy, domain phrase and camp keys. A pack that is missing, unreadable
 * or invalid is refused with an actionable error; it never falls back to the AI topic silently.
 */
import fs from 'node:fs';
import path from 'node:path';
import { ActionableError } from './errors.js';
import { loadTaxonomyIn, loadTaxonomyFor, type TopicTaxonomy } from './taxonomyLoader.js';
import { BUILTIN_AI_CONTEXT } from '../topic/browser.js';
import { createFsTopicReader } from '../topic/reader.js';
import { createTopicLoader, TOPIC_MANIFEST_FILE } from '../topic/loader.js';
import type { TopicContext } from '../topic/context.js';
import { resolvePackPersonas } from './personaResolverNode.js';
import type { ResolvedPersonaSet } from './personaResolver.js';

export interface SelectedTopic {
  ctx: TopicContext;
  /** `ctx.domainPhrase` for `DebateConfig.domainPhrase`; undefined for the built-in topic so its prompts and parity output stay byte for byte. */
  domainPhrase: string | undefined;
  /** The camps seated when the config names none, in the manifest's declared order. */
  defaultSeats: string[];
  /** The pack's resolved personas (t/2880) for a topic that is not the built-in AI one; undefined for the built-in topic, whose souls come from the code table and the host's resolver. */
  personas: ResolvedPersonaSet | undefined;
}

/** Resolve the topic context for a run. `packDir` is a directory holding topic.json (relative paths resolve against `baseDir`). */
export async function selectTopic(
  packDir: string | undefined,
  baseDir: string,
  warn: (level: 'warn' | 'error', message: string) => void = (level, message) => console.error(`[${level.toUpperCase()}] ${message}`),
): Promise<SelectedTopic> {
  if (packDir === undefined || packDir.trim() === '') {
    return { ctx: BUILTIN_AI_CONTEXT, domainPhrase: undefined, defaultSeats: [...BUILTIN_AI_CONTEXT.campKeys], personas: undefined };
  }
  const root = path.resolve(baseDir, packDir);
  if (!fs.existsSync(path.join(root, TOPIC_MANIFEST_FILE))) {
    throw new ActionableError({
      goal: 'Select the topic pack for this debate',
      problem: `"${root}" has no ${TOPIC_MANIFEST_FILE}`,
      location: 'lib/debate/topicSelect.ts selectTopic',
      nextSteps: [
        'Point "topicPack" at the pack directory that holds topic.json.',
        'Remove "topicPack" to run the built-in AI topic.',
      ],
      code: 'topic_pack_not_found',
    });
  }
  // No fallback manifest: a pack the run was pointed at must load, or the run stops (it is never swapped for the AI topic).
  const loader = createTopicLoader(createFsTopicReader(root), { packRoot: root, warn });
  const ctx = await loader.load();
  // t/2880: the pack's personas are resolved once here, from the pack the run was pointed at; a missing or invalid persona file refuses the run (no AI fallback for another topic).
  const personas = resolvePackPersonas(ctx, (line) => warn('warn', line));
  return { ctx, domainPhrase: ctx.domainPhrase, defaultSeats: [...ctx.campKeys], personas };
}

/** The seats a run uses: the config's explicit list when it names any (kept as given), else the topic's camps in declared order. Unknown camps are refused. */
export function resolveSeats(explicit: readonly string[] | undefined, topic: SelectedTopic): string[] {
  if (explicit === undefined) return topic.defaultSeats;
  if (explicit.length < 1) {
    throw new ActionableError({
      goal: 'Validate debate configuration',
      problem: 'At least 1 debater required, but none specified',
      location: 'lib/debate/topicSelect.ts resolveSeats',
      nextSteps: ['Add at least 1 entry to the "activePovers" array in your config', `Valid debaters: ${topic.ctx.campKeys.join(', ')}`],
    });
  }
  for (const seat of explicit) {
    if (!topic.ctx.campKeys.includes(seat)) {
      throw new ActionableError({
        goal: 'Validate debate configuration',
        problem: `Unknown debater: ${seat} (not a camp of topic "${topic.ctx.id}")`,
        location: 'lib/debate/topicSelect.ts resolveSeats',
        nextSteps: [`Replace '${seat}' with one of: ${topic.ctx.campKeys.join(', ')}`, 'Check the "activePovers" array in your config for typos'],
      });
    }
  }
  return [...explicit];
}

/** The selected topic's taxonomy: the built-in AI topic through the process data root as before, a pack from its own folder. */
export function loadSelectedTaxonomy(topic: SelectedTopic, repoRoot: string): TopicTaxonomy {
  return topic.ctx === BUILTIN_AI_CONTEXT ? loadTaxonomyIn(BUILTIN_AI_CONTEXT, repoRoot) : loadTaxonomyFor(topic.ctx);
}
