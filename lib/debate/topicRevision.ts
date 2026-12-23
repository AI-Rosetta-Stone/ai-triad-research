// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2821 (t/2742#4): the behaviour revision a debate is recorded under is the platform's revision composed with the topic's prompt inputs:
// the manifest fields a prompt reads, the resolved personas, and the pack's wording slots the debate engine uses. Node only (node:crypto);
// a browser receives the value with the resolved personas and computes nothing.

import { createHash } from 'node:crypto';
import type { TopicContext } from '../topic/browser.js';
import { WORDING_SLOTS } from '../topic/wording.js';
import { BEHAVIOUR_REVISION } from './calibrationLogger/behaviourRevision.generated.js';
import { resolvePersonaDocuments, type PersonaReader, type PersonaResolveOptions, type ResolvedPersonaSet } from './personaResolver.js';

/** The pack paths of each camp's personas: a page has no pack layout, so it reads here which `provenance` entry is whose. */
export type PersonaPaths = Record<string, { default: string; variants: Record<string, string> }>;

export interface TopicPersonas extends ResolvedPersonaSet { behaviourRevision: string; files: PersonaPaths }

/** Sorted by key, so a reformatted or reordered source gives the same bytes. */
function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value as Record<string, unknown>).sort().map(k => [k, stable((value as Record<string, unknown>)[k])]));
  }
  return value;
}

/** The prompt-input wording slots the debate engine reads (the registry's `usedBy`); page copy, validation data and PowerShell-only slots do not move it. */
const ENGINE_SLOTS = WORDING_SLOTS.filter(s => s.promptInput && s.usedBy.some(u => u.startsWith('lib/debate')));

/** 12 hex of the composite, keeping the platform value's `+dirty` / `+nogit` state; an `unknown` platform stays `unknown`. */
export function topicBehaviourRevision(ctx: TopicContext, normalizedFiles: ResolvedPersonaSet['normalizedFiles'], platform: string = BEHAVIOUR_REVISION): string {
  const [hex, state] = platform.split('+');
  if (!/^[0-9a-f]{12}$/.test(hex)) return platform;
  const manifest = {
    name: ctx.name, issue: ctx.issue, domainPhrase: ctx.domainPhrase,
    camps: ctx.camps.map(c => ({ key: c.key, label: c.label, role: c.role, description: c.description, variants: c.variants.map(v => ({ id: v.id, label: v.label, description: v.description })) })),
  };
  const slots = Object.fromEntries(ENGINE_SLOTS.flatMap(s => { const value = ctx.wording(s.id); return value === undefined ? [] : [[s.id, value]]; }));
  const composite = createHash('sha256').update(JSON.stringify(stable([hex, manifest, normalizedFiles, slots]))).digest('hex').slice(0, 12);
  return state ? `${composite}+${state}` : composite;
}

/** Resolve a topic's personas (see resolvePersonaDocuments) together with the revision a debate under them is recorded with. */
export function resolveTopicPersonas(ctx: TopicContext, read: PersonaReader, options?: PersonaResolveOptions): TopicPersonas {
  const set = resolvePersonaDocuments(ctx, read, options);
  const files: PersonaPaths = Object.fromEntries(ctx.camps.map(c => [c.key, { default: c.persona, variants: Object.fromEntries(c.variants.map(v => [v.id, v.persona])) }]));
  return { ...set, behaviourRevision: topicBehaviourRevision(ctx, set.normalizedFiles), files };
}
