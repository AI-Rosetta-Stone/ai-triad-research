// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * The placeholders of `ai-usages.json` (t/2756 contract, amendments #6, #8 and #9; t/2769). A usage's `systemMessage` may hold tokens and its
 * `responseSchema` may hold `$perCamp` and `$campKeys`; this resolves them from the active topic's camps, domain phrase and `campWorldview` slot.
 * The executable statement of the contract is tests/fixtures/ai-usages/resolve-reference.mjs; PowerShell's reader is scripts/AITriad/Private/UsageRegistry.ps1.
 *
 *  - `{{camps.keys}}` camp keys in manifest order joined with ', '; `{{camps.count}}` the count as a word (digits above twelve);
 *    `{{camps.count*3}}` the count times the three BDI layers; `{{domainPhrase}}` the manifest's domain phrase, with filters `|hyphen` and `|indef`.
 *  - `{{camps.worldviews}}` ` (key: text; key: text)`: the pack's `campWorldview` slot; else, for the built-in AI topic (by id), BUILTIN_AI_CAMP_WORLDVIEW; else
 *    each camp's manifest `description` with one WARN. A camp with no text at all is an error: the brackets are never empty.
 *  - Only `{{camps.*}}` and `{{domainPhrase*}}` are resolved here; any other `{{x}}` is a runtime variable and stays.
 *  - `responseSchema` `properties` holding `$perCamp` gets one property per camp key in order, each a deep copy; a `required` array holding `$campKeys` gets the keys.
 */

import { ActionableError } from '../debate/errors.js';
import { BUILTIN_AI_CAMP_WORLDVIEW } from '../topic/builtinAiWording.js';
import { BUILTIN_AI_CONTEXT } from '../topic/builtinContext.js';
import type { TopicContext } from '../topic/context.js';

/** What the resolver reads of a topic: a TopicContext satisfies it. */
export type UsageTopic = Pick<TopicContext, 'id' | 'domainPhrase' | 'camps' | 'campKeys' | 'wording'>;

const WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
const word = (n: number): string => (Number.isInteger(n) && n >= 0 && n < WORDS.length ? WORDS[n] : String(n));
const BDI_LAYERS = 3; // belief, desire, intention: platform-fixed

const fail = (problem: string, nextSteps: string[]): never => {
  throw new ActionableError({ goal: 'Resolve the placeholders of an AI usage', problem, location: 'ai-client/usagePlaceholders', nextSteps });
};

function worldviews(topic: UsageTopic, warn: (line: string) => void): string {
  const slot = topic.wording('campWorldview') as Readonly<Record<string, string>> | undefined;
  let pairs: [string, string | undefined][];
  if (slot) pairs = topic.campKeys.map((k) => [k, slot[k]]);
  else if (topic.id === BUILTIN_AI_CONTEXT.id) pairs = topic.campKeys.map((k) => [k, (BUILTIN_AI_CAMP_WORLDVIEW as Record<string, string>)[k]]);
  else {
    warn(`WARN: campWorldview absent for ${topic.id}; camp descriptions used`);
    pairs = topic.camps.map((c) => [c.key, c.description]);
  }
  for (const [k, t] of pairs) {
    if (typeof t !== 'string' || t.trim() === '') fail(`camp "${k}" of topic ${topic.id} has neither campWorldview text nor a description`, ['Add the camp to the pack\'s campWorldview slot', 'Or give the camp a description in the manifest']);
  }
  return ` (${pairs.map(([k, t]) => `${k}: ${t}`).join('; ')})`;
}

function token(name: string, filters: string[], topic: UsageTopic, warn: (line: string) => void): string {
  let out: string;
  if (name === 'camps.keys') out = topic.campKeys.join(', ');
  else if (name === 'camps.count') out = word(topic.campKeys.length);
  else if (name === 'camps.count*3') out = word(topic.campKeys.length * BDI_LAYERS);
  else if (name === 'camps.worldviews') out = worldviews(topic, warn);
  else if (name === 'domainPhrase') out = topic.domainPhrase;
  else return fail(`unknown token {{${name}}}`, ['Use camps.keys, camps.count, camps.count*3, camps.worldviews or domainPhrase']);
  for (const f of filters) {
    if (f === 'hyphen') out = out.replace(/\s+/g, '-');
    else if (f === 'indef') out = `${/^[aeiou]/i.test(out) ? 'an' : 'a'} ${out}`;
    else fail(`unknown filter ${f} on {{${name}}}`, ['Use |hyphen or |indef']);
  }
  return out;
}

/** Resolve the tokens of one text. */
export function resolveUsageText(text: string, topic: UsageTopic, warn: (line: string) => void): string {
  return text.replace(/\{\{((?:camps\.|domainPhrase)[^}|]*)((?:\|[a-z]+)*)\}\}/g, (_m, name: string, f: string) => token(name, f ? f.slice(1).split('|') : [], topic, warn));
}

function resolveSchema(node: unknown, topic: UsageTopic): unknown {
  if (Array.isArray(node)) return node.flatMap((v) => (v === '$campKeys' ? [...topic.campKeys] : [resolveSchema(v, topic)]));
  if (node && typeof node === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      if (k === 'properties' && v && typeof v === 'object' && '$perCamp' in v) {
        const props: Record<string, unknown> = {};
        for (const [pk, pv] of Object.entries(v as Record<string, unknown>)) {
          if (pk === '$perCamp') for (const key of topic.campKeys) props[key] = resolveSchema(structuredClone(pv), topic);
          else props[pk] = resolveSchema(pv, topic);
        }
        out.properties = props;
      } else out[k] = resolveSchema(v, topic);
    }
    return out;
  }
  return node;
}

/** One usage entry with its `systemMessage` tokens and `responseSchema` markers resolved; everything else untouched. A usage with neither resolves to itself. */
export function resolveUsagePlaceholders<T extends { systemMessage?: string; responseSchema?: Record<string, unknown> }>(entry: T, topic: UsageTopic, warn: (line: string) => void): T {
  const out = { ...entry };
  if (typeof entry.systemMessage === 'string') out.systemMessage = resolveUsageText(entry.systemMessage, topic, warn);
  if (entry.responseSchema) out.responseSchema = resolveSchema(entry.responseSchema, topic) as Record<string, unknown>;
  return out;
}
