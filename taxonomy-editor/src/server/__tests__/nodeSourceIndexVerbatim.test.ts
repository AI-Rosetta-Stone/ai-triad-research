// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node

/**
 * t/1225 (t/1222, t/1112 b): the server node-source index carries a verbatim that is a string[] (a multi-span
 * quote) unchanged, and the duplicate_of evidence union compares it through the shared comparisonText.
 * The same inputs give the same output as ElectronMain's twin builder (fileIO.ts in src/main).
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import * as fileIO from '../storage/fileIO.js';
import { resetNodeSourceIndexCacheForTests } from '../storage/nodeSourceIndex.js';

let dataRoot: string;
let sourcesRoot: string;

type Vb = string | string[];

function writeSummary(docId: string, nodeId: string, kp: { verbatim?: Vb; point?: string }): void {
  const summary = {
    pov_summaries: {
      accelerationist: {
        key_points: [{ taxonomy_node_id: nodeId, stance: 'supports', point: kp.point ?? 'a point', ...(kp.verbatim === undefined ? {} : { verbatim: kp.verbatim }), excerpt_context: 'c' }],
      },
    },
  };
  fs.writeFileSync(path.join(dataRoot, 'summaries', `${docId}.json`), JSON.stringify(summary));
}

function writeSourceMeta(docId: string, meta: Record<string, unknown>): void {
  const dir = path.join(sourcesRoot, docId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'metadata.json'), JSON.stringify(meta));
}

describe('node-source index carries a Verbatim (t/1225)', () => {
  beforeEach(() => {
    dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 't1225-data-'));
    sourcesRoot = fs.mkdtempSync(path.join(os.tmpdir(), 't1225-sources-'));
    fs.mkdirSync(path.join(dataRoot, 'summaries'), { recursive: true });
    process.env.AI_TRIAD_DATA_ROOT = dataRoot;
    process.env.AI_TRIAD_SOURCES_ROOT = sourcesRoot;
    resetNodeSourceIndexCacheForTests();
  });
  afterEach(() => {
    fs.rmSync(dataRoot, { recursive: true, force: true });
    fs.rmSync(sourcesRoot, { recursive: true, force: true });
    delete process.env.AI_TRIAD_DATA_ROOT;
    delete process.env.AI_TRIAD_SOURCES_ROOT;
  });

  describe('the builder', () => {
    it('a string[] verbatim comes out unchanged: the same spans, in order, not joined', async () => {
      writeSourceMeta('doc-a', { title: 'A' });
      writeSummary('doc-a', 'n1', { verbatim: ['first span', 'second span', 'third span'] });
      const refs = (await fileIO.buildNodeSourceIndex())['n1'];
      expect(refs).toHaveLength(1);
      expect(refs[0].verbatim).toEqual(['first span', 'second span', 'third span']);
    });

    it('a string verbatim stays a string', async () => {
      writeSourceMeta('doc-a', { title: 'A' });
      writeSummary('doc-a', 'n1', { verbatim: 'one quote' });
      expect((await fileIO.buildNodeSourceIndex())['n1'][0].verbatim).toBe('one quote');
    });

    it('a missing verbatim is the empty string, as before', async () => {
      writeSourceMeta('doc-a', { title: 'A' });
      writeSummary('doc-a', 'n1', {});
      expect((await fileIO.buildNodeSourceIndex())['n1'][0].verbatim).toBe('');
    });

    it('an array is not altered even if it has blank spans (carried as written)', async () => {
      writeSourceMeta('doc-a', { title: 'A' });
      writeSummary('doc-a', 'n1', { verbatim: ['kept', '', '  '] });
      expect((await fileIO.buildNodeSourceIndex())['n1'][0].verbatim).toEqual(['kept', '', '  ']);
    });
  });

  describe('the duplicate_of evidence union compares through comparisonText', () => {
    it('a copy whose spans, joined with one space, equal the canonical quote is de-duplicated', async () => {
      writeSourceMeta('report', { title: 'Report' });
      writeSourceMeta('copy', { title: 'Mirror', duplicate_of: 'report' });
      writeSummary('report', 'n1', { verbatim: 'alpha beta gamma delta epsilon zeta' });
      writeSummary('copy', 'n1', { verbatim: ['alpha beta gamma', 'delta epsilon zeta'] });
      const { sources } = await fileIO.getNodeSources('n1');
      expect(sources).toHaveLength(1);
      expect(sources[0].docId).toBe('report');
    });

    it('a copy with a different multi-span quote survives, and its spans stay an array', async () => {
      writeSourceMeta('report', { title: 'Report' });
      writeSourceMeta('copy', { title: 'Mirror', duplicate_of: 'report' });
      writeSummary('report', 'n1', { verbatim: 'alpha beta gamma delta epsilon zeta' });
      writeSummary('copy', 'n1', { verbatim: ['a wholly different opening span', 'and another distinct closing span'] });
      const { sources } = await fileIO.getNodeSources('n1');
      expect(sources).toHaveLength(2);
      expect(sources.every(s => s.docId === 'report')).toBe(true); // attributed to the canonical
      expect(sources.some(s => Array.isArray(s.verbatim)
        && s.verbatim.join('|') === 'a wholly different opening span|and another distinct closing span')).toBe(true);
    });

    it('an empty array verbatim falls back to point, like an empty string', async () => {
      writeSourceMeta('report', { title: 'Report' });
      writeSourceMeta('copy', { title: 'Mirror', duplicate_of: 'report' });
      writeSummary('report', 'n1', { verbatim: '', point: 'the shared point text for both documents' });
      writeSummary('copy', 'n1', { verbatim: [], point: 'the shared point text for both documents' });
      const { sources } = await fileIO.getNodeSources('n1');
      expect(sources).toHaveLength(1); // both quotes are the point: de-duplicated
    });

    it('an array of only blank spans also falls back to point', async () => {
      writeSourceMeta('report', { title: 'Report' });
      writeSourceMeta('copy', { title: 'Mirror', duplicate_of: 'report' });
      writeSummary('report', 'n1', { verbatim: '', point: 'the shared point text for both documents' });
      writeSummary('copy', 'n1', { verbatim: ['', '   '], point: 'the shared point text for both documents' });
      expect((await fileIO.getNodeSources('n1')).sources).toHaveLength(1);
    });
  });
});
