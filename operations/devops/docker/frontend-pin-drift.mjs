// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Dockerfile frontend pin drift (t/3210, from t/2381#12).
//
// Both production Dockerfiles start with `# syntax=docker/dockerfile:<tag>@sha256:<digest>` (t/2414). A digest pin never moves by itself, so a patched frontend
// published under the same tag goes unnoticed. This asks Docker Hub (the authoritative upstream, not a mirror) which index digest the tag has now. Read only:
// it changes no pin. Limit: it follows the PINNED TAG (today 1.7); a newer minor tag (1.8, ...) is not reported.
//
// Verdict (docs/CodeReview/gate-signal-integrity.md, t/4496), through gate-verdict.mjs:
//   PASS             every pinned digest is what its tag resolves to upstream
//   FAIL             upstream has a different digest for a pinned tag
//   GATE-UNREADABLE  a file could not be read, has no pinned syntax line, or the lookup failed (never a pass)
//
// CLI (used by .github/workflows/check-base-pin-drift.yml):
//   node frontend-pin-drift.mjs check <Dockerfile> [<Dockerfile> ...]
//   Writes gate=, verdict=, reason= to $GITHUB_OUTPUT and the summary to $GITHUB_STEP_SUMMARY; exits 0 on PASS, 1 otherwise.
//
// Tests: node --test operations/devops/docker/frontend-pin-drift.test.mjs

import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { VERDICTS, makeGateVerdict, classifyReadFailure, formatVerdictOutputs, formatVerdictSummary, toVerdictLine } from '../gate-verdict.mjs';

export const GATE = 'frontend-pin-drift';
const SYNTAX = /^#\s*syntax\s*=\s*(?:docker\.io\/)?(docker\/dockerfile):([\w.-]+)@(sha256:[0-9a-f]{64})\s*$/i;
const INDEX_TYPES = 'application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json';

/** PURE. The pinned frontend of a Dockerfile's FIRST line (the only place buildkit reads it here), or null. */
export function parseFrontendPin(dockerfileText) {
  const m = SYNTAX.exec(String(dockerfileText).split(/\r?\n/)[0].replace(/^﻿/, '').trim());
  return m ? { repo: m[1], tag: m[2], digest: m[3].toLowerCase() } : null;
}

/** The index digest `repo:tag` has on Docker Hub now. Throws when it cannot be read. */
export async function resolveUpstreamDigest(repo, tag, { fetchImpl = fetch } = {}) {
  const signal = () => AbortSignal.timeout(20000);
  const auth = await fetchImpl(`https://auth.docker.io/token?service=registry.docker.io&scope=repository:${repo}:pull`, { signal: signal() });
  if (!auth.ok) throw new Error(`Docker Hub token request answered ${auth.status}`);
  const { token } = await auth.json();
  if (!token) throw new Error('Docker Hub token request returned no token');
  const head = await fetchImpl(`https://registry-1.docker.io/v2/${repo}/manifests/${tag}`, { method: 'HEAD', headers: { Authorization: `Bearer ${token}`, Accept: INDEX_TYPES }, signal: signal() });
  if (!head.ok) throw new Error(`manifest request for ${repo}:${tag} answered ${head.status}`);
  const digest = head.headers.get('docker-content-digest');
  if (!/^sha256:[0-9a-f]{64}$/i.test(digest ?? '')) throw new Error(`manifest answer for ${repo}:${tag} carried no digest`);
  return digest.toLowerCase();
}

/** Three tries; every failed one is logged, and the last failure is thrown. */
export async function withRetry(fn, { tries = 3, wait = (ms) => new Promise((r) => setTimeout(r, ms)), warn = console.log } = {}) {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (err) {
      if (i >= tries) throw err;
      warn(`::warning::${GATE}: lookup attempt ${i} of ${tries} failed, trying again: ${toVerdictLine(err.message)}`);
      await wait(i * 5000);
    }
  }
}

/**
 * @param {{ label: string, text: string|null, error?: string }[]} files
 * @param {(repo: string, tag: string) => Promise<string>} resolve
 */
export async function evaluateFrontendPins(files, resolve) {
  const unreadable = (reason) => makeGateVerdict({ gate: GATE, verdict: VERDICTS.UNREADABLE, reason });
  const pins = new Map(); // "repo:tag@digest" -> { pin, labels }
  for (const f of files) {
    if (f.text === null) return unreadable(`could not read ${f.label}: ${f.error ?? 'unknown error'}`);
    const pin = parseFrontendPin(f.text);
    if (!pin) return unreadable(`${f.label} has no digest-pinned \`# syntax=docker/dockerfile:<tag>@sha256:<digest>\` first line`);
    const key = `${pin.repo}:${pin.tag}@${pin.digest}`;
    if (!pins.has(key)) pins.set(key, { pin, labels: [] });
    pins.get(key).labels.push(f.label);
  }
  if (pins.size === 0) return unreadable('no Dockerfile was given');
  const moved = [];
  const same = [];
  for (const { pin, labels } of pins.values()) {
    let upstream;
    try {
      upstream = await resolve(pin.repo, pin.tag);
    } catch (err) {
      return unreadable(`could not look up ${pin.repo}:${pin.tag} upstream: ${classifyReadFailure(err)}`);
    }
    if (upstream === pin.digest) same.push(`${pin.repo}:${pin.tag}@${pin.digest} (${labels.join(', ')})`);
    else moved.push(`${pin.repo}:${pin.tag} is pinned to ${pin.digest} in ${labels.join(', ')}, upstream is now ${upstream}`);
  }
  if (moved.length === 0) return makeGateVerdict({ gate: GATE, verdict: VERDICTS.PASS, details: same });
  return makeGateVerdict({ gate: GATE, verdict: VERDICTS.FAIL, reason: moved.join('; '), details: moved });
}

function readFile(path) {
  try {
    return { label: path, text: fs.readFileSync(path, 'utf8') };
  } catch (err) {
    return { label: path, text: null, error: classifyReadFailure(err) };
  }
}

async function check(paths) {
  const v = await evaluateFrontendPins(paths.map(readFile), (repo, tag) => withRetry(() => resolveUpstreamDigest(repo, tag)));
  const lines = Object.entries(formatVerdictOutputs(v)).map(([k, val]) => `${k}=${val}`);
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `${lines.join('\n')}\n`);
  const summary = formatVerdictSummary(v);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`);
  console.log(summary);
  if (v.verdict !== VERDICTS.PASS) console.log(`::error::${GATE} ${v.verdict}: ${toVerdictLine(v.reason)}`);
  return v.verdict === VERDICTS.PASS ? 0 : 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === 'check' && rest.length > 0) process.exitCode = await check(rest);
  else {
    console.error('usage: frontend-pin-drift.mjs check <Dockerfile> [<Dockerfile> ...]');
    process.exitCode = 2;
  }
}
