// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Node image pin parity (t/2122, from t/2121 and TL p/9#1758).
//
// The node image is pinned by version AND digest in two Dockerfiles: deploy/azure/Dockerfile.base (the base image everything runs on)
// and taxonomy-editor/Dockerfile (the builder, onnx-model and prod-deps stages). Dependabot proposes the two bumps as two PRs
// (#6837, #6838), and base-pin-drift.mjs only compares the RUNTIME ai-triad-base pin with GHCR, so one of them could land alone and
// leave the two files on different node images with no check red.
//
// Verdict (docs/CodeReview/gate-signal-integrity.md, t/4496), through gate-verdict.mjs:
//   PASS             every `FROM node:<tag>@sha256:<digest>` line in both files names the same tag and digest
//   FAIL             two lines differ (the reason names each distinct pin and where it is)
//   GATE-UNREADABLE  a file could not be read or has no node pin to compare (never a pass)
//
// CLI (used by .github/workflows/check-base-pin-drift.yml):
//   node node-pin-parity.mjs check <taxonomy-editor/Dockerfile> <deploy/azure/Dockerfile.base>
//   Writes gate=, verdict=, reason= to $GITHUB_OUTPUT and the summary to $GITHUB_STEP_SUMMARY; exits 0 on PASS, 1 otherwise.
//
// Tests: node --test operations/devops/docker/node-pin-parity.test.mjs

import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { VERDICTS, makeGateVerdict, classifyReadFailure, formatVerdictOutputs, formatVerdictSummary, toVerdictLine } from '../gate-verdict.mjs';

export const GATE = 'node-pin-parity';
const NODE_FROM = /^FROM\s+node:(\S+?)@(sha256:[0-9a-f]{64})(?:\s+AS\s+(\S+))?\s*$/i;

/** PURE. Every `FROM node:<tag>@sha256:<digest> [AS <stage>]` line of a Dockerfile: [{ tag, digest, stage }]. Other FROM lines are not node pins. */
export function parseNodePins(dockerfileText) {
  const pins = [];
  for (const line of String(dockerfileText).split(/\r?\n/)) {
    const m = NODE_FROM.exec(line.trim());
    if (m) pins.push({ tag: m[1], digest: m[2], stage: m[3] ?? '(final stage)' });
  }
  return pins;
}

/**
 * PURE. @param {{ label: string, text: string|null }[]} files the Dockerfiles, in report order; text null = could not be read (the label says why in `error`).
 * @returns the gate verdict object.
 */
export function evaluateNodeParity(files) {
  for (const f of files) {
    if (f.text === null) return makeGateVerdict({ gate: GATE, verdict: VERDICTS.UNREADABLE, reason: `could not read ${f.label}: ${f.error ?? 'unknown error'}` });
  }
  const all = [];
  for (const f of files) {
    const pins = parseNodePins(f.text);
    if (pins.length === 0) return makeGateVerdict({ gate: GATE, verdict: VERDICTS.UNREADABLE, reason: `${f.label} has no \`FROM node:<tag>@sha256:<digest>\` line to compare` });
    for (const p of pins) all.push({ ...p, label: f.label });
  }
  // Keyed on the FULL digest (lower-cased: hex case is not a difference): two digests that merely share a prefix are two pins (gate-signal-integrity rule 1, TL p/233#1300).
  const distinct = new Map();
  for (const p of all) {
    const key = `node:${p.tag}@${p.digest.toLowerCase()}`;
    if (!distinct.has(key)) distinct.set(key, []);
    distinct.get(key).push(`${p.label} (${p.stage})`);
  }
  // The 8-digit prefix is only for reading; when two distinct pins would print the same text, every pin is printed in full so the reason still tells them apart.
  const shown = (key) => {
    const s = key.replace(/@(sha256:[0-9a-f]{8})[0-9a-f]*$/, '@$1');
    return [...distinct.keys()].filter((k) => k.replace(/@(sha256:[0-9a-f]{8})[0-9a-f]*$/, '@$1') === s).length > 1 ? key : s;
  };
  if (distinct.size === 1) return makeGateVerdict({ gate: GATE, verdict: VERDICTS.PASS, details: [`${all.length} node pins, all ${shown([...distinct.keys()][0])}`] });
  const where = [...distinct].map(([pin, at]) => `${shown(pin)} in ${at.join(', ')}`).join('; ');
  return makeGateVerdict({ gate: GATE, verdict: VERDICTS.FAIL, reason: `the node image is pinned to ${distinct.size} different tag/digest pairs: ${where}`, details: [...distinct].map(([pin, at]) => `${shown(pin)}: ${at.join(', ')}`) });
}

function readFile(label, path) {
  try {
    return { label, text: fs.readFileSync(path, 'utf8') };
  } catch (err) {
    return { label, text: null, error: classifyReadFailure(err) };
  }
}

function check(taxonomyPath, basePath) {
  const v = evaluateNodeParity([readFile(taxonomyPath, taxonomyPath), readFile(basePath, basePath)]);
  const out = formatVerdictOutputs(v);
  const lines = Object.entries(out).map(([k, val]) => `${k}=${val}`); // formatVerdictOutputs already flattens line breaks (toVerdictLine)
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `${lines.join('\n')}\n`);
  const summary = formatVerdictSummary(v);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`);
  console.log(summary);
  if (v.verdict !== VERDICTS.PASS) console.log(`::error::${GATE} ${v.verdict}: ${toVerdictLine(v.reason)}`);
  return v.verdict === VERDICTS.PASS ? 0 : 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === 'check' && rest.length === 2) process.exit(check(rest[0], rest[1]));
  console.error('usage: node-pin-parity.mjs check <taxonomy-editor/Dockerfile> <deploy/azure/Dockerfile.base>');
  process.exit(2);
}
