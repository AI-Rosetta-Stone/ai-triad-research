// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2387 (t/2381 P1, INCIDENT t/2379): pull ONE external CI image by DIGEST from an ordered list of sources and retag it to the name the job expects.
//   node operations/devops/ci-pull-image.mjs --image buildkit [--data .github/ci/image-sources.json] [--retries 3] [--delay-ms 3000]
// Sources come from .github/ci/image-sources.json, in order (mirror.gcr.io, docker.io, the GHCR copy). The digest is the same for every source, so any source gives byte-identical content and a
// fallback cannot change what is built. Each source gets `--retries` attempts. A source marked "planned" is skipped with a WARN. When any source AFTER the first is used, the script prints
//   CI-IMAGE-FALLBACK <id> preferred <source> failed (<reason>); pulled from <source>
// (as a ::warning:: annotation too when GITHUB_ACTIONS=true): a mirror CACHE MISS counts as a failure of the first source, so it is a fallback like any other (TL ruling t/2381#3).
// It fails (exit 1) only when ALL sources fail, with ONE ActionableError that lists every source and its error. Exit 2 = bad arguments or data file.
// NOT wired into any workflow in P1. The exec, sleep and clock are injectable, so the tests need no docker.

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { validateSourcesData } from './ci-image-pins.mjs';

export const DEFAULT_DATA = '.github/ci/image-sources.json';
const LOCATION = 'operations/devops/ci-pull-image.mjs';

export function actionableError({ goal, problem, location = LOCATION, nextSteps }) {
  const e = new Error(`Goal: ${goal}\nProblem: ${problem}\nLocation: ${location}\nNext Steps:\n${nextSteps.map((s) => `  - ${s}`).join('\n')}`);
  e.actionable = true;
  return e;
}

/** PURE. Why a pull failed, in a few words: a mirror cache miss, a rate limit, a network failure, or the first line of the error. */
export function classifyPullError(text) {
  const t = String(text ?? '');
  if (/manifest unknown|not found|name unknown|404/i.test(t)) return 'cache miss or not found (manifest unknown)';
  if (/toomanyrequests|too many requests|rate limit|429/i.test(t)) return 'rate limited (429)';
  if (/timeout|timed out|deadline exceeded|i\/o timeout/i.test(t)) return 'timed out';
  if (/no such host|connection refused|connection reset|EOF|unreachable|temporary failure/i.test(t)) return 'network failure';
  if (/unauthorized|denied|authentication required|401|403/i.test(t)) return 'refused (unauthorized or denied)';
  return t.split('\n').map((l) => l.trim()).find(Boolean)?.slice(0, 160) ?? 'no error text';
}

export const refOf = (src, digest) => `${src.registry}/${src.repository}@${digest}`;

const realExec = (cmd, args) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: 10 * 60 * 1000 });
  return { status: r.error ? 127 : (r.status ?? 1), stdout: r.stdout ?? '', stderr: `${r.stderr ?? ''}${r.error ? ` ${r.error.message}` : ''}` };
};

/**
 * Pulls `entry` (one element of data.images) from its sources in order. Returns { source, ref, fallback, failures }; throws the one ActionableError when all fail.
 * exec(cmd, args) -> { status, stdout, stderr };  sleep(ms) -> Promise;  log(line) prints to stdout.
 */
export async function pullImage(entry, { exec = realExec, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), log = console.log, env = process.env, retries = 3, delayMs = 3000 } = {}) {
  const failures = [];     // { source, ref, attempts, error } of the sources that were TRIED and failed
  let used = null;
  for (const src of entry.sources) {
    const where = `${src.registry}/${src.repository}`;
    if (src.status === 'planned') { log(`WARN: ci-pull-image: ${entry.id}: source ${where} is planned and not yet populated, skipped`); continue; }
    const ref = refOf(src, entry.digest);
    let lastError = '';
    let attempts = 0;
    let ok = false;
    for (let n = 1; n <= retries; n++) {
      attempts = n;
      const r = exec('docker', ['pull', '--quiet', ref]);
      if (r.status === 0) { ok = true; lastError = ''; break; }
      lastError = `${r.stderr}\n${r.stdout}`.trim();
      if (n < retries) await sleep(delayMs * n);
    }
    if (ok) {
      const t = exec('docker', ['tag', ref, entry.retag]);
      if (t.status !== 0) throw actionableError({ goal: `Retag ${entry.id} to the name the job expects`, problem: `docker tag ${ref} ${entry.retag} failed (exit ${t.status}): ${classifyPullError(t.stderr)}`, nextSteps: ['This is a local docker problem, not a registry one: read the docker daemon state on the runner', 'Do not try another source: the image was pulled'] });
      used = { src, ref }; break;
    }
    failures.push({ source: where, ref, attempts, error: lastError });
  }
  if (!used) {
    const tried = failures.map((f, i) => `  ${i + 1}. ${f.source} (${f.attempts} attempt(s)): ${f.error.split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 3).join(' | ') || 'no error text'}`).join('\n');
    throw actionableError({
      goal: `Pull ${entry.id} (${entry.digest}) from any source`,
      problem: `all ${failures.length} source(s) failed:\n${tried}`,
      nextSteps: ['If every error is a rate limit or a network failure, the registries are degraded: re-run the job later', 'If every error is "manifest unknown", the digest is wrong or was pruned: check .github/ci/image-sources.json against the registry', 'A planned source is skipped on purpose: our own GHCR copy is on hold', 'Every source has failed, which is what reopens t/3212 (our own copy of this image): reopen it'],
    });
  }
  const fallback = failures.length > 0;
  if (fallback) {
    const first = failures[0];
    const line = `CI-IMAGE-FALLBACK ${entry.id} preferred ${first.source} failed (${classifyPullError(first.error)}); pulled from ${used.src.registry}/${used.src.repository}`;
    log(env.GITHUB_ACTIONS === 'true' ? `::warning::${line}` : `WARN: ${line}`);
  } else log(`ci-pull-image: ${entry.id} pulled from ${used.src.registry}/${used.src.repository} (preferred source)`);
  log(`ci-pull-image: ${entry.id} is tagged ${entry.retag} (${entry.digest})`);
  return { source: `${used.src.registry}/${used.src.repository}`, ref: used.ref, fallback, failures };
}

export function parseArgs(argv) {
  const o = { image: null, data: DEFAULT_DATA, retries: 3, delayMs: 3000, githubOutput: null }; const bad = [];
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i]; const v = argv[i + 1];
    if (k === '--image') { o.image = v; i++; } else if (k === '--data') { o.data = v; i++; }
    else if (k === '--github-output') { o.githubOutput = v; i++; } else if (k === '--retries') { o.retries = Number(v); i++; } else if (k === '--delay-ms') { o.delayMs = Number(v); i++; }
    else bad.push(`unknown argument ${JSON.stringify(k)}`);
  }
  if (!o.image || !/^[a-z0-9][a-z0-9-]*$/.test(String(o.image))) bad.push('--image <id> is required (an id from the data file)');
  if (!Number.isInteger(o.retries) || o.retries < 1 || o.retries > 10) bad.push('--retries must be a whole number from 1 to 10');
  if (!Number.isFinite(o.delayMs) || o.delayMs < 0 || o.delayMs > 60000) bad.push('--delay-ms must be 0 to 60000');
  return { o, bad };
}

export async function main(argv, deps = {}) {
  const { log = console.log, err = console.error, readFile = (p) => fs.readFileSync(p, 'utf8'), append = (p, t) => fs.appendFileSync(p, t) } = deps;
  const { o, bad } = parseArgs(argv);
  if (bad.length) { err(`ci-pull-image: ${bad.join('; ')}`); return 2; }
  let data;
  try { data = JSON.parse(readFile(o.data)); } catch (e) { err(`ci-pull-image: cannot read ${o.data}: ${e.message}`); return 2; }
  const problems = validateSourcesData(data);
  if (problems.length) { err(`ci-pull-image: ${o.data} is not valid:\n  ${problems.join('\n  ')}`); return 2; }
  const entry = data.images.find((x) => x.id === o.image);
  if (!entry) { err(`ci-pull-image: no image "${o.image}" in ${o.data} (known: ${data.images.map((x) => x.id).join(', ')})`); return 2; }
  try {
    const r = await pullImage(entry, { ...deps, log, retries: o.retries, delayMs: o.delayMs });
    // t/2381 P2: the action reads the ref that was ACTUALLY pulled (the local image the buildx driver then finds, as the old pre-pull did), the source and whether it was a fallback.
    if (o.githubOutput) append(o.githubOutput, `image=${r.ref}\nsource=${r.source}\nfallback=${r.fallback}\n`);
    return 0;
  }
  catch (e) { err(e.actionable ? e.message : `ci-pull-image: ${e.stack ?? e.message}`); return 1; }
}

if (process.argv[1] && path.resolve(fileURLToPath(import.meta.url)) === path.resolve(process.argv[1])) process.exitCode = await main(process.argv.slice(2));
