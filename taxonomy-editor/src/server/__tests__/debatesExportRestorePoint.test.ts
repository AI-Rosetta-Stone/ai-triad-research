// @vitest-environment node
// t/2473 (Rosetta Stone p/74#132): POST /api/debates/export never echoes a `restore_point` (a snapshot of deleted debate text), whatever the client sent.
import { describe, it, expect } from 'vitest';
import { createRouter } from '../httpKit.js';
import { registerDebatesRoutes } from '../routes/debates.js';

type Handler = (req: unknown, res: unknown, body: unknown) => unknown;

function exportHandler(): Handler {
  const routes: Array<{ method: string; path: string; handler: Handler }> = [];
  registerDebatesRoutes(createRouter(routes as never), { topic: { current: async () => ({}) } } as never);
  return routes.find((r) => r.method === 'POST' && r.path === '/api/debates/export')!.handler;
}

function run(body: unknown): { status: number; json: { content: string; filename: string } } {
  const res = { statusCode: 0, body: '', headersSent: false, writableEnded: false,
    writeHead(code: number) { res.statusCode = code; return res; }, setHeader() { /* not needed */ }, write() { return true; },
    end(b?: string) { res.body = b ?? ''; res.writableEnded = true; return res; }, on() { return res; } };
  void exportHandler()({}, res, body);
  return { status: res.statusCode, json: JSON.parse(res.body) as { content: string; filename: string } };
}

describe('POST /api/debates/export', () => {
  it('drops a restore_point from the exported content', () => {
    const r = run({ id: 'd1', transcript: [{ content: 'kept' }], restore_point: { transcript: [{ content: 'DELETED TEXT' }] } });
    expect(r.json.filename).toBe('debate-d1.json');
    expect(r.json.content).toContain('kept');
    expect(r.json.content).not.toContain('DELETED TEXT');
    expect(r.json.content).not.toContain('restore_point');
  });
  it('an ordinary debate is exported as it was sent', () => {
    const body = { id: 'd2', transcript: [{ content: 'a' }] };
    expect(run(body).json.content).toBe(JSON.stringify(body, null, 2));
  });
});
