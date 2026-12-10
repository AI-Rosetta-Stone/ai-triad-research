// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * What the runner reads from the data root (t/1272, part 3b): the extractor model ids the claim runs RECORD (never a constant,
 * TL p/32#497), the nodes to map, and Comp-Linguist's rule for picking the first 20 nodes (p/183#182).
 */

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { RelationNode } from './relation.js';
import { checkJudgeFamily } from './runner.js';

/**
 * The extractor model ids the current run of each document records: the `provenance.model_resolved` (else `model_requested`) of
 * its claims. The judge is not in `provenance` (it has its own `judge` block), so these are the models that WROTE the claims.
 * A document without a current run, or a line that is not JSON, is skipped; the caller treats an empty result as a failure.
 */
export function readExtractorModels(dataRoot: string, docIds: readonly string[]): string[] {
  const models = new Set<string>();
  for (const docId of docIds) {
    const docDir = path.join(dataRoot, 'claims', 'v2', docId);
    const currentFile = path.join(docDir, 'current.json');
    if (!fs.existsSync(currentFile)) continue;
    const runId = (JSON.parse(fs.readFileSync(currentFile, 'utf8')) as { run_id?: unknown }).run_id;
    if (typeof runId !== 'string' || runId === '') continue;
    const claimsFile = path.join(docDir, 'runs', runId, 'claims.jsonl');
    if (!fs.existsSync(claimsFile)) continue;
    for (const line of fs.readFileSync(claimsFile, 'utf8').split('\n')) {
      if (line.trim() === '') continue;
      try {
        const p = (JSON.parse(line) as { provenance?: { model_resolved?: unknown; model_requested?: unknown } }).provenance;
        const id = typeof p?.model_resolved === 'string' && p.model_resolved !== '' ? p.model_resolved : p?.model_requested;
        if (typeof id === 'string' && id !== '') models.add(id);
      } catch { /* a line that is not JSON carries no model */ }
    }
  }
  return [...models].sort();
}

/** The sort key of CL's rule: sha256('t1272:' + node id), ascending. */
export const selectionKey = (nodeId: string): string => createHash('sha256').update(`t1272:${nodeId}`).digest('hex');

/**
 * CL's first-20 rule (p/183#182): the nodes that have at least `minCandidates` retrieved candidate claims, ordered by sha256('t1272:' + id)
 * ascending, the first `count`. Note for the reader of the result: dense retrieval returns its k nearest claims for EVERY node, so on its
 * own this filter keeps every node unless the caller counts only candidates above some similarity floor (CL to say).
 */
export function selectNodes<T extends { id: string }>(nodes: readonly T[], candidatesOf: (n: T) => number, count: number, minCandidates = 5): T[] {
  return nodes
    .filter(n => candidatesOf(n) >= minCandidates)
    .map(n => ({ n, key: selectionKey(n.id) }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    .slice(0, count)
    .map(x => x.n);
}

interface TaxonomyNodeLike { id: string; label?: string; description?: string }
interface TaxonomyLike {
  accelerationist: { nodes: readonly TaxonomyNodeLike[] };
  safetyist: { nodes: readonly TaxonomyNodeLike[] };
  skeptic: { nodes: readonly TaxonomyNodeLike[] };
  situations: { nodes: readonly TaxonomyNodeLike[] };
}

/**
 * Every selectable node as a relation node: its label and its description as the definition (the taxonomy has no separate includes or
 * excludes fields: they sit inside the description, 'Encompasses: ... Excludes: ...'). A node without a label or description is left out.
 */
export function relationNodesOf(taxonomy: TaxonomyLike): RelationNode[] {
  const all = [...taxonomy.accelerationist.nodes, ...taxonomy.safetyist.nodes, ...taxonomy.skeptic.nodes, ...taxonomy.situations.nodes];
  return all.flatMap(n => (typeof n.label === 'string' && n.label !== '' && typeof n.description === 'string' && n.description !== '' ? [{ id: n.id, label: n.label, definition: n.description }] : []));
}

/**
 * The family rule on the claim runs' own records (TL p/32#497, #500): reads the extractor ids from every document's current run and checks them
 * against the judge's model, before the key, the index or any call. Throws an ActionableError on a same, unreadable or missing family; returns the extractor ids.
 */
export function checkFamilyFromRecords(dataRoot: string, judgeModel: string): string[] {
  const extractorModels = readExtractorModels(dataRoot, fs.readdirSync(path.join(dataRoot, 'claims', 'v2')));
  checkJudgeFamily(extractorModels, judgeModel);
  return extractorModels;
}
