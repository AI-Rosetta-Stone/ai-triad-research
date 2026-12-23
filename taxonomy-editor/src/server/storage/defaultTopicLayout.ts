// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2875 (ADR-0004 condition 6): where the DEFAULT topic's files are, taken from its MANIFEST instead of the legacy data config, so a pack that is not the AI pack can be a
 * site's default topic. The process-wide `fileIO` (the default topic's reader) asks this slot for the layout; a non-default topic never does (it reads through its own context).
 *
 * MODULE-LEVEL TOPIC STATE, allowed ONLY under the existing default-topic exception (t/1951#25: the default topic is still the process-wide topic; ADR-0004 rule 6 otherwise
 * forbids module-level topic state). The slot is NOT set once at boot: the topic context resolver hands it the default topic's context on EVERY successful
 * `forTopic(defaultId)` (the manifest is re-read every 60 s, set-root can move the data root on a local site, and the manifest may be unreadable at boot).
 *
 * Three states:
 *   - never required (desktop, tests, no registry): `defaultTopicLayout()` is null and fileIO resolves exactly as before, from the legacy data config;
 *   - required (`requireDefaultTopicLayout()`: a server with a registry) and no context yet: a read is REFUSED (503 `default_topic_layout_unset`), never answered from the
 *     legacy config (the Tech Lead's condition 3: a site must not serve the AI paths for a pack that has not been read);
 *   - required and set: the layout of the latest context.
 *
 * Only the layout (relative names) is used, and the ROOT stays the live `getDataRoot()`. The slot answers ONLY for the root its context was read for (`packRoot` against the live root): after
 * `POST /api/data/set-root` (local sites) the old root's layout is not applied under the new root; the slot is unset (refused when required) until the resolver reads the default context for the new root.
 */

import path from 'path';
import { ActionableError } from '../../../../lib/debate/errors.js';
import { getDataRoot } from '../config.js';
import { log } from '../logger.js';
import type { TopicContext } from '../../../../lib/topic/context.js';

export const DEFAULT_TOPIC_LAYOUT_UNSET = 'default_topic_layout_unset';

let required = false;
let latest: TopicContext | null = null;

/** Boot (server.ts, a server with a registry): from now on a default-topic read with no context is refused instead of answered from the legacy config. */
export function requireDefaultTopicLayout(): void { required = true; }

/** The resolver's hand-off: called with the default topic's context on every successful `forTopic(defaultId)`. */
export function setDefaultTopicLayout(ctx: TopicContext): void { latest = ctx; }

/** The default topic's context, or null when the legacy resolution applies. Throws a 503 ActionableError when a context is required and none has been set. */
export function defaultTopicLayout(): TopicContext | null {
  if (latest !== null && sameRoot(latest.packRoot, getDataRoot())) return latest;
  if (!required) return null; // never required, or a context for an older root with nothing required: the legacy resolution
  throw new ActionableError({
    goal: 'Find the default topic\'s files', problem: 'the default topic\'s manifest has not been read yet', location: 'server/storage/defaultTopicLayout.ts',
    nextSteps: ['Retry in a moment; the topic context is read at start-up and on the first request'], code: DEFAULT_TOPIC_LAYOUT_UNSET, httpStatus: 503,
  });
}

/** The context answers only for the root it was read for (set-root moves the live root under a running local site): `packRoot` against the live `getDataRoot()`, separators and case as the OS folds them. */
function sameRoot(a: string, b: string): boolean {
  const norm = (x: string): string => { const r = path.resolve(x).split(path.sep).join('/').replace(/\/+$/, ''); return process.platform === 'linux' ? r : r.toLowerCase(); };
  return norm(a) === norm(b);
}

const OUTSIDE_DIR_WARN_INTERVAL_MS = 60_000;
const lastOutsideDirWarnAt = new Map<string, number>(); // taxonomyDir|fileName -> ms of the last WARN

/** Test hook: back to the never-required state. */
export function resetDefaultTopicLayoutForTests(): void { required = false; latest = null; lastOutsideDirWarnAt.clear(); }

/** A file of the taxonomy directory, as the name RELATIVE to it (the context's own join is `<packRoot>/<taxonomyDir>/<name>`). */
function inTaxonomyDir(layout: TopicContext, full: string): string {
  const prefix = `${layout.resolve(layout.taxonomyDir)}/`;
  if (full.startsWith(prefix)) return full.slice(prefix.length);
  // t/2875 (TL p/16#1572): a file outside the taxonomy directory is read by its basename under it; never silent.
  const name = path.posix.basename(full);
  const key = `${layout.taxonomyDir}|${name}`, now = Date.now(), last = lastOutsideDirWarnAt.get(key);
  if (last !== undefined && now - last < OUTSIDE_DIR_WARN_INTERVAL_MS) return name; // throttled: one WARN per file per minute (it fires on every resolution)
  lastOutsideDirWarnAt.set(key, now);
  log.server.warn({ cause: 'taxonomy-file-outside-dir', topicTaxonomyDir: layout.taxonomyDir, fileName: name }, 'Default topic layout: a manifest file lies outside the taxonomy directory; its basename is used under the directory');
  return name;
}

/**
 * `fileIO.resolveTaxonomyFilePath`: the file of a camp (`pov` is its KEY) or of the situations layer, under `taxDir` (the live taxonomy directory). `situations` is the manifest's file, else its
 * fallback when only that exists. The fallback's own stem (`cross-cutting` for the AI pack) still names that file directly, as before. Any other name is the context's `camp_unknown` refusal.
 * With no layout (null) this is the legacy resolution: `<pov>.json`, `situations.json` else `cross-cutting.json`.
 */
export async function taxonomyFilePath(layout: TopicContext | null, taxDir: string, pov: string, exists: (p: string) => Promise<boolean>): Promise<string> {
  const situations = layout ? inTaxonomyDir(layout, layout.situationsFile()) : 'situations.json';
  const fallbackFull = layout?.situationsFallbackFile();
  const fallback = layout === null ? 'cross-cutting.json' : (fallbackFull === undefined ? undefined : inTaxonomyDir(layout, fallbackFull));
  if (pov === 'situations') {
    const sitPath = path.join(taxDir, situations);
    if (await exists(sitPath)) return sitPath;
    const ccPath = fallback === undefined ? undefined : path.join(taxDir, fallback);
    return ccPath !== undefined && await exists(ccPath) ? ccPath : sitPath;
  }
  if (layout === null) return path.join(taxDir, `${pov}.json`);
  if (fallback !== undefined && pov === fallback.replace(/\.json$/, '')) return path.join(taxDir, fallback);
  return path.join(taxDir, inTaxonomyDir(layout, layout.taxonomyFile(campKeyOf(layout, pov)))); // a camp KEY or file stem; a stranger is `camp_unknown`
}

/**
 * A camp's key: `pov` itself when it is a key, else the key of the camp whose file STEM is `pov` (some callers pass `camp.fileStem`). A name that is one camp's key AND another camp's stem is
 * REFUSED (`camp_name_ambiguous`), never guessed. A camp whose key equals its own stem (the AI pack) is not ambiguous. Anything else is returned as given, so the context refuses it.
 */
function campKeyOf(layout: TopicContext, pov: string): string {
  const byKey = layout.camps.find((c) => c.key === pov);
  const byOtherStem = layout.camps.filter((c) => c.fileStem === pov && c !== byKey);
  if ((byKey !== undefined && byOtherStem.length > 0) || byOtherStem.length > 1) {
    throw new ActionableError({
      goal: 'Find the taxonomy file of a camp', problem: `"${pov.slice(0, 40)}" is the key of one camp and the file stem of another (or of two)`, location: 'server/storage/defaultTopicLayout.ts → campKeyOf',
      nextSteps: ['Rename a camp key or a camp file in the topic manifest so a key never equals the file stem of another camp'], code: 'camp_name_ambiguous', httpStatus: 400,
    });
  }
  return byKey !== undefined ? pov : (byOtherStem[0]?.key ?? pov);
}

/** `policy_actions.json` of the default topic: the file the manifest names (`policyActionsFile`), else, with no layout, the legacy `<taxDir>/policy_actions.json`. Undefined: the topic has no policy module. */
export function policyActionsPath(layout: TopicContext | null, taxDir: string): string | undefined {
  if (layout === null) return path.join(taxDir, 'policy_actions.json');
  const full = layout.policyActionsFile();
  return full === undefined ? undefined : path.join(taxDir, inTaxonomyDir(layout, full));
}
