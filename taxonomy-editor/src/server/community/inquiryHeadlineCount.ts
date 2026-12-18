// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2574 (t/2446): a READ-ONLY, COUNTS-ONLY probe of the stored community inquiries in prod. Question: did a community inquiry published before the t/3742
 * publish-time suppression (2026-09-29) keep a `synthesizedHeadline` on a degraded run, which today's publish step would drop and the read path
 * (`projectStoredForRead('inquiries')`, which serves the stored object as it is) would still serve?
 *
 *   tsx src/server/community/inquiryHeadlineCount.ts
 *
 * What it does (DeployAzure's D-34 conditions, p/332#79): it lists ONLY blobs under `community/inquiries/` of the `community` container (prefix-scoped), reads each
 * one in memory with a REST GET under the signed-in `az` identity (a Storage Blob Data Reader grant on the container, time-boxed, DeployAzure's), and prints COUNTS.
 * It prints no id, title, headline text or blob name, and it writes nothing: no file, no log line, no blob. A blob that is not valid JSON is counted in its own
 * number and never printed. Any failure prints the error's class and HTTP status only (a message can carry a blob URL).
 *
 * The degraded test is the publish step's own (`deriveTruncation`, lib/inquiry/jobStatus.ts): a censored verdict or a budget-binding termination reason.
 */

import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { BlobServiceClient } from '@azure/storage-blob';
import { AzureCliCredential } from '@azure/identity';
import { ActionableError } from '../../../../lib/debate/errors.js';
import { deriveTruncation } from '../../../../lib/inquiry/jobStatus.js';
import type { InquiryResult } from '../../../../lib/inquiry/schema.js';
import { communityContainer } from '../storage/communityContainer.js';

const ACCOUNT_URL = 'https://staitriadkvwl3nywge4iw.blob.core.windows.net';
const PREFIX = 'community/inquiries/';
/** t/3742 began suppressing a degraded run's headline at publish on this date (UTC). */
export const SUPPRESSION_CUTOFF = '2026-09-29T00:00:00.000Z';

export interface InquiryCounts {
  /** Item files read (`inquiry-<id>.json` directly under the prefix). */
  items: number;
  /** Blobs that are not valid JSON objects. Counted, never printed. */
  unparseable: number;
  /** Items with no usable `community_metadata.approved_at`. Counted apart, so the cutoff never silently drops them. */
  noApprovedAt: number;
  /** Items approved before the cutoff. */
  approvedBeforeCutoff: number;
  /** Of those: a non-empty `synthesizedHeadline` AND a degraded run. DeployAzure's question. */
  approvedBeforeCutoffWithDegradedHeadline: number;
  /** The same two conditions on EVERY item, whatever its date: any non-zero value is exposure today. */
  allWithDegradedHeadline: number;
}

export const emptyCounts = (): InquiryCounts => ({ items: 0, unparseable: 0, noApprovedAt: 0, approvedBeforeCutoff: 0, approvedBeforeCutoffWithDegradedHeadline: 0, allWithDegradedHeadline: 0 });

const isRec = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** True for `inquiry-<id>.json` as a direct child of the prefix: not `_index.json`, not a nested path, not another kind of file. */
export function isInquiryItemName(blobName: string): boolean {
  if (!blobName.startsWith(PREFIX)) return false;
  const rest = blobName.slice(PREFIX.length);
  return !rest.includes('/') && /^inquiry-.+\.json$/.test(rest);
}

/** The degraded test of the publish step, tolerant of a stored shape that has no (or a malformed) calibration. */
function isDegraded(item: Record<string, unknown>): boolean {
  if (!Array.isArray(item.calibration)) return false;
  try { return deriveTruncation(item as unknown as InquiryResult).truncated; } catch { /* telemetry — silent by design: a malformed calibration entry is not counted as degraded; nothing is printed about it */ return false; }
}

/** Adds one stored blob's text to `counts`. Pure: it reads nothing but `raw`, and keeps nothing of it. */
export function tallyInquiry(counts: InquiryCounts, raw: string): void {
  counts.items++;
  let item: unknown;
  try { item = JSON.parse(raw); } catch { /* telemetry — silent by design: counted in `unparseable`, never printed */ counts.unparseable++; return; }
  if (!isRec(item)) { counts.unparseable++; return; }
  const meta = item.community_metadata;
  const approvedAt = isRec(meta) && typeof meta.approved_at === 'string' ? Date.parse(meta.approved_at) : Number.NaN;
  const headline = typeof item.synthesizedHeadline === 'string' && item.synthesizedHeadline.trim() !== '';
  const degradedHeadline = headline && isDegraded(item);
  if (degradedHeadline) counts.allWithDegradedHeadline++;
  if (Number.isNaN(approvedAt)) { counts.noApprovedAt++; return; }
  if (approvedAt < Date.parse(SUPPRESSION_CUTOFF)) {
    counts.approvedBeforeCutoff++;
    if (degradedHeadline) counts.approvedBeforeCutoffWithDegradedHeadline++;
  }
}

export function countLines(c: InquiryCounts): string[] {
  return [
    `inquiry item files read: ${c.items}`,
    `not valid JSON (not read further): ${c.unparseable}`,
    `no usable approved_at: ${c.noApprovedAt}`,
    `approved before ${SUPPRESSION_CUTOFF.slice(0, 10)}: ${c.approvedBeforeCutoff}`,
    `  of those, a non-empty synthesizedHeadline on a degraded run: ${c.approvedBeforeCutoffWithDegradedHeadline}`,
    `ALL items (any date), a non-empty synthesizedHeadline on a degraded run: ${c.allWithDegradedHeadline}`,
  ];
}

/** What an error may print: its class and HTTP status. Never its message (it can carry a blob URL). */
function safeError(err: unknown): string {
  const status = (err as { statusCode?: number } | null)?.statusCode;
  return `${(err as Error | null)?.name ?? 'Error'}${status !== undefined ? ` (HTTP ${status})` : ''}`;
}

export async function main(): Promise<void> {
  const container = new BlobServiceClient(ACCOUNT_URL, new AzureCliCredential()).getContainerClient(communityContainer());
  const counts = emptyCounts();
  try {
    for await (const page of container.listBlobsFlat({ prefix: PREFIX }).byPage()) { // an empty page is a normal end of listing
      for (const blob of page.segment.blobItems) {
        if (!isInquiryItemName(blob.name)) continue;
        tallyInquiry(counts, (await container.getBlockBlobClient(blob.name).downloadToBuffer()).toString('utf8'));
      }
    }
  } catch (err) { /* telemetry — silent by design: the ActionableError below carries the error class and HTTP status; recording the SDK error could write a blob URL */
    throw new ActionableError({
      goal: 'Count stored community inquiries (t/2574)', problem: `the read failed: ${safeError(err)}; counts so far: ${counts.items} items`, location: 'community/inquiryHeadlineCount.ts',
      nextSteps: ['Check that the Storage Blob Data Reader grant on the community container is active, then rerun', 'Nothing was written'],
    });
  }
  for (const line of countLines(counts)) console.log(line);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch((err: unknown) => { console.error(err instanceof ActionableError ? err.message.split('\n').slice(0, 6).join('\n') : safeError(err)); process.exit(1); });
