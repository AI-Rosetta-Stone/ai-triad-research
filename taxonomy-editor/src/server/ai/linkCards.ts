// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1621 (t/1616 C, HLD §5, §10.3): resolved link cards for the glossary GETs. Debate Engine's resolveLinkCard (t/1619) is the ONLY
// thing that builds a card (a positive allowlist of named fields per kind); this layer never copies a registry record. A link that
// does not resolve, or whose registry failed to load, is found:false with a WARN (throttled to one per ref per minute so a broken ref
// cannot flood the log) and never an error: a failing registry must not turn a glossary GET into a 5xx. The public community GET calls
// cardsFor too (Community owns that route).

import { entryLink, resolveLinkCard, type LinkCard } from '../../../../lib/debate/glossaryLinks.js';
import type { DebateGlossaryEntry } from '../../../../lib/debate/debateGlossary.js';
import { loadServerRegistries, productionLinkRegistryReaders, type LinkRegistryReaders } from './linkRegistries.js';
import { LINK_KINDS, type LinkKind } from '../../../../lib/linkTargets/types.js';
import { log } from '../logger.js';

const WARN_EVERY_MS = 60_000;
const warned = new Map<string, number>();

function warnOncePerMinute(ref: string, message: string, now: number): void {
  const last = warned.get(ref);
  if (last !== undefined && now - last < WARN_EVERY_MS) return;
  if (warned.size > 2_000) warned.clear();
  warned.set(ref, now);
  log.api.warn({ component: 'glossary-cards', ref: ref.slice(0, 120) }, message.slice(0, 300));
}

/** An entry with the card its link resolves to, next to it. An entry with no link is returned as it is. */
export type EntryWithCard<E> = E & { card?: LinkCard };

/**
 * The entries with a resolved card beside each linked one. Registries are loaded once per call, only for the kinds the entries use.
 * Never throws.
 */
export async function cardsFor<E extends Pick<DebateGlossaryEntry, 'link' | 'entity_ref'>>(
  entries: readonly E[],
  readers: LinkRegistryReaders = productionLinkRegistryReaders(),
  now: number = Date.now(),
): Promise<Array<EntryWithCard<E>>> {
  const links = entries.map((e) => entryLink(e));
  const kinds = [...new Set(links.flatMap((l) => (l ? [l.kind] : [])))].filter((k): k is LinkKind => (LINK_KINDS as readonly string[]).includes(k));
  if (kinds.length === 0) return entries.map((e) => ({ ...e }));
  let lookups: Awaited<ReturnType<typeof loadServerRegistries>>['lookups'] = {};
  try { lookups = (await loadServerRegistries(readers, kinds, now)).lookups; } catch (err) {
    log.api.warn({ component: 'glossary-cards', err: String(err).slice(0, 120) }, 'Glossary cards: the registries could not be loaded; every linked term renders without a card');
  }
  return entries.map((e, i) => {
    const link = links[i];
    if (!link) return { ...e };
    const card = resolveLinkCard(link, lookups, (msg) => warnOncePerMinute(`${link.kind}:${link.id}`, msg, now));
    return { ...e, card };
  });
}

/** Test seam. */
export function _resetCardWarnThrottleForTest(): void { warned.clear(); }
