// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2174 R1: the ONE-TIME conversion of today's role lists into role records. Pure: it takes the list texts as arguments (the
// CLI gets them from the environment or explicit flags, never from a file in the repo) and returns the file body plus counts.
// No default is applied when the records are read; this script is the only place a topic is chosen for an existing entry.

import { ROLE_RECORDS_VERSION, type RoleRecord } from './roleRecords.js';

export interface ConvertInput {
  /** The ADMIN_USERS text: comma-separated, idp-qualified stable ids. */
  adminUsers: string | undefined;
  /** The READ_ONLY_PRINCIPALS text: comma-separated `idp:principalName`. */
  readOnlyPrincipals: string | undefined;
  /** Per-person tiers that already carry an idp-qualified id. proxy-tiers.json users do not (name, emails, github), so the CLI passes none; R2 names them. */
  tiers?: readonly { person: string; tier: string }[];
  /** The topic every converted entry is placed on: the default (AI) topic. */
  defaultTopic: string;
}

export interface ConvertResult {
  file: { version: typeof ROLE_RECORDS_VERSION; records: RoleRecord[] };
  counts: { admin: number; readOnly: number; tier: number; skippedBare: number; skippedEmpty: number; duplicates: number };
}

function entries(text: string | undefined): string[] {
  if ((text ?? '').trim() === '') return [];
  return (text ?? '').split(',').map(s => s.trim().toLowerCase());
}

/** Deterministic: sorted, deduplicated, lowercased (the env lists are matched lowercased). A bare entry never matched, so it is skipped and counted. */
export function convertRoleLists(input: ConvertInput): ConvertResult {
  const counts = { admin: 0, readOnly: 0, tier: 0, skippedBare: 0, skippedEmpty: 0, duplicates: 0 };
  const seen = new Set<string>();
  const records: RoleRecord[] = [];
  const add = (person: string, role: string, kind: 'admin' | 'readOnly' | 'tier'): void => {
    const key = JSON.stringify([person, role]);
    if (seen.has(key)) { counts.duplicates++; return; }
    seen.add(key);
    records.push({ person, topic: input.defaultTopic, role });
    counts[kind]++;
  };
  const take = (text: string | undefined, role: string, kind: 'admin' | 'readOnly'): void => {
    for (const e of entries(text)) {
      if (e === '') { counts.skippedEmpty++; continue; }
      if (!e.includes(':')) { counts.skippedBare++; continue; }
      add(e, role, kind);
    }
  };
  take(input.adminUsers, 'admin', 'admin');
  take(input.readOnlyPrincipals, 'read-only', 'readOnly');
  for (const t of input.tiers ?? []) {
    const person = t.person.trim().toLowerCase();
    if (!person.includes(':')) { counts.skippedBare++; continue; }
    add(person, `tier:${t.tier}`, 'tier');
  }
  records.sort((a, b) => (a.person + '\n' + a.role < b.person + '\n' + b.role ? -1 : a.person + '\n' + a.role > b.person + '\n' + b.role ? 1 : 0));
  return { file: { version: ROLE_RECORDS_VERSION, records }, counts };
}
