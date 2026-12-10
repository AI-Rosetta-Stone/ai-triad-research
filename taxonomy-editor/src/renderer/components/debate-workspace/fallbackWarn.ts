// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1768 (TL review of #6527, docs/error-handling.md): a fallback is never silent. Logs a WARN to the console and records it (`system.error`, level warn).
import { getGlobalRecorder } from '@lib/flight-recorder/index';

export function warnFallback(component: string, name: string, message: string): void {
  console.warn(`[${component}] WARN fallback: ${message}`);
  getGlobalRecorder()?.record({
    type: 'system.error', component, level: 'warn', message,
    error: { name, message, stack: '' },
  });
}
