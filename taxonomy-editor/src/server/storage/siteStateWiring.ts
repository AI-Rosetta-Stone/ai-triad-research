// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2429 (D-195 c, group 1; design docs/design/site-state-to-blob.md): the one place that builds the site-state module from the environment and hands each WIRED store its
 * `SiteStateStore`. server.ts calls `wireSiteState(process.env)` once at startup, before the first request. A store is added to `WIRED_STORES` by the PR that wires it.
 *
 * Where blob storage is configured (`AZURE_STORAGE_ACCOUNT_URL`), `SITE_STATE_PHASES` must NAME every wired store: a start that leaves one out is refused (a store silently left at
 * phase 0 is what this move must never do; TL ruling t/2429#11 item 1). With no blob storage (desktop, local, CI) no list is needed and every store is a phase-0 pass-through; naming
 * a phase above 0 there is refused by the module itself.
 *
 * t/2429#125: when the server itself wires (no port passed in) and the allowlist is at phase 2 or above, the list is also read shortly after start and then twice a day, so that
 * a quiet site still compares the two copies. A read is all it is; it fails closed with its own WARN like any other.
 *
 * t/2431: the three operator-written lists are configured here too. Their timers start under the same condition, and server.ts awaits `primeOperatorLists()` before it listens,
 * so that from phase 3 no request is answered before the first read (which has a timeout: a hung blob service cannot keep the server from listening).
 */

import { ActionableError } from '../../../../lib/debate/errors.js';
import { SiteState } from './siteStateStore.js';
import { azureStatePortFromEnv, type StateBlobPort } from './siteStatePort.js';
import { userContentContainer } from './userContentContainer.js';
import { configureAllowlistState, getEntries, ALLOWLIST_STORE_NAME } from './allowlistStore.js';
import { authorizedUsersList } from '../authorizedUsers.js';
import { roleRecordsList } from '../roleRecords.js';
import { proxyTiersList } from '../ai/proxyTiers.js';

const OPERATOR_LISTS = [authorizedUsersList, roleRecordsList, proxyTiersList] as const;

/** The stores whose code already goes through the module. */
export const WIRED_STORES: readonly string[] = Object.freeze([ALLOWLIST_STORE_NAME, ...OPERATOR_LISTS.map(l => l.name)]);

/** The first read of every list served from the blob (phase 3+); resolves at once below that. Never rejects. */
export async function primeOperatorLists(): Promise<void> {
  await Promise.all(OPERATOR_LISTS.map(l => l.refresh()));
}

export const EVIDENCE_READ_DELAY_MS = 30_000;
export const EVIDENCE_READ_INTERVAL_MS = 12 * 60 * 60_000;

/** Timers are unref'd: they never keep a process (or a shutdown) waiting. */
function startEvidenceReads(): void {
  const read = (): void => { void getEntries(); }; // getEntries never rejects: it answers [] with a WARN
  setTimeout(read, EVIDENCE_READ_DELAY_MS).unref();
  setInterval(read, EVIDENCE_READ_INTERVAL_MS).unref();
}

/** Names `SITE_STATE_PHASES` gives, without validating them (the module does that). */
function namedStores(phases: string | undefined): Set<string> {
  return new Set((phases ?? '').split(',').map(e => e.split('=')[0]!.trim()).filter(n => n !== ''));
}

export function wireSiteState(env: NodeJS.ProcessEnv = process.env, port: StateBlobPort | null | undefined = undefined): SiteState {
  const blob = port === undefined ? azureStatePortFromEnv(env, userContentContainer(env)) : port;
  const phases = env.SITE_STATE_PHASES;
  if (blob) {
    const named = namedStores(phases);
    const missing = WIRED_STORES.filter(n => !named.has(n));
    if (missing.length > 0) {
      throw new ActionableError({
        goal: 'Start with the site-state stores', problem: `blob storage is configured but SITE_STATE_PHASES does not name the wired store(s): ${missing.join(', ')}`,
        location: 'server/storage/siteStateWiring.ts -> wireSiteState', nextSteps: [`Set SITE_STATE_PHASES on the revision, for example ${missing.map(n => `${n}=0`).join(',')} (deploy/azure/main.bicep)`],
      });
    }
  }
  const state = new SiteState({ port: blob, ...(phases === undefined ? {} : { phases }) });
  configureAllowlistState(state.store(ALLOWLIST_STORE_NAME));
  if (port === undefined && state.store(ALLOWLIST_STORE_NAME).phase >= 2) startEvidenceReads();
  for (const list of OPERATOR_LISTS) {
    list.configure(state.store(list.name));
    if (port === undefined) list.start();
  }
  return state;
}
