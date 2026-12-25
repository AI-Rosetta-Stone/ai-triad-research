// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node
// t/3283: debate evidence does not follow a link out of a topic folder. Real links: junctions on Windows, directory symlinks elsewhere.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { retrieveEvidence, clearSourceIndex } from './evidenceRetriever.js';

const PARAGRAPH = 'Interpretability research lets auditors inspect model reasoning before deployment.';
let base: string;

function document(sources: string, id: string): void {
  fs.mkdirSync(path.join(sources, id), { recursive: true });
  fs.writeFileSync(path.join(sources, id, 'metadata.json'), JSON.stringify({ id, title: 'Interpretability auditors inspect model reasoning' }));
  fs.writeFileSync(path.join(sources, id, 'snapshot.md'), PARAGRAPH);
}
const link = (target: string, at: string): void => fs.symlinkSync(target, at, 'junction');
const found = (sources: string): string[] => {
  clearSourceIndex();
  return retrieveEvidence('interpretability auditors inspect model reasoning', sources).map((e) => e.source_doc_id);
};

beforeEach(() => { base = fs.mkdtempSync(path.join(os.tmpdir(), 'sources-')); });
afterEach(() => { fs.rmSync(base, { recursive: true, force: true }); });

describe('retrieveEvidence reads sources through the safe path', () => {
  const pack = (): string => {
    fs.mkdirSync(path.join(base, 'pack'), { recursive: true });
    fs.writeFileSync(path.join(base, 'pack', 'topic.json'), '{}');
    return path.join(base, 'pack');
  };

  it('reads a topic\'s own documents and skips a document folder that links out', () => {
    const sources = path.join(pack(), 'sources');
    document(sources, 'own');
    document(path.join(base, 'outside'), 'secret');
    link(path.join(base, 'outside', 'secret'), path.join(sources, 'secret'));
    expect(found(sources)).toEqual(['own']);
  });

  it('reads nothing when the topic\'s sources folder itself links out', () => {
    const root = pack();
    document(path.join(base, 'outside'), 'secret');
    link(path.join(base, 'outside'), path.join(root, 'sources'));
    expect(found(path.join(root, 'sources'))).toEqual([]);
  });

  it('follows a configured sources folder that is not inside a topic folder, as before', () => {
    document(path.join(base, 'elsewhere'), 'mine');
    link(path.join(base, 'elsewhere'), path.join(base, 'sources'));
    expect(found(path.join(base, 'sources'))).toEqual(['mine']);
  });
});
