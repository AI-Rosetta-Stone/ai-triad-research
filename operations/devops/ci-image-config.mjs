// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2381 P2 (design t/2381#6, approved t/2381#7): the pure parts of the ci-image-sources composite action, so they are tested as code and not only as YAML.
//   node operations/devops/ci-image-config.mjs --mirror https://mirror.gcr.io --daemon-in /etc/docker/daemon.json --daemon-out <file> --toml-out <file>
// Writes the MERGED daemon.json to --daemon-out (existing mirrors and every other key kept, no duplicates, never an overwrite of the input) and the buildkit config to --toml-out, and prints
//   changed=true|false     (true: the daemon file differs from the input, so the action copies it into place and restarts dockerd; false: no restart)
//   INFO ci-image-config: ...  one line saying what it decided, either way (a restart is visible in the job log).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const LOCATION = 'operations/devops/ci-image-config.mjs';
export function actionableError({ goal, problem, nextSteps }) {
  const e = new Error(`Goal: ${goal}\nProblem: ${problem}\nLocation: ${LOCATION}\nNext Steps:\n${nextSteps.map((s) => `  - ${s}`).join('\n')}`);
  e.actionable = true;
  return e;
}

const norm = (m) => String(m).replace(/\/+$/, '');

/**
 * PURE. Merges `mirrors` into the `registry-mirrors` of a daemon.json text. `text` may be '' or null (no file: `{}`).
 * Existing mirrors keep their order and come first; a mirror already present (ignoring a trailing slash) is not added twice; every other key is untouched.
 * Returns { text, changed } where `changed` is whether the merged object differs from the input (a missing key or a new mirror).
 * Throws an ActionableError for text that is not a JSON object, or a `registry-mirrors` that is not an array of strings: it never overwrites what it cannot read.
 */
export function mergeDaemonJson(text, mirrors) {
  let obj = {};
  if (text !== null && text !== undefined && String(text).trim() !== '') {
    try { obj = JSON.parse(String(text)); } catch (e) {
      throw actionableError({ goal: 'Merge the registry mirror into daemon.json', problem: `the existing daemon.json is not valid JSON (${e.message})`, nextSteps: ['Do not overwrite it: read /etc/docker/daemon.json on the runner', 'The job continues without a daemon mirror (the action logs a WARN and keeps going)'] });
    }
  }
  if (obj === null || typeof obj !== 'object' || Array.isArray(obj)) throw actionableError({ goal: 'Merge the registry mirror into daemon.json', problem: 'the existing daemon.json is not a JSON object', nextSteps: ['Do not overwrite it: read /etc/docker/daemon.json on the runner'] });
  const had = Object.prototype.hasOwnProperty.call(obj, 'registry-mirrors');
  const existing = had ? obj['registry-mirrors'] : [];
  if (!Array.isArray(existing) || existing.some((m) => typeof m !== 'string')) throw actionableError({ goal: 'Merge the registry mirror into daemon.json', problem: '"registry-mirrors" is not an array of strings', nextSteps: ['Do not overwrite it: read /etc/docker/daemon.json on the runner'] });
  const merged = [...existing];
  for (const m of mirrors) if (!merged.some((x) => norm(x) === norm(m))) merged.push(m);
  const changed = !had || merged.length !== existing.length;
  return { text: `${JSON.stringify({ ...obj, 'registry-mirrors': merged }, null, 2)}\n`, changed };
}

/** PURE. The buildkitd.toml text: every docker.io pull inside buildkit goes to the mirror first and falls back to Docker Hub (the same text the three inline copies of #7703 had). */
export function buildkitdToml(mirrorHosts) {
  return `[registry."docker.io"]\n  mirrors = [${mirrorHosts.map((h) => JSON.stringify(h)).join(', ')}]\n`;
}

const hostOf = (m) => String(m).replace(/^https?:\/\//, '').replace(/\/+$/, '');

export function parseArgs(argv) {
  const o = { mirror: [], daemonIn: null, daemonOut: null, tomlOut: null }; const bad = [];
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i]; const v = argv[i + 1];
    if (k === '--mirror') { o.mirror.push(v); i++; } else if (k === '--daemon-in') { o.daemonIn = v; i++; } else if (k === '--daemon-out') { o.daemonOut = v; i++; } else if (k === '--toml-out') { o.tomlOut = v; i++; }
    else bad.push(`unknown argument ${JSON.stringify(k)}`);
  }
  if (!o.mirror.length || o.mirror.some((m) => !/^(?:https:\/\/)?[a-z0-9.-]+(?::\d+)?\/?$/.test(String(m)))) bad.push('--mirror <https://host> is required, host names only');
  if (!o.daemonIn || !o.daemonOut || !o.tomlOut) bad.push('--daemon-in, --daemon-out and --toml-out are required');
  return { o, bad };
}

export function main(argv, { log = console.log, err = console.error, readFile = (p) => fs.readFileSync(p, 'utf8'), writeFile = (p, t) => fs.writeFileSync(p, t, { mode: 0o600, flag: 'wx' }) } = {}) {
  const { o, bad } = parseArgs(argv);
  if (bad.length) { err(`ci-image-config: ${bad.join('; ')}`); return 2; }
  const mirrors = o.mirror.map((m) => (/^https:\/\//.test(m) ? norm(m) : `https://${norm(m)}`));
  // The buildkit config does not depend on daemon.json: write it FIRST, so a daemon.json problem never takes the buildkit mirror config (and setup-buildx's input file) with it.
  writeFile(o.tomlOut, buildkitdToml(mirrors.map(hostOf)));
  let before = '';
  try { before = readFile(o.daemonIn); } catch (e) { if (e.code !== 'ENOENT') { err(`WARN: ci-image-config: could not read ${o.daemonIn} (${e.message}); NO daemon mirror this job`); log('changed=false'); return 0; } }
  let r;
  try { r = mergeDaemonJson(before, mirrors); } catch (e) { err(`WARN: ci-image-config: ${e.actionable ? e.message : e.stack}\nNO daemon mirror this job`); log('changed=false'); return 0; }
  writeFile(o.daemonOut, r.text);
  log(`INFO ci-image-config: daemon.json ${r.changed ? `now lists ${mirrors.join(', ')}: dockerd will be restarted once` : 'already lists the mirror: dockerd is NOT restarted'}; buildkit config written to ${o.tomlOut}`);
  log(`changed=${r.changed}`);
  return 0;
}

if (process.argv[1] && path.resolve(fileURLToPath(import.meta.url)) === path.resolve(process.argv[1])) process.exitCode = main(process.argv.slice(2));
