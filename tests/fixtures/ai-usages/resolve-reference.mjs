// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2756: the REFERENCE resolver for the placeholder contract in ai-usages.json (t/2756#4, amendments #6 and #9). It is the executable
// statement of the contract the two real readers (lib/ai-client/usageTypes.ts, t/2769; scripts/AITriad/Private/UsageRegistry.ps1, t/2768)
// must match; the readers' own tests compare against ai-topic-golden.json. Pure: no I/O, no environment.
//
// topic: { id, domainPhrase, camps: [{ key, description? }], campWorldview?: { <key>: text } , builtinWorldview?: { <key>: text } }
// `builtinWorldview` is set only for the built-in AI topic (Shared Lib's BUILTIN_AI_CAMP_WORLDVIEW).

const WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
const word = (n) => (Number.isInteger(n) && n >= 0 && n < WORDS.length ? WORDS[n] : String(n));
const LAYERS = 3; // belief, desire, intention: platform-fixed

/** { text, warnings }. `warn` collects WARN lines instead of printing. */
export function worldviews(topic, warnings) {
  const keys = topic.camps.map((c) => c.key);
  let pairs;
  if (topic.campWorldview) pairs = keys.map((k) => [k, topic.campWorldview[k]]);
  else if (topic.builtinWorldview) pairs = keys.map((k) => [k, topic.builtinWorldview[k]]);
  else {
    warnings.push(`WARN: campWorldview absent for ${topic.id}; camp descriptions used`);
    pairs = topic.camps.map((c) => [c.key, c.description]);
  }
  for (const [k, t] of pairs) if (typeof t !== 'string' || !t.trim()) throw new Error(`camp "${k}" of topic ${topic.id} has neither campWorldview text nor a description`);
  return ` (${pairs.map(([k, t]) => `${k}: ${t}`).join('; ')})`;
}

function token(name, filters, topic, warnings) {
  let out;
  if (name === 'camps.keys') out = topic.camps.map((c) => c.key).join(', ');
  else if (name === 'camps.count') out = word(topic.camps.length);
  else if (name === 'camps.count*3') out = word(topic.camps.length * LAYERS);
  else if (name === 'camps.worldviews') out = worldviews(topic, warnings);
  else if (name === 'domainPhrase') out = topic.domainPhrase;
  else throw new Error(`unknown token {{${name}}}`);
  for (const f of filters) {
    if (f === 'hyphen') out = out.replace(/\s+/g, '-');
    else if (f === 'indef') out = `${/^[aeiou]/i.test(out) ? 'an' : 'a'} ${out}`;
    else throw new Error(`unknown filter ${f} on {{${name}}}`);
  }
  return out;
}

/** Only `{{camps.*}}` and `{{domainPhrase*}}` are ours; any other `{{x}}` is a runtime variable and stays. */
export function resolveText(text, topic, warnings) {
  return text.replace(/\{\{((?:camps\.|domainPhrase)[^}|]*)((?:\|[a-z]+)*)\}\}/g, (_, name, f) => token(name, f ? f.slice(1).split('|') : [], topic, warnings));
}

function resolveSchema(node, topic) {
  if (Array.isArray(node)) return node.flatMap((v) => (v === '$campKeys' ? topic.camps.map((c) => c.key) : [resolveSchema(v, topic)]));
  if (node && typeof node === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(node)) {
      if (k === 'properties' && v && typeof v === 'object' && '$perCamp' in v) {
        for (const [pk, pv] of Object.entries(v)) {
          if (pk === '$perCamp') for (const c of topic.camps) out.properties = { ...(out.properties ?? {}), [c.key]: resolveSchema(structuredClone(pv), topic) };
          else out.properties = { ...(out.properties ?? {}), [pk]: resolveSchema(pv, topic) };
        }
      } else out[k] = resolveSchema(v, topic);
    }
    return out;
  }
  return node;
}

/** The resolved usage entry: systemMessage tokens expanded, responseSchema `$perCamp` and `$campKeys` expanded; everything else untouched. */
export function resolveUsage(entry, topic) {
  const warnings = [];
  const out = { ...entry };
  if (typeof entry.systemMessage === 'string') out.systemMessage = resolveText(entry.systemMessage, topic, warnings);
  if (entry.responseSchema) out.responseSchema = resolveSchema(entry.responseSchema, topic);
  return { usage: out, warnings };
}
