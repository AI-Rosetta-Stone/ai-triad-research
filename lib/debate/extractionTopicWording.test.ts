// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.
// aipack-exempt: reads the fixture pack; BUILTIN_AI_CONTEXT is the AI topic the rules are about

// @vitest-environment node
// t/3101: the claim extraction and document analysis prompts take their camp values and wording from the topic, the AI topic's bytes stay as they were,
// and a claim's steelman_of is checked against the topic's own camps.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';

const { record } = vi.hoisted(() => ({ record: vi.fn() }));
vi.mock('../flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record }) }));

import { BUILTIN_AI_CONTEXT, createTopicContext, parseTopicManifest, type TopicContext } from '../topic/browser.js';
import { extractClaimsPrompt, classifyClaimsPrompt } from './argumentNetwork/prompts.js';
import { processExtractedClaims } from './argumentNetwork/processClaims.js';
import { documentAnalysisPrompt } from './documentAnalysis.js';

const PACK = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'topic', '__fixtures__', 'two-pack', 'pack-a');
const manifest = parseTopicManifest(JSON.parse(fs.readFileSync(path.join(PACK, 'topic.json'), 'utf8')), 'pack-a');
const slots = (JSON.parse(fs.readFileSync(path.join(PACK, 'wording', 'wording.json'), 'utf8')) as { slots: object }).slots;
const PACK_A: TopicContext = createTopicContext(manifest, { packRoot: PACK, wording: slots });
const BARE: TopicContext = createTopicContext(manifest, { packRoot: PACK });

const AI_NAMES = /accelerationist|safetyist|skeptic|\bacc-|\bsaf-|\bskp-|AI policy|deceptive alignment|AI development is a race/i;
const extract = (ctx?: TopicContext, opening = true): string => extractClaimsPrompt('A statement.', 'Builder', [], 'policymakers', 'Tides', opening, ctx);
const classify = (ctx?: TopicContext): string => classifyClaimsPrompt('A statement.', 'Builder', [{ claim: 'c', targets: [] }], [], 'policymakers', true, ctx);

describe('extraction prompts for another topic (t/3101)', () => {
  it.each([['pack wording', PACK_A], ['no wording', BARE]])('name none of the AI camps or terms, with %s', (_name, ctx) => {
    const analysis = documentAnalysisPrompt('A document.', 'Tides', ['builder', 'steward'], '', ctx).prompt;
    for (const text of [extract(ctx), extract(ctx, false), classify(ctx), analysis]) expect(text).not.toMatch(AI_NAMES);
  });

  it('offer the topic\'s own camps as steelman targets', () => {
    expect(extract(BARE)).toContain('exactly one of "builder", "steward", "witness"');
    expect(classify(BARE)).toContain('("builder", "steward", or "witness")');
  });

  it('render the pack\'s terminology and attribution example, and omit the terminology block without one', () => {
    for (const text of [extract(PACK_A), classify(PACK_A)]) {
      expect(text).toContain('- "capacity factor" — the share of the time a plant produces at full rated output');
      expect(text).toContain('(not "approval")');
      expect(text).toContain('The builder view is that the evidence supports acting now.');
    }
    expect(extract(BARE)).not.toContain('PREFERRED DOMAIN TERMINOLOGY');
    expect(extract(BARE)).not.toContain('controlled vocabulary');
  });
});

describe('the AI topic (t/3101, t/3102#3)', () => {
  it('renders the same bytes when its wording file holds none of these slots, and says so', () => {
    const partial: TopicContext = { ...BUILTIN_AI_CONTEXT, wording: () => undefined, wordingSlots: { campVoice: {} } };
    record.mockClear();
    expect(extract(partial)).toBe(extract());
    expect(classify(partial)).toBe(classify());
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ level: 'warn', data: { slot: 'domainVocabulary' } }));
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ level: 'warn', data: { slot: 'claimAttributionExamples' } }));
  });

  it('says nothing when the AI topic has no wording file at all', () => {
    record.mockClear();
    expect(extract(BUILTIN_AI_CONTEXT)).toBe(extract());
    expect(record).not.toHaveBeenCalled();
  });
});

describe('a claim\'s steelman_of (t/3101)', () => {
  const statement = 'The steward worry is that harbours are changed before anyone measures what lives in them.';
  const steelmanOf = async (camps: TopicContext | undefined, target: string): Promise<string | undefined> => {
    const result = await processExtractedClaims(
      { claims: [{ text: statement, steelman_of: target, bdi_category: 'belief' }], statement, speaker: 'builder', entryId: 'e1', taxonomyRefIds: [], turnNumber: 1, existingNodes: [], existingEdgeCount: 0, startNodeId: 1, camps },
      { groundingOverlapThreshold: 0.15 },
    );
    return result.newNodes[0]?.steelman_of;
  };

  it('is kept when it names another camp of the topic', async () => {
    expect(await steelmanOf(BARE, 'steward')).toBe('steward');
  });

  it('is dropped when it names a camp the topic does not have', async () => {
    expect(await steelmanOf(BARE, 'safetyist')).toBeUndefined();
    expect(await steelmanOf(undefined, 'steward')).toBeUndefined();
  });
});
