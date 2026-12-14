// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1971 (TL p/112#240 condition 3): a clone that wants a credential fails FAST and non-zero with the clone's env
// (GIT_TERMINAL_PROMPT=0), instead of waiting out the 300 s timeout for a prompt, and the failure reaches the admin as an
// ActionableError. Real git against a local server that always answers 401. The server speaks http only so the test can run
// offline; the https-only protocol pin is pinned separately (dataRepoUrl.test.ts), so this test passes the same env and a
// plain `git clone --` and checks what the ENV does.

import { execFile } from 'child_process';
import fs from 'fs';
import http from 'http';
import type { AddressInfo } from 'net';
import os from 'os';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ActionableError } from '../../../../lib/debate/errors.js';
import { cloneFailure, gitCloneEnv } from '../dataRepoUrl.js';

let server: http.Server;
let url: string;
let tmp: string;
beforeAll(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clonefail-'));
  server = http.createServer((_req, res) => { res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="x"' }); res.end(); });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/private.git`;
});
afterAll(() => { server.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

const run = (env: NodeJS.ProcessEnv, timeout: number): Promise<{ code: number | null; stderr: string; ms: number; killed: boolean }> =>
  new Promise((resolve) => {
    const t0 = Date.now();
    execFile('git', ['-c', 'credential.helper=', 'clone', '--', url, path.join(tmp, `d${t0}`)], { env, timeout, windowsHide: true }, (err, _out, stderr) => {
      resolve({ code: err ? ((err as { code?: number }).code ?? 1) : 0, stderr, ms: Date.now() - t0, killed: Boolean(err && (err as { killed?: boolean }).killed) });
    });
  });

describe('a clone that wants a login fails fast with the clone env (t/1971)', () => {
  it('exits non-zero within seconds, not killed by a timeout, and says prompts are disabled', async () => {
    const r = await run(gitCloneEnv({ ...process.env, GIT_ASKPASS: '', SSH_ASKPASS: '', GCM_INTERACTIVE: 'never' }), 20_000);
    expect(r.killed).toBe(false);
    expect(r.code).not.toBe(0);
    expect(r.ms).toBeLessThan(15_000);
    expect(r.stderr).toMatch(/terminal prompts disabled|could not read Username|Authentication failed/i);
  }, 30_000);

  it('the failure becomes an ActionableError that says what to do, and keeps git\'s reason', async () => {
    const r = await run(gitCloneEnv({ ...process.env, GIT_ASKPASS: '', SSH_ASKPASS: '', GCM_INTERACTIVE: 'never' }), 20_000);
    const err = cloneFailure(r.stderr, 'git failed');
    expect(err).toBeInstanceOf(ActionableError);
    expect(err.problem).toContain('asked for a login');
    expect(err.problem).toContain(r.stderr.trim().split('\n')[0].slice(0, 20));
    expect(err.nextSteps.join(' ')).toMatch(/public|data root/);
  }, 30_000);
});

describe('cloneFailure pins every field (t/1971, RefactorerComplex)', () => {
  const GOAL = 'Clone the data repository';
  const LOCATION = 'ipc/dataRepoHandlers.ts → clone-data-repo';
  const PROMPT_STEPS = [
    'Check the address (data_repo_url in .aitriad.json, or the default) and that the repository is public',
    'For a private repository, clone it yourself with git and pick the folder as the data root',
  ];

  it.each([
    "fatal: could not read Username for 'https://x': terminal prompts disabled",
    "fatal: could not read Password for 'https://u@x': terminal prompts disabled",
    ["remote: Invalid username or password.", "fatal: Authentication failed for 'https://x/'"].join(String.fromCharCode(10)),
  ])('a refused login: exact goal, location, problem and both next steps (%#)', (stderr) => {
    const err = cloneFailure(`  ${stderr}${String.fromCharCode(10)}`, 'ignored cause');
    expect(err).toBeInstanceOf(ActionableError);
    expect(err.goal).toBe(GOAL);
    expect(err.location).toBe(LOCATION);
    expect(err.problem).toBe(`the repository asked for a login, which the app cannot answer: ${stderr}`);
    expect(err.nextSteps).toEqual(PROMPT_STEPS);
  });

  it('a plain failure: the reason as git printed it (trimmed), the one retry step, same goal and location', () => {
    const NL = String.fromCharCode(10);
    const err = cloneFailure(`${NL}fatal: unable to access 'https://x/': Could not resolve host: x${NL}`, 'Command failed');
    expect(err.goal).toBe(GOAL);
    expect(err.location).toBe(LOCATION);
    expect(err.problem).toBe("fatal: unable to access 'https://x/': Could not resolve host: x");
    expect(err.nextSteps).toEqual(['Check the network connection and the target folder, then retry']);
  });

  it('with no stderr the cause is the reason, and it can still be a refused login', () => {
    expect(cloneFailure('', 'spawn git ENOENT').problem).toBe('spawn git ENOENT');
    expect(cloneFailure('', 'terminal prompts disabled').problem).toBe('the repository asked for a login, which the app cannot answer: terminal prompts disabled');
  });

  it.each([
    "fatal: could not read Password for 'https://u@x/'",
    "fatal: could not read Username for 'https://x/'",
    ["remote: Invalid credentials.", "fatal: Authentication failed for 'https://x/'"].join(String.fromCharCode(10)),
  ])("git's own login phrasing alone, without 'terminal prompts disabled', is a refused login: %#", (stderr) => {
    const err = cloneFailure(stderr, 'x');
    expect(err.problem.startsWith('the repository asked for a login')).toBe(true);
    expect(err.nextSteps).toHaveLength(2);
  });

  it('a whitespace-only stderr falls back to the cause instead of an empty problem (t/2116)', () => {
    expect(cloneFailure('   ', 'spawn git ENOENT').problem).toBe('spawn git ENOENT');
    expect(cloneFailure(String.fromCharCode(10), 'Command failed').problem).toBe('Command failed');
    expect(cloneFailure('  ', 'terminal prompts disabled').problem).toBe('the repository asked for a login, which the app cannot answer: terminal prompts disabled');
  });

  it('a message without the login phrasing is a plain failure', () => {
    expect(cloneFailure('fatal: repository not found', 'x').nextSteps).toHaveLength(1);
  });
});
