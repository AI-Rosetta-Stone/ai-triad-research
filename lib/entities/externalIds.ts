// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Curated external ids for entities (t/1411): Wikidata QIDs from an offline, hand-checked list. No lookup at run time,
 * nothing paid. An entity with no entry has no verified QID.
 */

import data from './entityExternalIds.json' with { type: 'json' };

interface ExternalIdsFile {
  wikidata: Record<string, { qid: string; label: string }>;
}

const FILE = data as unknown as ExternalIdsFile;

export const WIKIDATA_QID = /^Q[1-9][0-9]*$/;
export const isWikidataQid = (s: string): boolean => WIKIDATA_QID.test(s);

/** The curated Wikidata QID of an entity id (e.g. 'ent-132'), or undefined when none is verified. */
export function wikidataQid(entityId: string): string | undefined {
  return FILE.wikidata[entityId]?.qid;
}

/** The Wikidata URL of a QID. */
export const wikidataUrl = (qid: string): string => `https://www.wikidata.org/wiki/${qid}`;

/** Every curated entity id, for tests and reports. */
export const curatedWikidataEntities = (): string[] => Object.keys(FILE.wikidata);
