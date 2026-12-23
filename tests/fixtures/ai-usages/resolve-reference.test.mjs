// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2756: node --test tests/fixtures/ai-usages/resolve-reference.test.mjs
// The contract for ai-usages.json placeholders, proven against today's committed entries (the golden) with the reference resolver.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveUsage, resolveText } from './resolve-reference.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const registry = JSON.parse(readFileSync(path.join(here, '..', '..', '..', 'ai-usages.json'), 'utf8'));
const golden = JSON.parse(readFileSync(path.join(here, 'ai-topic-golden.json'), 'utf8'));
const GOLDEN_IDS = Object.keys(golden);

// The AI topic's per-camp worldview phrases, read from today's committed bdi-decomposition message (the golden), key by key.
const bdi = golden['enrichment.situation-bdi-decomposition'].systemMessage;
const hints = /worldview \(((?:accelerationist|safetyist|skeptic):[^)]*)\)\./.exec(bdi)[1];
const BUILTIN = Object.fromEntries(hints.split('; ').map((p) => [p.slice(0, p.indexOf(':')), p.slice(p.indexOf(':') + 2)]));

const AI = { id: 'ai-triad', domainPhrase: 'AI policy', camps: [{ key: 'accelerationist' }, { key: 'safetyist' }, { key: 'skeptic' }] };
const ENERGY = {
  id: 'energy-policy', domainPhrase: 'energy policy',
  camps: [{ key: 'markets', description: 'prices and competition decide' }, { key: 'planners', description: 'state planning decides' }, { key: 'degrowth', description: 'less demand is the answer' }, { key: 'nuclear', description: 'firm clean power first' }],
};

test('the AI topic resolves to today\'s entries byte for byte, with the pack slot and with the built-in fallback', () => {
  for (const id of GOLDEN_IDS) {
    for (const topic of [{ ...AI, campWorldview: BUILTIN }, { ...AI, builtinWorldview: BUILTIN }]) {
      const { usage, warnings } = resolveUsage(registry[id], topic);
      assert.equal(JSON.stringify(usage), JSON.stringify(golden[id]), id);
      assert.deepEqual(warnings, [], `${id}: no WARN for the AI topic`);
    }
  }
});

test('a fixture topic without the slot renders its camp descriptions, with one WARN, and names none of the AI camps', () => {
  const { usage, warnings } = resolveUsage(registry['enrichment.situation-bdi-decomposition'], ENERGY);
  assert.equal(warnings.length, 1); assert.match(warnings[0], /^WARN: campWorldview absent for energy-policy/);
  assert.match(usage.systemMessage, /worldview \(markets: prices and competition decide; planners: state planning decides; degrowth: less demand is the answer; nuclear: firm clean power first\)\./);
  assert.match(usage.systemMessage, /that four perspectives -- markets, planners, degrowth, nuclear -- each interpret/);
  assert.match(usage.systemMessage, /The four perspectives must diverge/);
  assert.deepEqual(Object.keys(usage.responseSchema.properties), ['markets', 'planners', 'degrowth', 'nuclear']);
  assert.deepEqual(usage.responseSchema.required, ['markets', 'planners', 'degrowth', 'nuclear']);
  assert.doesNotMatch(JSON.stringify(usage), /accelerationist|safetyist|skeptic|AI-policy/);
  const pov = resolveUsage(registry['enrichment.situation-pov-statements'], ENERGY).usage;
  assert.match(pov.systemMessage, /write one statement per POV \(markets, planners, degrowth, nuclear\) per BDI layer \(belief, desire, intention\): twelve statements total/);
  assert.match(pov.systemMessage, /multi-perspective energy-policy platform/);
  assert.equal(Object.keys(pov.responseSchema.properties).length, 4);
  assert.deepEqual(pov.responseSchema.properties.nuclear.required, ['belief_statement', 'desire_statement', 'intention_statement']);
});

test('the pack slot wins over the descriptions; a camp with neither is an error; brackets are never empty', () => {
  const withSlot = { ...ENERGY, campWorldview: { markets: 'm', planners: 'p', degrowth: 'd', nuclear: 'n' } };
  const { usage, warnings } = resolveUsage(registry['enrichment.situation-bdi-decomposition'], withSlot);
  assert.deepEqual(warnings, []);
  assert.match(usage.systemMessage, /worldview \(markets: m; planners: p; degrowth: d; nuclear: n\)\./);
  assert.throws(() => resolveUsage(registry['enrichment.situation-bdi-decomposition'], { ...ENERGY, camps: [{ key: 'markets' }] }), /neither campWorldview text nor a description/);
});

test('the entity-extraction line takes the domain phrase with the right article', () => {
  const e = registry['enrichment.entity-extraction'];
  assert.match(resolveUsage(e, AI).usage.systemMessage, /fact records in an AI-policy research corpus/);
  assert.match(resolveUsage(e, ENERGY).usage.systemMessage, /fact records in an energy-policy research corpus/);
  assert.match(resolveUsage(e, { ...ENERGY, domainPhrase: 'trade policy' }).usage.systemMessage, /fact records in a trade-policy research corpus/);
});

test('every other usage resolves to itself; a runtime {{variable}} is left alone; an unknown {{camps.x}} is an error', () => {
  for (const [id, entry] of Object.entries(registry)) {
    if (id.startsWith('_') || GOLDEN_IDS.includes(id)) continue;
    assert.equal(JSON.stringify(resolveUsage(entry, ENERGY).usage), JSON.stringify(entry), id);
  }
  assert.equal(resolveText('Situation {{situation_id}} for {{camps.keys}}', AI, []), 'Situation {{situation_id}} for accelerationist, safetyist, skeptic');
  assert.throws(() => resolveText('{{camps.bogus}}', AI, []), /unknown token/);
  assert.throws(() => resolveText('{{camps.keys|shout}}', AI, []), /unknown filter/);
});

test('no usage keeps a malformed or unresolved camp or domain token after resolving', () => {
  for (const [id, entry] of Object.entries(registry)) {
    if (id.startsWith('_')) continue;
    assert.doesNotMatch(JSON.stringify(resolveUsage(entry, { ...AI, campWorldview: BUILTIN }).usage), /\{\{\s*(camps\.|domainPhrase)/, id);
  }
});

test('the platform file names none of the AI camps and carries no leftover per-camp block', () => {
  const raw = readFileSync(path.join(here, '..', '..', '..', 'ai-usages.json'), 'utf8');
  assert.doesNotMatch(raw, /accelerationist|safetyist|skeptic/i);
  assert.match(raw, /"\$perCamp"/);
});
