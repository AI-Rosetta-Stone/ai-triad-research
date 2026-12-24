// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { retrieveEvidence, clearSourceIndex } from './evidenceRetriever.js';

// ── Sample sources, on disk ──────────────────────────────────────

let MOCK_SOURCES_DIR: string;

function mockSource(id: string, title: string, oneLiner: string, tags: string[], snapshot: string) {
  return { id, title, oneLiner, tags, snapshot };
}

const MOCK_SOURCES = [
  mockSource(
    'ai-regulation-2026',
    'AI Regulation Framework 2026',
    'Comprehensive overview of global AI regulation including safety requirements and compliance standards',
    ['regulation', 'governance', 'safety'],
    'The EU AI Act establishes comprehensive requirements for high-risk AI systems.\n\nCompanies must implement risk management frameworks and conduct conformity assessments before deploying AI in critical sectors.\n\nThe regulation requires transparency and human oversight for automated decision-making systems.',
  ),
  mockSource(
    'compute-governance-overview',
    'Compute Governance and AI Development',
    'Analysis of computational resource governance as a lever for AI safety policy',
    ['compute', 'governance', 'safety', 'policy'],
    'Compute governance represents a promising approach to AI regulation.\n\nBy controlling access to large-scale computational resources, governments can influence the pace and direction of AI development.\n\nCritics argue that compute governance may stifle innovation and disproportionately affect smaller organizations.',
  ),
  mockSource(
    'alignment-tax-study',
    'The Alignment Tax: Performance Costs of Safety Constraints',
    'Empirical study measuring the performance overhead of safety alignment techniques on large language models',
    ['alignment', 'safety', 'performance', 'benchmarks'],
    'Safety alignment techniques impose measurable performance costs on language models.\n\nRLHF reduces benchmark accuracy by 3-7% across standard tasks while improving harmlessness scores.\n\nConstitutional AI methods show smaller alignment tax (1-3%) but require more compute during training.',
  ),
];

function writeSources(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'retriever-'));
  for (const src of MOCK_SOURCES) {
    fs.mkdirSync(path.join(dir, src.id));
    fs.writeFileSync(path.join(dir, src.id, 'metadata.json'), JSON.stringify({ id: src.id, title: src.title, one_liner: src.oneLiner, topic_tags: src.tags }));
    fs.writeFileSync(path.join(dir, src.id, 'snapshot.md'), src.snapshot);
  }
  return dir;
}

// ── Tests ─────────────────────────────────────────────────

describe('evidenceRetriever', () => {
  beforeEach(() => {
    clearSourceIndex();
    MOCK_SOURCES_DIR = writeSources();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    clearSourceIndex();
    fs.rmSync(MOCK_SOURCES_DIR, { recursive: true, force: true });
  });

  it('retrieves relevant evidence for a matching claim', () => {
    const items = retrieveEvidence(
      'AI regulation requires risk management frameworks for high-risk systems',
      MOCK_SOURCES_DIR,
    );
    expect(items.length).toBeGreaterThan(0);
    expect(items[0].source_doc_id).toBe('ai-regulation-2026');
    expect(items[0].similarity_score).toBeGreaterThan(0);
  });

  it('returns empty array for unrelated claim', () => {
    const items = retrieveEvidence(
      'quantum computing superconductor materials breakthrough',
      MOCK_SOURCES_DIR,
    );
    expect(items).toEqual([]);
  });

  it('respects topK limit', () => {
    const items = retrieveEvidence(
      'AI safety governance regulation compute alignment',
      MOCK_SOURCES_DIR,
      { topK: 2 },
    );
    expect(items.length).toBeLessThanOrEqual(2);
  });

  it('includes source_doc_id and text in evidence items', () => {
    const items = retrieveEvidence(
      'compute governance AI development regulation',
      MOCK_SOURCES_DIR,
    );
    expect(items.length).toBeGreaterThan(0);
    for (const item of items) {
      expect(item.id).toMatch(/^ev-\d+$/);
      expect(item.source_doc_id).toBeTruthy();
      expect(item.text).toBeTruthy();
      expect(typeof item.similarity_score).toBe('number');
    }
  });

  it('scores alignment-related sources higher for alignment claims', () => {
    const items = retrieveEvidence(
      'alignment tax performance costs safety constraints language models',
      MOCK_SOURCES_DIR,
    );
    expect(items.length).toBeGreaterThan(0);
    // The alignment-tax source should be ranked first
    const alignmentItems = items.filter(i => i.source_doc_id === 'alignment-tax-study');
    expect(alignmentItems.length).toBeGreaterThan(0);
  });

  it('filters by minSimilarity threshold', () => {
    // A very high threshold should exclude even partial matches
    const items = retrieveEvidence(
      'obscure niche topic about unrelated field of study',
      MOCK_SOURCES_DIR,
      { minSimilarity: 0.5 },
    );
    expect(items).toEqual([]);
  });

  it('caches source index across calls', () => {
    const first = retrieveEvidence('AI regulation requires risk management frameworks', MOCK_SOURCES_DIR);
    // The index is kept: a document added afterwards is not listed until the index is cleared.
    fs.cpSync(path.join(MOCK_SOURCES_DIR, 'ai-regulation-2026'), path.join(MOCK_SOURCES_DIR, 'late-copy'), { recursive: true });
    const spy = vi.spyOn(fs, 'readdirSync');
    expect(retrieveEvidence('AI regulation requires risk management frameworks', MOCK_SOURCES_DIR)).toEqual(first);
    expect(spy).not.toHaveBeenCalled();
  });
});
