// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// The folders the served topic reads (t/3121; servedTopic.ts makes the choice). The AI topic keeps the configured folder and lets the user switch
// between its siblings; a pack has the one folder its manifest names; a refused topic has none. No Electron import: unit-testable.

import fs from 'fs';
import path from 'path';
import { ActionableError } from '../../../lib/debate/errors.js';
import type { TopicContext } from '../../../lib/topic/context.js';
import { assertTopicServed, servedTopic } from './servedTopic.js';

export interface TopicFolderDeps {
  /** The configured taxonomy folder, absolute (.aitriad.json taxonomy_dir under the data root). */
  configuredDir: () => string;
  assertSafeId: (id: string, what: string) => void;
}

export function createTopicFolders({ configuredDir, assertSafeId }: TopicFolderDeps) {
  const base = path.dirname(configuredDir());
  let active = configuredDir();

  /** The served pack's own taxonomy folder, or null for the AI topic. Throws when the topic is refused. */
  function packDir(): string | null {
    assertTopicServed();
    const { kind, ctx } = servedTopic();
    return kind === 'pack' ? ctx.resolve(ctx.taxonomyDir) : null;
  }

  return {
    /** The folder the app is working in: every taxonomy read and write takes it from here. */
    taxonomyDir: (): string => packDir() ?? active,
    /** The topic's taxonomy folder whatever the user has switched to. */
    servedDir: (): string => packDir() ?? configuredDir(),
    list(): string[] {
      const own = packDir();
      if (own) return [path.basename(own)]; // a pack's parent folder is the pack root, not a list of taxonomies
      if (!fs.existsSync(base)) return [];
      return fs.readdirSync(base, { withFileTypes: true }).filter(d => d.isDirectory() && d.name !== 'schemas').map(d => d.name);
    },
    setActive(dirName: string): void {
      assertSafeId(dirName, 'taxonomy directory name');
      const own = packDir();
      const newDir = own ?? path.join(base, dirName);
      if (own ? dirName !== path.basename(own) : !fs.existsSync(newDir)) {
        throw new ActionableError({
          goal: 'Load taxonomy directory',
          problem: own ? `This topic has one taxonomy folder ('${path.basename(own)}'), not '${dirName}'` : `Taxonomy directory not found: ${dirName}`,
          location: 'main/topicFolders.ts → setActive',
          nextSteps: own ? ["Stay on the topic's own folder"] : [
            `Verify that the directory "${dirName}" exists under ${base}`,
            'Run getTaxonomyDirs() to list available taxonomy directories',
            'Check .aitriad.json data_root points to the correct data location',
          ],
        });
      }
      if (!own) active = newDir;
    },
  };
}

/** A pack never takes sources_root from .aitriad.json: that lists the AI topic's documents. */
export function packSourcesDir(ctx: TopicContext, projectRoot: string): string | null {
  const env = process.env.AI_TRIAD_SOURCES_ROOT;
  if (env) {
    const resolved = path.resolve(projectRoot, env);
    if (fs.existsSync(resolved)) {
      console.warn(`WARN topicFolders: topic '${ctx.id}' reads sources from AI_TRIAD_SOURCES_ROOT (${resolved}), not from its pack`);
      return resolved;
    }
    console.warn(`WARN topicFolders: AI_TRIAD_SOURCES_ROOT (${resolved}) does not exist; topic '${ctx.id}' reads its pack's sources`);
  }
  const own = ctx.resolve('sources');
  return fs.existsSync(own) ? own : null;
}
