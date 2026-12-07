// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Entity-mention bridge for PowerShell (t/1459, t/1453#8, enrichment pass E4). One long-lived process per pass run:
 *
 *   npx tsx lib/entities/cli.ts --entities <entities.json> [--statuses approved,proposed]
 *
 * JSON lines on stdin and stdout (protocol: lib/claims/jsonLinesBridge.ts; the reply echoes the request id).
 *
 *   request  { "id": "<doc id>", "text": "<canonical.txt>" }
 *   reply    { "id", "resolver_version", "config_hash", "nfc_changed", "hits": [
 *              { "start", "end", "quote", "surface", "entity_id", "entity_type", "match_mode" } ] }
 *
 * OFFSETS are UTF-16 code units (the JS and .NET string index; a non-BMP character such as an emoji counts 2) into the
 * NFC-canonical form of `text` (the entity-mention geometry invariant, t/1893#4). `nfc_changed` is true when `text` was
 * not already NFC: the caller must then apply the offsets to the NFC form (canonical.txt is normally NFC already).
 * `end` is exclusive: text.substring(start, end) === quote.
 *
 * The matching rule is the shipped alias policy (aliasPolicy.json: common words exact-case, a stop list) over the
 * registry's entities in the given statuses (default: approved). `resolver_version` hashes the source files and the
 * policy that decide a hit; `config_hash` hashes the in-scope surfaces, their modes and the statuses, so a registry edit
 * shows up. A request `{ "id", "op": "info" }` returns the two versions and the entity count without scanning.
 * LAUNCHING: pass an ABSOLUTE path to this file (`npx tsx <relative path>` resolves against the pnpm workspace root, not the
 * cwd), and on Windows start npx.cmd by its full path (a bare name dies with MODULE_NOT_FOUND on npm-prefix.js; PowerShell p/95#60).
 * Exit codes: 0 stdin closed, 2 refused at startup (bad path or file), 1 unexpected error.
 */

import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { ActionableError } from '../debate/errors.js';
import { argOf, BridgeRequestError, routeLogsToStderr, serveLines, type BridgeHandler } from '../claims/jsonLinesBridge.js';
import { ALIAS_POLICY, matchMode, type AliasPolicy } from './aliasPolicy.js';
import { buildAliasMatchers, scanAliases, type AliasMatcher, type AliasSource } from './aliasScan.js';

export interface RegistryEntity extends AliasSource {
  entity_type?: string;
}

/** The files whose content decides a hit. */
export const SOURCE_FILES = ['aliasScan.ts', 'aliasPolicy.ts', 'aliasPolicy.json', 'nameResolver.ts'];

const sha12 = (h: ReturnType<typeof createHash>): string => h.digest('hex').slice(0, 12);

export function resolverVersion(sourceDir: string = path.dirname(fileURLToPath(import.meta.url))): string {
  const h = createHash('sha256');
  for (const f of SOURCE_FILES) {
    const p = path.join(sourceDir, f);
    if (!fs.existsSync(p)) {
      throw new ActionableError({ goal: 'Compute the entity resolver version', problem: `hashed source ${f} not found in ${sourceDir}`, location: 'entities/cli.resolverVersion', nextSteps: ['Run from a checkout that has lib/entities'] });
    }
    h.update(f).update(fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n'));
  }
  return `alias:${sha12(h)}`;
}

export interface EntityBridge {
  handler: BridgeHandler;
  resolverVersion: string;
  configHash: string;
  matchers: number;
}

/** The request handler over a registry (pure given its inputs: tests drive it without a process). */
export function createEntityBridge(entities: readonly RegistryEntity[], opts: { statuses?: readonly string[]; policy?: AliasPolicy; version?: string } = {}): EntityBridge {
  const statuses = opts.statuses ?? ['approved'];
  const policy = opts.policy ?? ALIAS_POLICY;
  const matchers: AliasMatcher[] = buildAliasMatchers(entities, { statuses, policy });
  const typeOf = new Map(entities.map((e) => [e.id, e.entity_type ?? null]));
  const version = opts.version ?? resolverVersion();
  const configHash = sha12(
    createHash('sha256').update(JSON.stringify({ statuses: [...statuses].sort(), surfaces: matchers.map((m) => [m.ref, m.surface, m.mode]).sort() })),
  );
  const handler: BridgeHandler = async (req) => {
    if (req.op === 'info') return { resolver_version: version, config_hash: configHash, entities: entities.length, matchers: matchers.length };
    if (req.op !== undefined && req.op !== 'scan') throw new BridgeRequestError('unknown_op', `unknown op "${String(req.op)}" (scan or info)`);
    if (typeof req.text !== 'string') throw new BridgeRequestError('invalid_request', 'the request needs a string "text"');
    const nfc = req.text.normalize('NFC');
    const hits = scanAliases(req.text, matchers).map((h) => ({
      start: h.offset,
      end: h.offset + h.length,
      quote: h.quote,
      surface: h.surface,
      entity_id: h.ref,
      entity_type: typeOf.get(h.ref) ?? null,
      match_mode: matchMode(h.surface, policy),
    }));
    return { resolver_version: version, config_hash: configHash, nfc_changed: nfc !== req.text, hits };
  };
  return { handler, resolverVersion: version, configHash, matchers: matchers.length };
}

function loadEntities(file: string): RegistryEntity[] {
  if (!fs.existsSync(file)) {
    throw new ActionableError({ goal: 'Start the entity bridge', problem: `${file} does not exist`, location: 'entities/cli', nextSteps: ['Pass --entities <path to entities.json>'] });
  }
  const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as { entities?: RegistryEntity[] } | RegistryEntity[];
  const list = Array.isArray(raw) ? raw : raw.entities;
  if (!Array.isArray(list)) {
    throw new ActionableError({ goal: 'Start the entity bridge', problem: `${file} has no "entities" array`, location: 'entities/cli', nextSteps: ['Pass the registry file (taxonomy/Origin/entities.json)'] });
  }
  return list;
}

/** Run the bridge; returns the exit code (never calls process.exit, so tests can drive it). */
export async function runCli(argv: readonly string[], io: { input?: NodeJS.ReadableStream; write?: (line: string) => void } = {}): Promise<number> {
  try {
    const file = argOf(argv, 'entities');
    if (!file) {
      throw new ActionableError({ goal: 'Start the entity bridge', problem: '--entities is required', location: 'entities/cli', nextSteps: ['npx tsx lib/entities/cli.ts --entities <entities.json>'] });
    }
    const statuses = argOf(argv, 'statuses')?.split(',').map((s) => s.trim()).filter(Boolean);
    const bridge = createEntityBridge(loadEntities(path.resolve(file)), { statuses });
    console.error(`entities/cli: ready, ${bridge.matchers} matchers, resolver_version ${bridge.resolverVersion}, config_hash ${bridge.configHash}`);
    const rl = readline.createInterface({ input: io.input ?? process.stdin, crlfDelay: Infinity });
    await serveLines(rl, io.write ?? ((l) => process.stdout.write(`${l}\n`)), bridge.handler);
    return 0;
  } catch (e) {
    if (e instanceof ActionableError) {
      console.error(`entities/cli: ${e.problem}. Next: ${e.nextSteps.join('; ')}`);
      return 2;
    }
    console.error(`entities/cli: ${(e as Error).stack ?? String(e)}`);
    return 1;
  }
}

if (path.resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  routeLogsToStderr(); // stdout is the protocol; a dependency's console.log must not corrupt it
  void runCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
