// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2381 P2 (design t/2381#6, approved t/2381#7): the ADVISORY probe of the ci-image-sources action. It asks the FIRST usable source of each listed image (and the Dockerfile frontend tag) whether it can
// serve the image, without pulling it (`docker manifest inspect`), and prints one line per failure:
//   ::warning::CI-IMAGE-FALLBACK <image> preferred <source> failed (<reason>); the build will use the next source
// LIMIT, stated once: buildkit's own mirror fallback (the Dockerfile frontend and the FROM images) is silent. This probe reports the preferred source's HEALTH before the build; it does not report what
// buildkit then did. Only the explicit pull step (ci-pull-image.mjs) knows which source it used. The Dockerfile frontend is a floating tag today (t/2381 P2b pins it), so its line says so.
// It never fails a job: exit 0 always. exec and log are injectable.
//   node operations/devops/ci-image-probe.mjs [--data .github/ci/image-sources.json] [--dockerfile taxonomy-editor/Dockerfile,deploy/azure/Dockerfile.base] [--summary <file>]

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { classifyPullError, refOf } from './ci-pull-image.mjs';

export const realExec = (cmd, args) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 60 * 1000, windowsHide: true });
  return { status: r.error ? 127 : (r.status ?? 1), stdout: r.stdout ?? '', stderr: `${r.stderr ?? ''}${r.error ? ` ${r.error.message}` : ''}` };
};

/** PURE. The frontend tag of a Dockerfile's `# syntax=` line, or null. */
export function frontendOf(text) {
  const m = /^#\s*syntax\s*=\s*(\S+)/im.exec(String(text));
  return m ? m[1] : null;
}

/**
 * Probes each image's first non-planned source, and each distinct frontend tag on the mirror (the first source of every docker.io pull). Returns the lines printed (also for tests).
 * `annotate` true prints the ::warning:: form, false the plain WARN form.
 */
export function probe({ data, frontends = [], exec = realExec, log = console.log, annotate = false, mirrorHost = 'mirror.gcr.io' }) {
  const lines = [];
  const emit = (line) => { lines.push(line); log(annotate ? `::warning::${line}` : `WARN: ${line}`); };
  for (const im of data.images ?? []) {
    const src = (im.sources ?? []).find((s) => s.status !== 'planned');
    if (!src) continue;
    const r = exec('docker', ['manifest', 'inspect', refOf(src, im.digest)]);
    if (r.status !== 0) emit(`CI-IMAGE-FALLBACK ${im.id} preferred ${src.registry}/${src.repository} failed (${classifyPullError(`${r.stderr}\n${r.stdout}`)}); the build will use the next source`);
  }
  for (const tag of [...new Set(frontends)]) {
    // t/2414 (P2b): a frontend pinned by digest is probed as name@digest (the tag is only a label); an unpinned one is probed by its tag and says so.
    const pinned = /^([^@\s]+?)(?::[^@\s]*)?@(sha256:[0-9a-f]{64})$/.exec(tag);
    const ref = pinned ? `${mirrorHost}/${pinned[1]}@${pinned[2]}` : `${mirrorHost}/${tag}`;
    const r = exec('docker', ['manifest', 'inspect', ref]);
    if (r.status !== 0) emit(`CI-IMAGE-FALLBACK dockerfile-frontend preferred ${mirrorHost}/${tag.split(':')[0]} failed (${classifyPullError(`${r.stderr}\n${r.stdout}`)}); the build will use the next source (${pinned ? 'pinned by digest' : `this is a FLOATING tag, ${tag}: unpinned`}; buildkit's own fallback is silent)`);
  }
  if (!lines.length) log('ci-image-probe: every preferred source answered');
  return lines;
}

export function main(argv, { log = console.log, err = console.error, exec = realExec, env = process.env, readFile = (p) => fs.readFileSync(p, 'utf8'), append = (p, t) => fs.appendFileSync(p, t) } = {}) {
  const o = { data: '.github/ci/image-sources.json', dockerfile: [], summary: null };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i]; const v = argv[i + 1];
    if (k === '--data') { o.data = v; i++; } else if (k === '--dockerfile') { o.dockerfile = String(v).split(',').filter(Boolean); i++; } else if (k === '--summary') { o.summary = v; i++; }
    else { err(`WARN: ci-image-probe: unknown argument ${JSON.stringify(k)}; the probe is advisory and does nothing`); return 0; }
  }
  try {
    const data = JSON.parse(readFile(o.data));
    const frontends = o.dockerfile.map((f) => { try { return frontendOf(readFile(f)); } catch { return null; } }).filter(Boolean);
    const lines = probe({ data, frontends, exec, log, annotate: env.GITHUB_ACTIONS === 'true' });
    if (o.summary && lines.length) append(o.summary, `${lines.map((l) => `- ${l}`).join('\n')}\n`);
  } catch (e) { err(`WARN: ci-image-probe: could not run (${e.message}); the probe is advisory, the job continues`); }
  return 0;
}

if (process.argv[1] && path.resolve(fileURLToPath(import.meta.url)) === path.resolve(process.argv[1])) process.exitCode = main(process.argv.slice(2));
