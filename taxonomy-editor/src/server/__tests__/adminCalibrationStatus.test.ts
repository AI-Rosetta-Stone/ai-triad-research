// @vitest-environment node

/**
 * t/2172: the calibration curation routes answer a refusal with its own status and code. Under a non-default topic the calibration store refuses with 403
 * TOPIC_PACK_STORE_DEFAULT_ONLY; the catches used to read only `statusCode`, so it came out as a 500.
 */

import { describe, it, expect, vi } from 'vitest';
import type { ServerResponse } from 'http';
import { ActionableError } from '../../../../lib/debate/errors.js';

const refusal = () => new ActionableError({
  goal: 'Curate calibration', problem: 'default topic only', location: 'test', nextSteps: ['none'],
  code: 'TOPIC_PACK_STORE_DEFAULT_ONLY', httpStatus: 403,
});

vi.mock('../community/community.js', async (orig) => ({ ...(await orig<typeof import('../community/community.js')>()), isAdmin: () => true }));
vi.mock('../storage/fileIO.js', async (orig) => ({
  ...(await orig<typeof import('../storage/fileIO.js')>()),
  listPendingCalibration: async () => { throw refusal(); },
  promoteCalibrationEntries: async () => { throw refusal(); },
  rejectCalibrationEntries: async () => { throw refusal(); },
}));

import { registerAdminRoutes } from '../routes/admin.js';
import type { Router } from '../httpKit.js';
import type { ServerCtx } from '../routes/context.js';

type Handler = (req: unknown, res: ServerResponse, body: unknown) => Promise<void>;
const handlers = new Map<string, Handler>();
const add = (method: string) => (route: string, handler: Handler) => { handlers.set(`${method} ${route}`, handler); };
registerAdminRoutes(
  { get: add('GET'), post: add('POST'), put: add('PUT'), del: add('DELETE') } as unknown as Router,
  { ensureSessionBranch: async () => {} } as unknown as ServerCtx,
);

describe('calibration curation routes and a refusal status (t/2172)', () => {
  it.each([
    ['GET /api/admin/calibration/pending', undefined],
    ['POST /api/admin/calibration/promote', { source: 's', entryIds: ['e1'] }],
    ['POST /api/admin/calibration/reject', { source: 's', entryIds: ['e1'], reason: 'r' }],
  ])('%s answers 403 with the code', async (route, body) => {
    let status = 0;
    let sent = '';
    const res = { writeHead: (s: number) => { status = s; }, setHeader: () => {}, getHeader: () => undefined, end: (b: string) => { sent = b; } } as unknown as ServerResponse;
    await handlers.get(route)!({}, res, body);
    expect(status).toBe(403);
    expect(sent).toContain('TOPIC_PACK_STORE_DEFAULT_ONLY');
  });
});
