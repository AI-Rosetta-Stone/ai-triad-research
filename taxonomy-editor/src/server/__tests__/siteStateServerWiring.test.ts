// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2429 store 1: server.ts wires the site-state stores once at startup, before the first request, and hands the state to the context (the admin status view reads it).

import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

describe('server.ts wires the site-state stores (t/2429)', () => {
  const src = fs.readFileSync(path.resolve(__dirname, '..', 'server.ts'), 'utf8');
  it('gates sign-in on the current list and reads the blob lists before it listens (t/2431)', () => {
    expect(src).toContain('authorizedUsersCache = currentAllowlist();');
    expect(src.indexOf('await primeOperatorLists()')).toBeGreaterThan(-1);
    expect(src.indexOf('await primeOperatorLists()')).toBeLessThan(src.indexOf('server.listen('));
  });
  it('calls wireSiteState(process.env) once, before the context is built and before the server listens', () => {
    expect(src.match(/wireSiteState\(process\.env\)/g)).toHaveLength(1);
    expect(src.indexOf('wireSiteState(process.env)')).toBeLessThan(src.indexOf('const serverCtx: ServerCtx'));
    expect(src.indexOf('wireSiteState(process.env)')).toBeLessThan(src.indexOf("server.on('upgrade'"));
  });
  it('puts the state on the context for the admin status view', () => {
    expect(src).toMatch(/const serverCtx: ServerCtx = \{\s*siteState,/);
  });
});
