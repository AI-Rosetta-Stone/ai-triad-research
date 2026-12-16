// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2163 D2c part 1 (Platform Architect p/475#21, #23; ServerStorage p/52#238): which data root the boot readiness check validates.
 *
 *  - A DERIVED one-topic list (no SITE_TOPICS): the topic's root IS the legacy process root, so the check stays `validateDataRoot()`, byte for byte as today.
 *  - An EXPLICIT list: readiness is decided by the DEFAULT topic's own listed `dataRoot` and by nothing else, so a site whose list holds only non-AI packs,
 *    with an empty legacy `/data`, becomes ready. The check is ServerStorage's `validateTopicDataRoot(defaultTopic)` (same sentinels, wait budget and env knobs).
 *  - EXCEPTION: an explicit list whose default topic names a `repo` (github-api storage) keeps `validateDataRoot()`: the process-wide github backend is the
 *    only backend there is, and `validateTopicDataRoot` refuses a repo topic. CAVEAT, logged once: the listed repo is NOT what is validated, the process-wide
 *    GITHUB_REPO is. That gap closes with t/2161.
 *
 * The two validators are arguments, so this file imports no storage module.
 */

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
  warn: (message: string) => void;
}

/** The boot validation, run once; resolves when the chosen check passes and rejects with its error. */
export function runBootDataRootCheck(registry: BootRegistryView, deps: BootDataRootDeps): Promise<void> {
  const choice = chooseBootDataRootCheck(registry);
  if (choice.kind === 'topic') return deps.validateTopic(choice.topic);
  if (choice.reason === 'default-topic-repo') {
    deps.warn('Boot data root check: the default topic names a repo, so the process-wide data root and GITHUB_REPO are validated, not the listed repo (t/2161 closes this gap)');
  }
  return deps.validateLegacy();
}
