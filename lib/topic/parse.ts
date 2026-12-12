// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * The ONE version policy for a topic manifest (ADR-0002 decision 3, design t/1943#2 section 3). Every TypeScript reader goes
 * through here; PowerShell follows the same table through the JSON Schema and the shared vectors.
 *
 *   not an object / packFormat missing or not a positive integer   refused, never guess a version
 *   packFormat newer than TOPIC_PACK_FORMAT                         refused with an ActionableError, never a best-effort read
 *   packFormat older                                                migrated at read time (MIGRATIONS; empty in v1)
 *   same major                                                      full parse, unknown fields kept, defaults filled
 */

import { ActionableError } from '../debate/errors.js';
import { TOPIC_PACK_FORMAT, TopicManifestSchema, type TopicErrorCode, type TopicManifest } from './schema.js';

/** Migrations by the format they read: MIGRATIONS[n] turns a format-n manifest into a format n+1 one. Empty until a v2 exists. */
export const MIGRATIONS: Record<number, (raw: Record<string, unknown>) => Record<string, unknown>> = {};

export interface TopicIssue { code: TopicErrorCode; path: string; message: string }
export type TopicParseResult = { ok: true; manifest: TopicManifest } | { ok: false; issues: TopicIssue[] };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const pathText = (p: readonly PropertyKey[]): string => p.map((x) => (typeof x === 'number' ? `[${x}]` : `.${String(x)}`)).join('').replace(/^[.]/, '');
const fail = (code: TopicErrorCode, message: string): TopicParseResult => ({ ok: false, issues: [{ code, path: '', message }] });

/** The version policy and the schema, as data: never throws. The vectors and the loader use this. */
export function parseTopicManifestResult(raw: unknown): TopicParseResult {
  if (!isObject(raw)) return fail('manifest_not_object', 'the manifest must be a JSON object');
  const fmt = raw.packFormat;
  if (fmt === undefined) return fail('pack_format_missing', 'packFormat is missing');
  if (typeof fmt !== 'number' || !Number.isInteger(fmt) || fmt < 1) return fail('pack_format_invalid', 'packFormat must be a positive integer');
  if (fmt > TOPIC_PACK_FORMAT) return fail('pack_format_newer', `packFormat ${fmt} is newer than this build reads (${TOPIC_PACK_FORMAT})`);
  let current: Record<string, unknown> = raw;
  for (let n = fmt; n < TOPIC_PACK_FORMAT; n++) {
    const migrate = MIGRATIONS[n];
    if (!migrate) return fail('pack_format_invalid', `no migration from packFormat ${n}`);
    current = migrate(current);
  }
  const parsed = TopicManifestSchema.safeParse(current);
  if (parsed.success) return { ok: true, manifest: parsed.data };
  return {
    ok: false,
    issues: parsed.error.issues.map((i) => {
      const custom = (i as { params?: { topicCode?: TopicErrorCode } }).params?.topicCode;
      return { code: custom ?? 'schema_invalid', path: pathText(i.path), message: i.message };
    }),
  };
}

/** Parse or throw an ActionableError (code = the first issue's code; up to 10 issues in the problem). */
export function parseTopicManifest(raw: unknown, source: string): TopicManifest {
  const r = parseTopicManifestResult(raw);
  if (r.ok) return r.manifest;
  const shown = r.issues.slice(0, 10).map((i) => (i.path ? `${i.path}: ${i.message}` : i.message));
  throw new ActionableError({
    goal: `Read the topic manifest ${source}`,
    problem: `${r.issues.length} problem(s): ${shown.join('; ')}${r.issues.length > 10 ? '; …' : ''}`,
    location: source,
    nextSteps: [
      r.issues[0].code === 'pack_format_newer' ? 'Update the platform to a build that reads this pack format, or use an older pack.' : 'Fix the manifest (see taxonomy/schemas/topic.schema.json and docs/design/HLD-platform-topic-separation.md).',
      'The pack format and the manifest fields are described in the HLD section "The topic manifest".',
    ],
    code: r.issues[0].code,
  });
}
