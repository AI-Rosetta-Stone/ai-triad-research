// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.
// t/2056 (platform separation phase 2): fetch production's topic.json from AI-Rosetta-Stone/ai-triad-data at the head of
// `main`, pinned to ONE commit, and record what was read (commit, git blob id, sha256, bytes) for the job summary.
//   node operations/devops/topic-parity-fetch.mjs <out-file>      env: GH_TOKEN (optional), GITHUB_OUTPUT (optional)
// Reads a public repository: the token is the workflow's own read-only github.token, never a secret added for this.
// A fetch problem is a FETCH FAILURE (exit 3, ::error:: naming it), distinct from a manifest difference, which the parity
// test reports. Exit 0 only when the file was read AND its git blob id matches what the API said (integrity).
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DATA_REPO = 'AI-Rosetta-Stone/ai-triad-data';
export const FILE = 'topic.json';
const MAX_BYTES = 1024 * 1024;

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
/** The git blob id of bytes: sha1 of "blob <size>\0" + bytes. */
export const gitBlobId = (buf) => createHash('sha1').update(`blob ${buf.length}\0`).update(buf).digest('hex');

async function getJson(fetchImpl, url, token) {
  let lastErr;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      const res = await fetchImpl(url, {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'topic-parity-check', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status} from ${url}`);
      return await res.json();
    } catch (err) {
      lastErr = err;
      if (attempt === 1) console.log(`::warning::topic-parity fetch attempt 1 failed (${err.message}); retrying once`);
    }
  }
  throw lastErr;
}

/** Pure of the network except through fetchImpl. Returns { bytes: Buffer, commit, blob, sha256, size }; throws Error on any problem. */
export async function fetchTopic({ fetchImpl = fetch, token = '' } = {}) {
  const api = `https://api.github.com/repos/${DATA_REPO}`;
  const head = await getJson(fetchImpl, `${api}/commits/main`, token);
  const commit = head?.sha;
  if (typeof commit !== 'string' || !/^[0-9a-f]{40}$/.test(commit)) throw new Error('the commits API answered with no commit sha');
  const file = await getJson(fetchImpl, `${api}/contents/${FILE}?ref=${commit}`, token);
  if (file?.type !== 'file' || file.encoding !== 'base64' || typeof file.content !== 'string') throw new Error(`${FILE} at ${commit} is not a readable file (missing, a directory, or too large)`);
  const bytes = Buffer.from(file.content, 'base64');
  if (bytes.length === 0 || bytes.length > MAX_BYTES) throw new Error(`${FILE} at ${commit} has ${bytes.length} bytes, outside 1..${MAX_BYTES}`);
  const blob = gitBlobId(bytes);
  if (blob !== file.sha) throw new Error(`${FILE} at ${commit}: the bytes hash to blob ${blob} but the API said ${file.sha}`);
  return { bytes, commit, blob, sha256: sha256(bytes), size: bytes.length };
}

async function main() {
  const out = process.argv[2];
  if (!out) {
    console.log('::error::topic-parity-fetch: usage: node topic-parity-fetch.mjs <out-file>');
    process.exit(2);
  }
  try {
    const r = await fetchTopic({ token: process.env.GH_TOKEN ?? '' });
    mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
    writeFileSync(out, r.bytes);
    console.log(`topic-parity-fetch: read ${FILE} (${r.size} bytes) from ${DATA_REPO}@${r.commit}, blob ${r.blob}, sha256 ${r.sha256}`);
    if (process.env.GITHUB_OUTPUT) {
      appendFileSync(process.env.GITHUB_OUTPUT, `commit=${r.commit}\nblob=${r.blob}\nsha256=${r.sha256}\nbytes=${r.size}\n`);
    }
  } catch (err) {
    console.log(`::error::topic-parity FETCH FAILURE (not a manifest difference): could not read ${FILE} from ${DATA_REPO}@main: ${err.message}`);
    process.exit(3);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
