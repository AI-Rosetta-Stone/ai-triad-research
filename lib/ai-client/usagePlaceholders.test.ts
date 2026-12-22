// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2769: the TypeScript reader of the ai-usages.json placeholders, held to the contract's golden (tests/fixtures/ai-usages/ai-topic-golden.json,
// today's three camp-carrying entries) and ported from the reference resolver's test cases (t/2756#4, #6, #8, #9).

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { BUILTIN_AI_CAMP_WORLDVIEW, BUILTIN_AI_CONTEXT, createTopicContext, parseTopicManifest, readWording } from '../topic/index.js';
import { loadUsageRegistry } from './usageTypes.js';
import { resolveUsagePlaceholders, resolveUsageText } from './usagePlaceholders.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../..');
const json = <T>(...p: string[]): T => JSON.parse(readFileSync(path.join(REPO, ...p), 'utf8')) as T;
type Entry = { systemMessage?: string; responseSchema?: Record<string, unknown> };

const golden = json<Record<string, Entry>>('tests', 'fixtures', 'ai-usages', 'ai-topic-golden.json');
const GOLDEN_IDS = Object.keys(golden);
const raw = json<Record<string, Entry>>('ai-usages.json');

const PACK_B = path.join(REPO, 'lib/topic/__fixtures__/two-pack/pack-b');
const packB = (wording?: Record<string, unknown>): ReturnType<typeof createTopicContext> => {
  const manifest = parseTopicManifest(json('lib', 'topic', '__fixtures__', 'two-pack', 'pack-b', 'topic.json'), 'pack-b');
  const keys = manifest.camps.map((c) => c.key);
  const read = wording ? readWording({ wordingFormat: 1, slots: wording }, { campKeys: keys, prefixes: manifest.camps.map((c) => c.prefix) }) : undefined;
  return createTopicContext(manifest, { packRoot: PACK_B, wording: read?.slots });
};
const warnings = (): { lines: string[]; warn: (l: string) => void } => { const lines: string[] = []; return { lines, warn: (l) => lines.push(l) }; };

describe('the AI topic resolves to today\'s entries byte for byte (t/2769)', () => {
  it('through the built-in fallback and through a pack slot, with no WARN', () => {
    const slotted = createTopicContext(JSON.parse(JSON.stringify(BUILTIN_AI_CONTEXT.manifest)), {
      packRoot: BUILTIN_AI_CONTEXT.packRoot, wording: { campWorldview: { ...BUILTIN_AI_CAMP_WORLDVIEW } },
    });
    for (const id of GOLDEN_IDS) {
      for (const topic of [BUILTIN_AI_CONTEXT, slotted]) {
        const w = warnings();
        const out = resolveUsagePlaceholders(raw[id], topic, w.warn);
        expect(JSON.stringify(out), id).toBe(JSON.stringify(golden[id]));
        expect(w.lines, id).toEqual([]);
      }
    }
  });

  it('loadUsageRegistry with no topic uses the built-in AI topic and logs one WARN per process; the entries equal the golden', () => {
    const w = warnings();
    const registry = loadUsageRegistry(REPO, { warn: w.warn });
    loadUsageRegistry(REPO, { warn: w.warn });
    for (const id of GOLDEN_IDS) {
      expect(registry[id].systemMessage, id).toBe(golden[id].systemMessage);
      expect(registry[id].responseSchema, id).toEqual(golden[id].responseSchema);
    }
    expect(w.lines.length).toBeLessThanOrEqual(1);
  });
});

describe('a fixture topic', () => {
  it('without the slot renders each camp\'s manifest description with one WARN, and names none of the AI camps', () => {
    const w = warnings();
    const topic = packB();
    const bdi = resolveUsagePlaceholders(raw['enrichment.situation-bdi-decomposition'], topic, w.warn);
    expect(w.lines).toHaveLength(1);
    expect(w.lines[0]).toMatch(/^WARN: campWorldview absent for /);
    expect(bdi.systemMessage).toContain('worldview (grower: Wants open markets and light inspection for fruit; broker: Wants strict grading and traceability on every crate; critic: Wants the price evidence shown before any rule is argued).');
    expect(bdi.systemMessage).toContain('that three perspectives -- grower, broker, critic -- each interpret');
    expect(Object.keys(bdi.responseSchema?.properties as object)).toEqual(['grower', 'broker', 'critic']);
    expect((bdi.responseSchema as { required: string[] }).required).toEqual(['grower', 'broker', 'critic']);
    expect(JSON.stringify(bdi)).not.toMatch(/accelerationist|safetyist|skeptic|AI-policy/);
    const pov = resolveUsagePlaceholders(raw['enrichment.situation-pov-statements'], topic, w.warn);
    expect(pov.systemMessage).toContain('one statement per POV (grower, broker, critic) per BDI layer (belief, desire, intention): nine statements total');
    expect(Object.keys(pov.responseSchema?.properties as object)).toEqual(['grower', 'broker', 'critic']);
  });

  it('the pack slot wins over the descriptions, with no WARN', () => {
    const w = warnings();
    const topic = packB({ campWorldview: { grower: 'g', broker: 'b', critic: 'c' } });
    const out = resolveUsagePlaceholders(raw['enrichment.situation-bdi-decomposition'], topic, w.warn);
    expect(w.lines).toEqual([]);
    expect(out.systemMessage).toContain('worldview (grower: g; broker: b; critic: c).');
  });

  it('a camp with neither slot text nor a description is an error, never empty brackets', () => {
    const topic = { ...packB(), camps: [{ key: 'grower' }], campKeys: ['grower'] } as unknown as ReturnType<typeof packB>;
    expect(() => resolveUsagePlaceholders(raw['enrichment.situation-bdi-decomposition'], topic, () => {})).toThrow(/neither campWorldview text nor a description/);
  });

  it('the entity-extraction line takes the domain phrase with the right article', () => {
    const e = raw['enrichment.entity-extraction'];
    expect(resolveUsagePlaceholders(e, BUILTIN_AI_CONTEXT, () => {}).systemMessage).toContain('fact records in an AI-policy research corpus');
    expect(resolveUsagePlaceholders(e, packB(), () => {}).systemMessage).toContain('fact records in an orchard-trade-policy research corpus');
  });
});

describe('the rest of the contract', () => {
  it('every other usage resolves to itself; a runtime {{variable}} stays; an unknown {{camps.x}} or filter is an error', () => {
    for (const [id, entry] of Object.entries(raw)) {
      if (id.startsWith('_') || GOLDEN_IDS.includes(id) || typeof entry !== 'object') continue;
      expect(JSON.stringify(resolveUsagePlaceholders(entry, packB(), () => {})), id).toBe(JSON.stringify(entry));
    }
    expect(resolveUsageText('Situation {{situation_id}} for {{camps.keys}}', BUILTIN_AI_CONTEXT, () => {})).toBe('Situation {{situation_id}} for accelerationist, safetyist, skeptic');
    expect(() => resolveUsageText('{{camps.bogus}}', BUILTIN_AI_CONTEXT, () => {})).toThrow(/unknown token/);
    expect(() => resolveUsageText('{{camps.keys|shout}}', BUILTIN_AI_CONTEXT, () => {})).toThrow(/unknown filter/);
  });

  it('the platform file names none of the AI camps and keeps the per-camp marker', () => {
    const text = readFileSync(path.join(REPO, 'ai-usages.json'), 'utf8');
    expect(text).not.toMatch(/accelerationist|safetyist|skeptic/i);
    expect(text).toMatch(/"\$perCamp"/);
  });
});
