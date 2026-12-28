// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2387 (t/2381 P1): the PURE scanner behind the CI image pin test. It finds every place a workflow or a Dockerfile makes CI pull a container image
// (`docker pull`, buildx `driver-opts: image=`, `uses: docker://`, a Dockerfile `FROM` and `# syntax=` line, an `image:` key) and says whether the reference is pinned
// by a literal digest. .github/ci/image-sources.json lists the images the pull script handles and a BASELINE of the sites that are not pinned today; the test
// (ci-image-pins.test.mjs) fails a new unpinned site, a baseline entry that matches no line any more, and a pinned site whose digest differs from the listed one.
// No file is read here: callers pass the text, so tests need no repository.

const DIGEST = /@sha256:[0-9a-f]{64}\b/;
export const isDigestPinned = (ref) => DIGEST.test(String(ref));
// t/2381 P2: the ci-image-sources action pulls the buildkit (and, t/3211, binfmt) image BY DIGEST from .github/ci/image-sources.json and outputs the ref it pulled; a workflow that passes that output on is pinned.
// Only the step id `image_sources` that ci.yml gives the action: another step's output of the same name is NOT trusted.
const ACTION_OUTPUT = /^\$\{\{\s*steps\.image_sources\.outputs\.(?:buildkit|binfmt)-image\s*\}\}$/;
export const isPinnedRef = (ref) => isDigestPinned(ref) || ACTION_OUTPUT.test(String(ref));

const clean = (s) => String(s).trim().replace(/^["']+|["';,]+$/g, '').replace(/[;&|)]+$/, '');

/**
 * PURE. The pull sites of ONE file. `file` is the repo-relative path with `/`; a Dockerfile is any file whose name starts with `Dockerfile`; a workflow is under .github/workflows or
 * .github/actions. Returns [{ file, line, kind, ref, text, pinned }]; `text` is the trimmed source line (the baseline key). A comment-only line is not a site.
 */
export function findPullSites(file, source) {
  const norm = String(file).replace(/\\/g, '/');
  const base = norm.split('/').pop();
  const isDockerfile = /^Dockerfile/i.test(base);
  const isWorkflow = /^\.github\/(?:workflows|actions)\//.test(norm) && /\.ya?ml$/i.test(norm);
  if (!isDockerfile && !isWorkflow) return [];
  const sites = [];
  const stages = new Set();
  const add = (kind, i, ref, text) => sites.push({ file: norm, line: i + 1, kind, ref, text, pinned: isPinnedRef(ref) });
  String(source).replace(/\r\n/g, '\n').split('\n').forEach((raw, i) => {
    const text = raw.trim();
    if (!text) return;
    if (isDockerfile) {
      const syn = /^#\s*syntax\s*=\s*(\S+)/i.exec(text);
      if (syn) { add('syntax', i, clean(syn[1]), text); return; }
      if (text.startsWith('#')) return;
      const from = /^FROM\s+(?:--\S+\s+)*(\S+)(?:\s+AS\s+(\S+))?/i.exec(text);
      if (from) {
        const ref = clean(from[1]);
        if (ref.toLowerCase() !== 'scratch' && !stages.has(ref.toLowerCase())) add('from', i, ref, text);
        if (from[2]) stages.add(from[2].toLowerCase());
      }
      return;
    }
    if (text.startsWith('#')) return;
    const pull = /\bdocker\s+pull\b(.*)$/.exec(text);
    if (pull) {
      const arg = pull[1].trim().split(/\s+/).find((t) => t && !t.startsWith('-'));
      if (arg) add('docker-pull', i, clean(arg), text);
      return;
    }
    const drv = /\bdriver-opts:\s*(?:\S*\s+)?image=(\$\{\{[^}]*\}\}|\S+)/.exec(text) ?? /^image=(\$\{\{[^}]*\}\}|\S+)\s*$/.exec(text);
    if (drv) { add('driver-opts', i, clean(drv[1]), text); return; }
    const dk = /\buses:\s*['"]?docker:\/\/(\S+?)['"]?\s*$/.exec(text);
    if (dk) { add('docker-uses', i, clean(dk[1]), text); return; }
    const img = /^-?\s*image:\s*(\S.*)$/.exec(text);
    if (img) add('image-key', i, clean(img[1]), text);
  });
  return sites;
}

/** PURE. Validates the data file's shape; returns a list of problems (empty = fine). */
export function validateSourcesData(data) {
  const problems = [];
  if (!data || typeof data !== 'object' || data.version !== 1) return ['the data file must be an object with "version": 1'];
  if (!Array.isArray(data.images) || !data.images.length) problems.push('"images" must be a non-empty array');
  const ids = new Set();
  for (const [n, im] of (data.images ?? []).entries()) {
    const at = `images[${n}]${im?.id ? ` (${im.id})` : ''}`;
    if (!im || typeof im !== 'object') { problems.push(`${at} is not an object`); continue; }
    if (!/^[a-z0-9][a-z0-9-]*$/.test(String(im.id ?? ''))) problems.push(`${at}: "id" must be lowercase letters, digits and dashes`);
    if (ids.has(im.id)) problems.push(`${at}: duplicate id`); ids.add(im.id);
    if (!/^sha256:[0-9a-f]{64}$/.test(String(im.digest ?? ''))) problems.push(`${at}: "digest" must be sha256:<64 hex>`);
    if (!/^[a-z0-9][a-z0-9._\/-]*:[A-Za-z0-9._-]+$/.test(String(im.retag ?? ''))) problems.push(`${at}: "retag" must be a local name:tag`);
    if (!Array.isArray(im.sources) || im.sources.length < 2) problems.push(`${at}: needs at least two sources (a fallback is the point)`);
    for (const [k, s] of (im.sources ?? []).entries()) {
      if (!/^[a-z0-9.-]+(?::\d+)?$/.test(String(s?.registry ?? ''))) problems.push(`${at}.sources[${k}]: bad "registry"`);
      if (!/^[a-z0-9][a-z0-9._\/-]*$/.test(String(s?.repository ?? ''))) problems.push(`${at}.sources[${k}]: bad "repository"`);
      if (s?.status !== undefined && !['planned', 'active'].includes(s.status)) problems.push(`${at}.sources[${k}]: "status" is "planned" or "active"`);
    }
    if (Array.isArray(im.sources) && im.sources.length && im.sources.every((s) => s?.status === 'planned')) problems.push(`${at}: every source is planned, so nothing can be pulled`);
  }
  for (const [n, k] of (data.knownUnpinned ?? []).entries()) {
    if (!k?.file || !k?.kind || !k?.text || !String(k.reason ?? '').trim()) problems.push(`knownUnpinned[${n}] needs file, kind, text and a reason`);
  }
  return problems;
}

/**
 * PURE. Judges the sites of the repository against the data file.
 * - `unpinned`: a site that is not digest-pinned and not in the baseline (a NEW unpinned pull site);
 * - `stale`: a baseline entry that matches no site (so the baseline can only shrink);
 * - `drift`: a pinned site for a listed image's source whose digest is not the listed one;
 * - `listedButUnpinned`: a baseline entry whose site IS pinned now (remove it).
 */
export function checkSites(sites, data) {
  const known = data.knownUnpinned ?? [];
  const keyOf = (s) => `${s.file}\u0000${s.kind}\u0000${s.text}`;
  const knownKeys = new Map(known.map((k) => [`${k.file}\u0000${k.kind}\u0000${k.text}`, k]));
  const seenKeys = new Set();
  const unpinned = []; const listedButUnpinned = []; const drift = [];
  const prefixes = [];
  for (const im of data.images ?? []) for (const s of im.sources ?? []) prefixes.push({ id: im.id, digest: im.digest, prefix: `${s.registry}/${s.repository}` });
  for (const s of sites) {
    if (knownKeys.has(keyOf(s))) { seenKeys.add(keyOf(s)); if (s.pinned) listedButUnpinned.push(s); continue; }
    if (!s.pinned) { unpinned.push(s); continue; }
    for (const p of prefixes) {
      if (String(s.ref).startsWith(`${p.prefix}@`) && !String(s.ref).endsWith(`@${p.digest}`)) drift.push({ ...s, wanted: p.digest, image: p.id });
    }
  }
  const stale = known.filter((k) => !seenKeys.has(`${k.file}\u0000${k.kind}\u0000${k.text}`));
  return { unpinned, stale, drift, listedButUnpinned };
}
