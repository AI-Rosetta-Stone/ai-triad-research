// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Test helper (t/1497, t/1498): a stub `gh` that answers pr-facts.mjs's calls from the recorded fixtures in fixtures/pr-facts/ (no network).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const FX = path.join(here, 'fixtures', 'pr-facts');
export const REPO = 'o/r';
export const load = (name) => JSON.parse(fs.readFileSync(path.join(FX, `${name}.json`), 'utf8'));

export /** A stub gh over one or more fixtures: routes by the API path, records every call. `fail` is a substring of an arg that makes the call throw. */
function stubGh(fixtures, { fail = null, mutate = null } = {}) {
  const calls = [];
  const byNumber = new Map(fixtures.map((f) => [f.meta.pr, structuredClone(f.api)]));
  mutate?.(byNumber);
  const gh = (args) => {
    calls.push(args.join(' '));
    const line = args.join(' ');
    if (fail && line.includes(fail)) throw new Error(`stub: ${fail} failed (HTTP 502)`);
    if (args[1] === 'graphql') {
      const n = Number(args.find((a) => /^number=/.test(a)).split('=')[1]);
      return JSON.stringify({ data: { repository: { pullRequest: byNumber.get(n).graphql } } });
    }
    const p = args.find((a) => a.startsWith('repos/')).replace(`repos/${REPO}/`, '');
    let m;
    if (p.startsWith('pulls?state=open')) return JSON.stringify([[...byNumber.values()].map((a) => ({ number: a.pull.number, draft: a.pull.draft, head: a.pull.head }))]);
    if ((m = /^pulls\/(\d+)$/.exec(p))) return JSON.stringify(byNumber.get(Number(m[1])).pull);
    if ((m = /^actions\/runs\?head_sha=([0-9a-f]+)/.exec(p))) { for (const a of byNumber.values()) if (a.pull.head.sha === m[1]) return JSON.stringify({ workflow_runs: a.runs }); throw new Error('no runs fixture'); }
    // t/3646: jobs of a run. A test sets `api.jobs` ({ <run id>: [job] }); default is none, so the run's conclusion stands.
    if ((m = /^actions\/runs\/(\d+)\/jobs/.exec(p))) return JSON.stringify({ jobs: [...byNumber.values()].flatMap((a) => a.jobs?.[m[1]] ?? []) });
    if ((m = /^issues\/(\d+)\/comments/.exec(p))) return JSON.stringify(byNumber.get(Number(m[1])).comments);
    if ((m = /^pulls\/(\d+)\/reviews/.exec(p))) return JSON.stringify(byNumber.get(Number(m[1])).reviews);
    if ((m = /^git\/commits\/([0-9a-f]+)/.exec(p))) { for (const a of byNumber.values()) if (a.pull.head.sha === m[1]) return JSON.stringify(a.commit); throw new Error('no commit fixture'); }
    // t/2352: the merge-approval check at the head. Default: SUCCESS by the merge-approval App (what an "approved, green" fixture means); a test sets `api.checkRuns` (mutate) for any other state.
    if ((m = /^commits\/([0-9a-f]+)\/check-runs/.exec(p))) {
      for (const a of byNumber.values()) if (a.pull.head.sha === m[1]) return JSON.stringify({ check_runs: a.checkRuns ?? [{ id: 1, name: 'merge-approval', status: 'completed', conclusion: 'success', head_sha: m[1], app: { id: 5912670 }, output: { summary: '' } }] });
      throw new Error('no check-runs fixture');
    }
    if ((m = /^issues\/(\d+)\/events/.exec(p))) return JSON.stringify([byNumber.get(Number(m[1])).events]);
    if ((m = /^pulls\/(\d+)\/files/.exec(p))) return JSON.stringify([byNumber.get(Number(m[1])).files]);
    throw new Error(`stub gh: unrouted ${line}`);
  };
  return { gh, calls };
}
