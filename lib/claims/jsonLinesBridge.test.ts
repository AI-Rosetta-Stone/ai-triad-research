// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, expect, it, vi } from 'vitest';
import { BridgeRequestError, handleLine, routeLogsToStderr, serveLines } from './jsonLinesBridge';

const echo = async (req: Record<string, unknown>) => ({ ok: true, got: req.x });

describe('jsonLinesBridge.handleLine', () => {
  it("the request's id always wins over an id in the handler's result", async () => {
    const out = JSON.parse(await handleLine('{"id":"req-1"}', async () => ({ id: 'handler-id', ok: true })));
    expect(out).toEqual({ id: 'req-1', ok: true });
  });

  it('refuses a JSON array line, with a null id and invalid_request', async () => {
    expect(JSON.parse(await handleLine('[{"id":"a"}]', echo))).toEqual({ id: null, error: { code: 'invalid_request', message: expect.any(String) } });
  });

  it('refuses an empty-string id, and a non-string id, with a null id', async () => {
    expect(JSON.parse(await handleLine('{"id":""}', echo))).toMatchObject({ id: null, error: { code: 'invalid_request' } });
    expect(JSON.parse(await handleLine('{"id":7}', echo))).toMatchObject({ id: null, error: { code: 'invalid_request' } });
  });

  it("reports a throwing handler as internal_error on that line, keeping the request id", async () => {
    const out = JSON.parse(await handleLine('{"id":"boom"}', async () => { throw new Error('kaput'); }));
    expect(out).toEqual({ id: 'boom', error: { code: 'internal_error', message: 'kaput' } });
  });

  it("keeps a handler's own refusal code", async () => {
    const out = JSON.parse(await handleLine('{"id":"r"}', async () => { throw new BridgeRequestError('my_code', 'nope'); }));
    expect(out).toEqual({ id: 'r', error: { code: 'my_code', message: 'nope' } });
  });

  it('serveLines replies once per non-blank line, in order', async () => {
    const out: string[] = [];
    async function* lines() { yield '{"id":"a"}'; yield '   '; yield '{"id":"b","x":1}'; }
    expect(await serveLines(lines(), (l) => out.push(l), echo)).toBe(2);
    expect(out.map((l) => JSON.parse(l).id)).toEqual(['a', 'b']);
  });
});

describe('routeLogsToStderr (PowerShell p/95#67)', () => {
  it('sends console.log, info and debug to stderr while on, and restores them after', () => {
    const orig = { log: console.log, info: console.info, debug: console.debug };
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const undo = routeLogsToStderr();
    console.log('[onnxEmbedding] Using dml EP');
    console.info('info line');
    console.debug('debug line');
    expect(err).toHaveBeenCalledWith('[onnxEmbedding] Using dml EP');
    expect(err).toHaveBeenCalledWith('info line');
    expect(err).toHaveBeenCalledWith('debug line');
    undo();
    expect(console.log).toBe(orig.log);
    expect(console.info).toBe(orig.info);
    expect(console.debug).toBe(orig.debug);
    err.mockRestore();
  });
});
