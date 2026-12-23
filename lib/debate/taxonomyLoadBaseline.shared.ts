// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// What the two taxonomy load baseline tests share (t/2806): the summary that is recorded and how a record is read and written.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { loadTaxonomy, type LoadedTaxonomy } from './taxonomyLoader.js';

export const HERE = path.dirname(fileURLToPath(import.meta.url));
export const UPDATE = process.env.UPDATE_TAXONOMY_BASELINE === '1';

const sha = (ids: string[]): string => crypto.createHash('sha256').update([...ids].sort().join('\n')).digest('hex');
export const idsOf = (nodes: { id: string }[]): string[] => nodes.map(n => n.id).sort();

export interface TaxonomySummary {
  camps: Record<string, { count: number; idsSha256: string }>;
  situations: { count: number; idsSha256: string };
  allNodesById: number;
  edges: { selectable: number; all: number };
  policyIds: string[];
  embeddings: number;
  prefixesByCamp: Record<string, string[]>;
}

export function summarise(t: LoadedTaxonomy): TaxonomySummary {
  const camp = (nodes: { id: string }[]) => ({ count: nodes.length, idsSha256: sha(idsOf(nodes)) });
  const prefixes = (nodes: { id: string }[]) => [...new Set(nodes.map(n => n.id.split('-').slice(0, 2).join('-')))].sort();
  return {
    camps: { accelerationist: camp(t.accelerationist.nodes), safetyist: camp(t.safetyist.nodes), skeptic: camp(t.skeptic.nodes) },
    situations: camp(t.situations.nodes),
    allNodesById: t.allNodesById.size,
    edges: { selectable: t.edges?.edges.length ?? 0, all: t.allEdges?.edges.length ?? 0 },
    policyIds: t.policyRegistry.map(p => p.id).sort(),
    embeddings: Object.keys(t.embeddings).length,
    prefixesByCamp: { accelerationist: prefixes(t.accelerationist.nodes), safetyist: prefixes(t.safetyist.nodes), skeptic: prefixes(t.skeptic.nodes) },
  };
}

export const readRecord = (file: string) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null);
export const writeRecord = (file: string, value: unknown) => fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n', 'utf8');

const FIXTURE_DATA = path.join(HERE, 'promptParity', 'fixtures', 'taxonomy-mini');

export function withEnv<T>(name: string, value: string | undefined, fn: () => T): T {
  const before = process.env[name];
  if (value === undefined) delete process.env[name]; else process.env[name] = value;
  try { return fn(); } finally { if (before === undefined) delete process.env[name]; else process.env[name] = before; }
}

/** loadTaxonomy reads `.aitriad.json` at a repo root; a temporary root points it at the fixture. */
export function loadFixture(): LoadedTaxonomy {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'taxonomy-baseline-'));
  try {
    fs.writeFileSync(path.join(root, '.aitriad.json'), JSON.stringify({ data_root: FIXTURE_DATA, taxonomy_dir: 'taxonomy/Origin', conflicts_dir: 'conflicts', debates_dir: 'debates' }));
    return withEnv('AI_TRIAD_DATA_ROOT', undefined, () => loadTaxonomy(root));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}
