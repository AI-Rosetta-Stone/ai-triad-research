// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect } from 'vitest';
import { readPublishedDiagnostics } from './publishedDiagnostics';

const failing = (httpStatus: number, problem: string) => () => Promise.reject(Object.assign(new Error(problem), { httpStatus, problem }));

describe('readPublishedDiagnostics (t/3054)', () => {
  it('answers the file', async () => {
    await expect(readPublishedDiagnostics(async () => ({ entries: {} }))).resolves.toEqual({ published: true, file: { entries: {} } });
  });

  it('answers not published only for the 404 with that code', async () => {
    await expect(readPublishedDiagnostics(failing(404, 'GET x failed with HTTP 404: {"code":"diagnostics_not_published"}'))).resolves.toEqual({ published: false });
    await expect(readPublishedDiagnostics(failing(404, 'GET x failed with HTTP 404: {"error":"not found"}'))).rejects.toThrow('404');
    await expect(readPublishedDiagnostics(failing(500, 'diagnostics_not_published'))).rejects.toThrow();
  });
});
