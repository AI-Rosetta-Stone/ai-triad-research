// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/3052 (TL t/3051#6.4): filtering and scrubbing a debate's diagnostics takes hundreds of
 * milliseconds (median 253 ms, up to 1.5 s on 336 real debates), so it runs off the server's main
 * thread. This file is both the worker entry and the one function it runs.
 */

import { parentPort, workerData } from 'node:worker_threads';
import { buildPublishedDiagnostics, evidenceCountsOf } from './communityDiagnostics.js';

export interface DiagnosticsJob { submitted: unknown; publishedEntryIds: string[] }
export interface DiagnosticsResult { text: string; redactions: number; evidenceCounts: Record<string, number> }

export function runDiagnosticsJob(job: DiagnosticsJob): DiagnosticsResult | null {
  const built = buildPublishedDiagnostics(job.submitted, new Set(job.publishedEntryIds));
  return built ? { text: JSON.stringify(built.document), redactions: built.redactions, evidenceCounts: evidenceCountsOf(built.document) } : null;
}

// Only when started as this module's own worker; a test runner's worker threads import it too.
if (parentPort && (workerData as { communityDiagnostics?: true } | null)?.communityDiagnostics) {
  const port = parentPort;
  port.on('message', (job: DiagnosticsJob) => port.postMessage(runDiagnosticsJob(job)));
}
