// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3682: the refresh's model lists for OpenAI, Kimi (moonshot) and xAI, which all answer `{ data: [{ id }] }`.
// Each list is cut to the text chat models our providers can call; the refresh's family rule then keeps the newest.
// A model that is already registered is returned as registered, so its hand-set label, id and other fields stand.

import { ActionableError } from '../debate/errors.js';
import { getGlobalRecorder } from '../flight-recorder/index.js';
import { familyOf } from './refreshPolicy.js';
import type { ModelEntry } from './modelDiscovery.js';

export type ListedBackend = 'openai' | 'moonshot' | 'xai';

interface Vendor {
  name: string;
  url: string;
  /** A text chat model our provider code can call. */
  isChat: (id: string) => boolean;
  friendlyId: (id: string) => string;
  /** Fields a model needs on the day it is added, without which its calls fail. */
  newFields?: Readonly<Record<string, number>>;
  /** Leave out a new id the family rule can't read: OpenAI lists dozens. Elsewhere such an id is offered. */
  readableOnly?: boolean;
}

/** `-latest` is a second name for a listed model; `-YYYY-MM-DD` and `-MMDD` are dated copies. */
const COPY_RE = /-latest$|-\d{4}-\d{2}-\d{2}$|-\d{4}$/;
/** Not text chat, or a coding agent. */
const NOT_CHAT_RE = /image|imagine|video|tts|audio|voice|realtime|transcribe|embed|moderation|search|instruct|code/;

const VENDORS: Readonly<Record<ListedBackend, Vendor>> = {
  openai: {
    name: 'OpenAI',
    url: 'https://api.openai.com/v1/models',
    // Only the numbered `gpt-` and `o` lines: the rest of the catalog is image, speech, embedding and legacy models.
    isChat: (id) => /^(gpt-\d|o\d)/.test(id) && !NOT_CHAT_RE.test(id) && !/turbo|deep-research|computer-use/.test(id),
    friendlyId: (id) => `openai-${id}`,
    readableOnly: true,
  },
  moonshot: {
    name: 'Kimi',
    url: 'https://api.moonshot.ai/v1/models',
    isChat: (id) => id.startsWith('kimi-') && !NOT_CHAT_RE.test(id),
    friendlyId: (id) => `moonshot-${id}`,
    // Kimi rejects any other temperature, and its reasoning models are slow (t/3682).
    newFields: { fixedTemperature: 1, minTimeoutMs: 400_000 },
  },
  xai: {
    name: 'xAI',
    url: 'https://api.x.ai/v1/models',
    isChat: (id) => id.startsWith('grok-') && !NOT_CHAT_RE.test(id),
    friendlyId: (id) => `xai-${id.replace(/\./g, '-')}`,
  },
};

async function listIds(vendor: Vendor, apiKey: string): Promise<string[]> {
  const resp = await fetch(vendor.url, { headers: { Authorization: `Bearer ${apiKey}` } });
  const fail = (problem: string): ActionableError => new ActionableError({
    goal: `Discover available ${vendor.name} models`,
    problem,
    location: 'vendorListDiscovery.listIds',
    nextSteps: ['Check your API key is valid', 'Verify network connectivity', 'The API may be temporarily unavailable'],
  });
  if (!resp.ok) throw fail(`${vendor.name} models API returned HTTP ${resp.status}: ${(await resp.text()).slice(0, 200)}`);
  const json = await resp.json() as { data?: { id?: unknown }[] };
  // A reply that is not a list must not read as "the vendor has nothing".
  if (!Array.isArray(json.data)) throw fail(`${vendor.name} models API answered without a model list`);
  return json.data.map((m) => m.id).filter((id): id is string => typeof id === 'string');
}

const labelOf = (id: string): string => id.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()).replace(/^Gpt /, 'GPT-');

function warnUnread(vendor: Vendor, ids: readonly string[]): void {
  if (ids.length === 0) return;
  const message = `Model refresh did not offer ${ids.length} ${vendor.name} model(s) whose name it cannot read a version from: ${[...ids].sort().join(', ')}`;
  console.warn(`[ModelDiscovery] ${message}`);
  getGlobalRecorder()?.record({ type: 'system.error', component: 'model-discovery-refresh', level: 'warn', message, data: { unread: ids.length } });
}

/** The vendor's chat models as registry entries. `rawIds` gets every listed id, before any cut (t/4199). */
export async function discoverListedModels(
  backend: ListedBackend,
  apiKey: string,
  registered: readonly ModelEntry[],
  rawIds?: Set<string>,
): Promise<ModelEntry[]> {
  const vendor = VENDORS[backend];
  const listed = await listIds(vendor, apiKey);
  for (const id of listed) rawIds?.add(id);
  const known = new Map(registered.filter((m) => m.backend === backend).map((m) => [m.apiModelId, m]));
  const unread: string[] = [];
  const models: ModelEntry[] = [];
  for (const id of listed.filter((name) => !COPY_RE.test(name) && vendor.isChat(name))) {
    const prior = known.get(id);
    if (prior) models.push(prior);
    else if (vendor.readableOnly && !familyOf({ id: vendor.friendlyId(id), apiModelId: id, backend })) unread.push(id);
    else models.push({ id: vendor.friendlyId(id), apiModelId: id, label: labelOf(id), backend, ...vendor.newFields });
  }
  warnUnread(vendor, unread);
  return models;
}
