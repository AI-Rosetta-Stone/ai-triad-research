// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2661 (Quality p/418#56, TL p/156#148), tests only: two pins on the t/2659 idle close. The web bridge passes the quiet-tab gate to the event bus (without it no socket ever
// closes), and the idle grace is 5 minutes (not seconds: a hidden tab must not drop its socket on a quick tab switch).
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, vi } from 'vitest';
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));

import { SOCKET_IDLE_GRACE_MS, socketGate } from './eventSocket';

const read = (f: string) => fs.readFileSync(path.join(__dirname, f), 'utf8').split(String.fromCharCode(13, 10)).join(String.fromCharCode(10));
const bridge = read('web-bridge.ts');
const block = bridge.slice(bridge.indexOf('const eventBus = createEventBus({'), bridge.indexOf('const addEventListener = eventBus.addEventListener'));

describe('the event socket idle close is wired and bounded (t/2661)', () => {
  it('the web bridge passes socketGate to createEventBus', () => {
    expect(block).toContain('createEventBus({');
    expect(block).toMatch(/\bgate: socketGate\b/);
    expect(bridge).toMatch(/import \{[^}]*\bsocketGate\b[^}]*\} from '\.\/eventSocket'/);
  });

  it('the idle grace is exactly 5 minutes', () => {
    expect(SOCKET_IDLE_GRACE_MS).toBe(5 * 60_000);
  });

  it('socketGate is the direct hidden/idle check, not the poll gate (it must not depend on pollGate.enabled)', () => {
    const src = read('eventSocket.ts');
    expect(src).toContain("import { isTabActive, onTabActiveChange } from '../lib/pollGate'");
    expect(src).not.toMatch(/isPollAllowed|onPollAllowedChange/);
    expect(typeof socketGate.allowed).toBe('function');
  });
});
