// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// loadLinkRegistries (t/1620, TL p/35#357): each requested registry by kind, each failing alone as
// {kind, error}. Community and TaxonomyServer both consume it; ElectronMain passes its own loaders.

import path from 'node:path';
import { DictionaryLoader } from '../dictionary/loader.js';
import { readText } from './linkFiles.js';
import { entityToItem, lineageItemsFromFile, orgToItem, termToItem } from './items.js';
import type { LinkItem, LinkKind, LinkRegistrySources, RegistryResult } from './types.js';

export async function loadLinkRegistries(
  kinds: readonly LinkKind[],
  sources: LinkRegistrySources,
): Promise<Partial<Record<LinkKind, RegistryResult>>> {
  const out: Partial<Record<LinkKind, RegistryResult>> = {};
  for (const kind of kinds) {
    const load = sources[kind];
    if (!load) {
      out[kind] = { kind, error: `no loader is configured for the ${kind} registry` };
      continue;
    }
    try {
      out[kind] = { kind, items: await load() };
    } catch (e) {
      out[kind] = { kind, error: e instanceof Error ? e.message : String(e) };
    }
  }
  return out;
}

function readJson(file: string, root: string): unknown {
  return JSON.parse(readText(file, root));
}

/** File-backed sources over a data root, for the server. `taxonomyDir` holds entities.json,
 *  organizations.json and lineage_categories.json; `dictionaryDir` holds standardized/. */
export function fileLinkSources(dirs: { taxonomyDir: string; dictionaryDir: string }): LinkRegistrySources {
  const root = path.dirname(path.resolve(dirs.dictionaryDir)); // <data root>/dictionary
  return {
    entity: () => {
      const doc = readJson(path.join(dirs.taxonomyDir, 'entities.json'), root) as { entities: Parameters<typeof entityToItem>[0][] };
      return doc.entities.map(entityToItem).filter((i): i is LinkItem => i !== undefined);
    },
    organization: () => {
      const doc = readJson(path.join(dirs.taxonomyDir, 'organizations.json'), root) as { organizations: Parameters<typeof orgToItem>[0][] };
      return doc.organizations.map(orgToItem);
    },
    vocabulary: () => new DictionaryLoader(dirs.dictionaryDir).listStandardized().map(termToItem),
    lineage: () => {
      return lineageItemsFromFile(readJson(path.join(dirs.taxonomyDir, 'lineage_categories.json'), root) as Parameters<typeof lineageItemsFromFile>[0]);
    },
  };
}
