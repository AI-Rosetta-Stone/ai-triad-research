// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// The registries the desktop glossary links to (t/1622, HLD t1616 §4-§5): search sources for
// searchLinkTargets (Shared Lib's file-backed sources) and the SYNCHRONOUS card lookups Debate Engine's
// resolveLinkCard reads. Both read the live files under the active taxonomy dir and the data root's
// dictionary dir, fresh on every call: a registry entry created by "also add" is visible at once, and no
// main-process cache needs resetting. No Electron import, so it is unit-testable.

import path from 'path';
import { folderFiles } from './packDataFiles.js';

import { getGlobalRecorder } from '../../../lib/flight-recorder/index.js';
import { makeLineageLookup, type LinkRegistries, type RegistryRecord } from '../../../lib/debate/glossaryLinks.js';
import { DictionaryLoader } from '../../../lib/dictionary/loader.js';
import { fileLinkSources, type LinkPaths, type LinkRegistrySources } from '../../../lib/linkTargets/index.js';

export interface LinkDirs {
  /** Holds entities.json, organizations.json and lineage_categories.json (the active taxonomy dir). */
  taxonomyDir: string;
  /** Holds standardized/, colloquial/, schema/ and coinage_log.md (<data root>/dictionary). */
  dictionaryDir: string;
}

export function linkSources(dirs: LinkDirs): LinkRegistrySources {
  return fileLinkSources(dirs);
}

/** The absolute files Shared Lib's registry writers touch. `dataRoot` holds the shared lock file. */
export function linkPathsOf(dirs: LinkDirs, dataRoot: string): LinkPaths {
  return {
    entitiesFile: path.join(dirs.taxonomyDir, 'entities.json'),
    organizationsFile: path.join(dirs.taxonomyDir, 'organizations.json'),
    lineageFile: path.join(dirs.taxonomyDir, 'lineage_categories.json'),
    dictionaryStandardizedDir: path.join(dirs.dictionaryDir, 'standardized'),
    coinageLogFile: path.join(dirs.dictionaryDir, 'coinage_log.md'),
    lockFile: path.join(dataRoot, '.link-registry.lock'),
  };
}

function readJson<T>(file: string): T {
  return JSON.parse(folderFiles(path.dirname(file)).read(file).toString('utf-8').replace(/^﻿/, '')) as T;
}

/** Wraps one registry's read so a failure leaves that kind absent (its links resolve found:false with a WARN) and the others intact. */
function guarded<T>(kind: string, read: () => T): T | undefined {
  try {
    return read();
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'linkRegistries', level: 'warn',
      message: `the ${kind} registry could not be read; links to it resolve without a card`,
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    return undefined;
  }
}

/**
 * Synchronous lookups over the registries on disk, read once now. A registry that fails to read is simply absent
 * (HLD §5), recorded as a WARN. Records are passed through as read; resolveLinkCard copies only its allowlisted
 * fields, so nothing internal reaches a card.
 */
export function buildLinkRegistries(dirs: LinkDirs): LinkRegistries {
  const entities = guarded('entity', () => {
    const doc = readJson<{ entities: (RegistryRecord & { id: string })[] }>(path.join(dirs.taxonomyDir, 'entities.json'));
    return new Map(doc.entities.map((e) => [e.id, e]));
  });
  const organizations = guarded('organization', () => {
    const doc = readJson<{ organizations: (RegistryRecord & { id: string })[] }>(path.join(dirs.taxonomyDir, 'organizations.json'));
    return new Map(doc.organizations.map((o) => [o.id, o]));
  });
  const vocabulary = guarded('vocabulary', () =>
    new Map(new DictionaryLoader(dirs.dictionaryDir).listStandardized().map((t) => [t.canonical_form, t as unknown as RegistryRecord])));
  const lineage = guarded('lineage', () => makeLineageLookup(readJson(path.join(dirs.taxonomyDir, 'lineage_categories.json'))));
  return {
    ...(entities ? { entity: (id: string) => entities.get(id) } : {}),
    ...(organizations ? { organization: (id: string) => organizations.get(id) } : {}),
    ...(vocabulary ? { vocabulary: (canonical: string) => vocabulary.get(canonical) } : {}),
    ...(lineage ? { lineage } : {}),
  };
}
