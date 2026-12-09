// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Build the claim index (t/1762) from every document's CURRENT claims run.
 *
 *   node lib/claims/claimIndexCli.ts --data-root <dir> [--out <dir>] [--batch-size 64]
 *
 * Per document, `claims/v2/<doc>/current.json` names the run. A run is used only when its manifest says it finished,
 * did not abort and passed its checks (the same completeness rules documentEvidence applies); anything else is skipped
 * with a WARN naming the document and the reason. This reader does not re-verify canonical.txt hashes (documentEvidence
 * does that at serving time). The index goes to <data root>/cache/claim-index/<indexVersion>/ unless --out is given.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildClaimIndex, type RawClaim } from './claimIndex.js';

interface RunManifest { finished_at?: string | null; aborted?: unknown; checks?: { passed?: boolean } }

/** The claims of one document's current run, or the reason it is not usable. */
function readRun(docDir: string): { claims: RawClaim[] } | { skip: string } {
  const curFile = path.join(docDir, 'current.json');
  if (!fs.existsSync(curFile)) return { skip: 'no current.json' };
  const runId = (JSON.parse(fs.readFileSync(curFile, 'utf-8')) as { run_id?: unknown }).run_id;
  if (typeof runId !== 'string' || runId === '') return { skip: 'current.json names no run_id' };
  const runDir = path.join(docDir, 'runs', runId);
  const manifestFile = path.join(runDir, 'manifest.json');
  const claimsFile = path.join(runDir, 'claims.jsonl');
  if (!fs.existsSync(manifestFile) || !fs.existsSync(claimsFile)) return { skip: `run ${runId} has no manifest.json or claims.jsonl` };
  const m = JSON.parse(fs.readFileSync(manifestFile, 'utf-8')) as RunManifest;
  if (m.aborted) return { skip: `run ${runId} aborted` };
  if (!m.finished_at) return { skip: `run ${runId} has no finished_at` };
  if (m.checks?.passed !== true) return { skip: `run ${runId} did not pass its checks` };
  const claims = fs.readFileSync(claimsFile, 'utf-8').split('\n').filter((l) => l.trim() !== '').map((l) => JSON.parse(l) as RawClaim);
  return { claims };
}

/** The claims of every document's current, finished, checked run. Skipped documents are reported through `warn`. */
export function readCurrentRunClaims(dataRoot: string, warn: (line: string) => void = (l) => console.warn(l)): RawClaim[] {
  const base = path.join(dataRoot, 'claims', 'v2');
  if (!fs.existsSync(base)) return [];
  const out: RawClaim[] = [];
  for (const doc of fs.readdirSync(base).sort()) {
    const docDir = path.join(base, doc);
    if (!fs.statSync(docDir).isDirectory()) continue;
    try {
      const r = readRun(docDir);
      if ('skip' in r) warn(`WARN claimIndex: skipping ${doc}: ${r.skip}`);
      else out.push(...r.claims);
    } catch (e) {
      warn(`WARN claimIndex: skipping ${doc}: unreadable (${e instanceof Error ? e.message : String(e)})`);
    }
  }
  return out;
}

export interface CliArgs { dataRoot: string; out: string; batchSize: number }

export function parseCliArgs(argv: string[]): CliArgs | string {
  let dataRoot: string | undefined;
  let out: string | undefined;
  let batchSize = 64;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = (): string | undefined => argv[++i];
    if (a === '--data-root') dataRoot = val();
    else if (a === '--out') out = val();
    else if (a === '--batch-size') batchSize = Number(val());
    else return `unknown argument ${a}`;
  }
  if (!dataRoot) return '--data-root is required';
  if (!Number.isInteger(batchSize) || batchSize < 1) return '--batch-size must be a positive integer';
  return { dataRoot, out: out ?? path.join(dataRoot, 'cache', 'claim-index'), batchSize };
}

export async function runClaimIndexCli(argv: string[], print: (s: string) => void = (s) => process.stdout.write(s)): Promise<number> {
  const args = parseCliArgs(argv);
  if (typeof args === 'string') { print(`${JSON.stringify({ error: args })}\n`); return 3; }
  const claims = readCurrentRunClaims(args.dataRoot);
  const { computeEmbeddings } = await import('../embeddings/onnxEmbedding.js'); // loaded only when a build really runs
  const result = await buildClaimIndex(claims, (texts) => computeEmbeddings(texts), { outDir: args.out, batchSize: args.batchSize });
  print(`${JSON.stringify(result)}\n`);
  return 0;
}

if (path.resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  runClaimIndexCli(process.argv.slice(2)).then((code) => process.exit(code), (e: unknown) => { console.error(e instanceof Error ? e.message : String(e)); process.exit(1); });
}
