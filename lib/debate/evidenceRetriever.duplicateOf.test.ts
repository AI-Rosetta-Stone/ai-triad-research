// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { retrieveEvidence, clearSourceIndex } from './evidenceRetriever.js';

// t/1120: loadSourceIndex skips folders marked duplicate_of; the canonical's text yields the candidates.

const TEXT = 'Compute governance of frontier training clusters gives regulators a measurable lever over model scale.\n\nExport controls on accelerators shape which laboratories can train such models.';

function writeSource(dir: string, id: string, extra: Record<string, unknown> = {}): void {
  const d = path.join(dir, id);
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, 'metadata.json'), JSON.stringify({
    id, title: 'Compute governance of frontier training clusters', one_liner: 'Compute governance and export controls',
    topic_tags: ['compute', 'governance'], pov_tags: [], source_type: 'report', ...extra,
  }));
  fs.writeFileSync(path.join(d, 'snapshot.md'), TEXT);
}

const CLAIM = 'Compute governance of frontier training clusters is a lever for regulators';

describe('loadSourceIndex duplicate_of (t/1120)', () => {
  let dir: string;
  beforeEach(() => {
    clearSourceIndex();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 't1120-'));
  });
  afterEach(() => {
    clearSourceIndex();
    fs.rmSync(dir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  const docIds = () => new Set(retrieveEvidence(CLAIM, dir).map(e => e.source_doc_id));

  it('a marked copy plus its canonical yields only the canonical\'s candidates', () => {
    writeSource(dir, 'canon-001');
    writeSource(dir, 'copy-001', { duplicate_of: 'canon-001' });
    expect(docIds()).toEqual(new Set(['canon-001']));
  });

  it('control: without the mark both copies yield candidates', () => {
    writeSource(dir, 'canon-001');
    writeSource(dir, 'copy-001');
    expect(docIds()).toEqual(new Set(['canon-001', 'copy-001']));
  });

  it('an empty duplicate_of is the same as absent', () => {
    writeSource(dir, 'canon-001');
    writeSource(dir, 'copy-001', { duplicate_of: '' });
    expect(docIds()).toEqual(new Set(['canon-001', 'copy-001']));
  });

  it('an invalid mark (missing target, self, chain) is treated as absent and warned, hiding nothing', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    writeSource(dir, 'lost-001', { duplicate_of: 'nowhere-999' });
    writeSource(dir, 'self-001', { duplicate_of: 'self-001' });
    writeSource(dir, 'b-001', { duplicate_of: 'c-001' });
    writeSource(dir, 'c-001', { duplicate_of: 'b-001' });
    expect(docIds()).toEqual(new Set(['lost-001', 'self-001', 'b-001', 'c-001']));
    const kinds = warn.mock.calls.map(c => String(c[0]));
    expect(kinds.some(m => m.includes('lost-001') && m.includes('missing_target'))).toBe(true);
    expect(kinds.some(m => m.includes('self-001') && m.includes('(self)'))).toBe(true);
    expect(kinds.filter(m => m.includes('(chain)'))).toHaveLength(2);
  });
});
