// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1798: the Node callers of the local Interweave daemon use a FRESH connection for every call. 12-10 04:06Z: shared-checkout-ff.mjs's ticket comment, after the 5-minute notice wait,
// failed with 'fetch failed (cause: ECONNRESET read ECONNRESET) after 4 ms': Node's fetch reused a pooled keep-alive socket that the daemon had closed while it sat idle.
// Reproduced here with a raw TCP server that RESETS an idle keep-alive socket exactly when the client reuses it (about 1 call in 4 failed before the fix, 0 after).
// Run: node --test operations/devops/daemon-connection.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { appRun as ffAppRun } from './shared-checkout-ff.mjs';
import { makeAppRun as pingAppRun } from './stuck-pr-ping.mjs';
import { makeAppRun as budgetAppRun } from './pr-budget-notify.mjs';

/** A raw HTTP/1.1 server: answers a daemon call, keeps the socket (with a 60 s hint) unless the request says close, and RESETS an idle kept socket after \`idleMs\`. */
async function fakeDaemon(idleMs) {
  const seen = { connections: 0, heads: [] };
  const server = net.createServer((sock) => {
    seen.connections += 1;
    let buf = '';
    sock.on('data', (d) => {
      buf += d.toString();
      const end = buf.indexOf('\r\n\r\n');
      if (end < 0) return;
      const m = /content-length:\s*(\d+)/i.exec(buf);
      if (buf.length - (end + 4) < (m ? Number(m[1]) : 0)) return;
      seen.heads.push(buf.slice(0, end));
      const wantsClose = /^connection:\s*close/im.test(buf.slice(0, end));
      buf = '';
      const body = JSON.stringify({ result: { structuredContent: { result: { stdout: JSON.stringify({ ok: true, ping: 'p/1#1', id: 't/1#1' }) } } } });
      sock.write('HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: ' + body.length + '\r\n' + (wantsClose ? 'connection: close\r\n' : 'connection: keep-alive\r\nkeep-alive: timeout=60\r\n') + '\r\n' + body);
      if (wantsClose) sock.end(); else sock.setTimeout(idleMs, () => sock.resetAndDestroy());
    });
    sock.on('error', () => {});
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { base: 'http://127.0.0.1:' + server.address().port, seen, close: () => new Promise((r) => server.close(r)) };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const CALLERS = [
  ['shared-checkout-ff.mjs appRun', (base) => (app, cmd, args) => ffAppRun(app, cmd, args, { url: base + '/api/mcp' })],
  ['stuck-pr-ping.mjs makeAppRun (the doctor and the pings)', (base) => pingAppRun(base)],
  ['pr-budget-notify.mjs makeAppRun', (base) => budgetAppRun(base)],
];

for (const [name, make] of CALLERS) {
  test('t/1798 ' + name + ': every call uses its OWN connection and asks for it (connection: close): three quick calls, three connections', async () => {
    const d = await fakeDaemon(5000);
    try {
      const call = make(d.base);
      for (let i = 0; i < 3; i++) await call('chat', 'send', { n: i });
      assert.equal(d.seen.connections, 3, 'a reused socket would show as fewer connections');
      assert.equal(d.seen.heads.length, 3);
      for (const h of d.seen.heads) assert.match(h, /^connection:\s*close$/im, 'the request says connection: close');
    } finally { await d.close(); }
  });

  test('t/1798 ' + name + ': against a daemon that resets an idle kept socket exactly when the client would reuse it, no call fails (it did, about 1 in 4, before)', async () => {
    const failures = [];
    let calls = 0;
    for (let round = 0; round < 6; round++) {
      const d = await fakeDaemon(120);
      try {
        const call = make(d.base);
        for (let i = 0; i < 3; i++) {
          calls += 1;
          try { await call('chat', 'send', { n: i }); } catch (e) { failures.push(e.message + ' ' + (e.cause?.code ?? '')); }
          await sleep(120 + (round % 3) * 5);
        }
      } finally { await d.close(); }
    }
    assert.equal(calls, 18);
    assert.deepEqual(failures, [], 'no reset');
  });

  test('t/1798 ' + name + ': a good answer is returned as before', async () => {
    const d = await fakeDaemon(5000);
    try {
      const out = await make(d.base)('chat', 'send', { x: 1 });
      assert.equal(out.ok, true);
    } finally { await d.close(); }
  });
}

test('t/1798: the other Node callers make ONE call per process (my-prs.mjs, sweep-idle-worktrees.mjs sendChat), so there is no idle socket to reuse; their fetch is not changed', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const here = path.dirname(fileURLToPath(import.meta.url));
  for (const f of ['my-prs.mjs', 'sweep-idle-worktrees.mjs']) {
    const text = fs.readFileSync(path.join(here, f), 'utf8');
    assert.match(text, /\/api\/mcp/, f + ' still calls the daemon');
    assert.doesNotMatch(text, /connection: 'close'|Connection: 'close'/i, f + ' is deliberately unchanged');
  }
});
