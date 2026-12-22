// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2163 D2c part 1 (Platform Architect p/475#21, #23; ServerStorage p/52#238): which data root the boot readiness check validates.
 *
 *  - A DERIVED one-topic list (no SITE_TOPICS): the topic's root IS the legacy process root, so the check stays `validateDataRoot()`, byte for byte as today.
 *  - An EXPLICIT list: readiness is decided by the DEFAULT topic's own listed `dataRoot` and by nothing else, so a site whose list holds only non-AI packs,
 *    with an empty legacy `/data`, becomes ready. The check is ServerStorage's `validateTopicDataRoot(defaultTopic)` (same sentinels, wait budget and env knobs).
 *  - EXCEPTION: an explicit list whose default topic names a `repo` (github-api storage) keeps `validateDataRoot()`, because the process-wide github backend is
 *    the only backend there is and `validateTopicDataRoot` refuses a repo topic. That is right ONLY when the listed repo IS the process-wide one (GITHUB_REPO,
 *    compared case-insensitively, as GitHub does): then the legacy check validates the listed repo, no warning. When they DIFFER (or GITHUB_REPO is unset) the
 *    site would turn ready on the wrong repository and serve its data under the listed topic's id, so the check FAILS with an ActionableError naming both
 *    (Platform Architect p/475#27), until t/2161 gives a topic its own backend.
 *
 * The two validators are arguments, so this file imports no storage module.
 */

import path from 'node:path';
import { ActionableError } from '../../../lib/debate/errors.js';
import type { SiteTopic } from '../../../lib/topic/siteTopics.js';

export type BootDataRootCheck =
  | { kind: 'legacy'; reason: 'derived-list' | 'default-topic-repo' }
  | { kind: 'topic'; topic: SiteTopic };

export interface BootRegistryView { readonly derived: boolean; readonly defaultId: string; readonly list: { readonly topics: readonly SiteTopic[] } }

/** Which check the boot runs for this registry. Throws only when the default id is not in the list (the registry guarantees it is). */
export function chooseBootDataRootCheck(registry: BootRegistryView): BootDataRootCheck {
  if (registry.derived) return { kind: 'legacy', reason: 'derived-list' };
  const topic = registry.list.topics.find((t) => t.id === registry.defaultId);
  if (topic === undefined) { // unreachable: the registry parses the list with its default in it
    throw new ActionableError({
      goal: 'Check the default topic data root at boot', problem: 'the default topic id is not in the topic list',
      location: 'server/bootDataRootCheck.ts → chooseBootDataRootCheck', nextSteps: ['Check SITE_TOPICS: its default must be one of its topics'],
    });
  }
  if (topic.repo !== undefined) return { kind: 'legacy', reason: 'default-topic-repo' };
  return { kind: 'topic', topic };
}

export interface BootDataRootDeps {
  validateLegacy: () => Promise<void>;
  validateTopic: (topic: SiteTopic) => Promise<void>;
  /** The process-wide repository (GITHUB_REPO), compared with a default topic's listed `repo`. */
  processRepo: string | undefined;
  /** The process data root (`getDataRoot()`): where every request for the DEFAULT topic is read from (topicContextResolver). */
  processDataRoot: string;
}

/** Two `owner/name` repository names are the same repository (GitHub compares them without case). Unset or blank is never the same. */
function sameRepo(a: string | undefined, b: string | undefined): boolean {
  const norm = (x: string | undefined): string => (x ?? '').trim().toLowerCase();
  return norm(a) !== '' && norm(a) === norm(b);
}

/** Two data roots are the same directory: resolved, separators unified, no trailing separator, case folded where the file system folds it. */
function sameRoot(a: string, b: string): boolean {
  const norm = (x: string): string => { const r = path.resolve(x).split(path.sep).join('/').replace(/\/+$/, ''); return process.platform === 'linux' ? r : r.toLowerCase(); };
  return norm(a) === norm(b);
}

/** The boot validation, run once; resolves when the chosen check passes and rejects with its error. */
export function runBootDataRootCheck(registry: BootRegistryView, deps: BootDataRootDeps): Promise<void> {
  const choice = chooseBootDataRootCheck(registry);
  if (choice.kind === 'topic') {
    // t/2824: the default topic is SERVED from the process data root, so the list must name that same directory or the site turns ready on one and serves the other.
    if (!sameRoot(choice.topic.dataRoot, deps.processDataRoot)) {
      return Promise.reject(new ActionableError({
        goal: 'Check the default topic data root at boot',
        problem: `the default topic '${choice.topic.id}' lists dataRoot '${choice.topic.dataRoot}' but the process data root (AI_TRIAD_DATA_ROOT) is '${deps.processDataRoot}'; the site would serve the process data root under the listed topic's id`,
        location: 'server/bootDataRootCheck.ts → runBootDataRootCheck',
        nextSteps: ['Make the dataRoot of the default topic the same directory as the process data root (AI_TRIAD_DATA_ROOT)', 'Or make another topic the default'],
      }));
    }
    return deps.validateTopic(choice.topic);
  }
  if (choice.reason === 'default-topic-repo') {
    const listed = registry.list.topics.find((x) => x.id === registry.defaultId)?.repo;
    if (!sameRepo(listed, deps.processRepo)) {
      return Promise.reject(new ActionableError({
        goal: 'Check the default topic data root at boot',
        problem: `the default topic lists repo '${listed}' but the process-wide repository (GITHUB_REPO) is '${deps.processRepo ?? 'not set'}'; the site would serve the process-wide repository under the listed topic`,
        location: 'server/bootDataRootCheck.ts → runBootDataRootCheck',
        nextSteps: ['Make the repo of the default topic the same as GITHUB_REPO', 'Or wait for per-topic github-api storage (t/2161, t/2173)'],
      }));
    }
  }
  return deps.validateLegacy();
}
