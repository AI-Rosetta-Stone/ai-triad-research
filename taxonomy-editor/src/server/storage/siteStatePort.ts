// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2426 (D-195 c): the blob side of the site-state store, as a small port so the module's phase logic is tested against an in-memory fake and the Azure SDK is touched in one place.
 *
 * Every blob lives under `site-state/` in the user-content container (`user-content`, `staging-user-content`; Security's ruling, t/2425). The NATIVE ETag is the version tag:
 * reads return it, writes are `If-Match <etag>` (or `If-None-Match: *` for a blob that must not exist yet), and a refused precondition is `StateConflictError`, never a retry
 * here. Nothing in this file knows a store, a phase or a file path.
 */

import { BlobServiceClient, type ContainerClient, RestError } from '@azure/storage-blob';
import { DefaultAzureCredential } from '@azure/identity';

/** Every site-state blob name starts with this. The module builds names; nothing derives one from a file path. */
export const SITE_STATE_PREFIX = 'site-state/';

/** A write was refused because the blob is no longer the version that was read (412), or already exists when it had to be absent (409/412). */
export class StateConflictError extends Error {
  readonly code = 'STATE_WRITE_CONFLICT';
  constructor(readonly blobName: string) { super(`site-state write refused: ${blobName} changed since it was read`); this.name = 'StateConflictError'; }
}

/** What the module needs of a blob service. `etag` is opaque to the module. */
export interface StateBlobPort {
  /** The blob's text and etag, or null when it does not exist. Throws on any other failure. */
  read(name: string): Promise<{ text: string; etag: string } | null>;
  /** Cheap refresh: `notModified` when the etag still matches (no download), the new content when it changed, null when the blob is gone. */
  readIfChanged(name: string, etag: string): Promise<{ notModified: true } | { notModified: false; text: string; etag: string } | null>;
  /** Writes only against `expected`: an etag (If-Match) or `null` (the blob must be absent). Returns the new etag; throws `StateConflictError` when refused. */
  write(name: string, text: string, expected: string | null): Promise<{ etag: string }>;
}

/** A state blob is a small JSON document; anything larger is refused before it is concatenated. */
export const MAX_STATE_BYTES = 4 * 1024 * 1024;

function status(err: unknown): number | undefined { return err instanceof RestError ? err.statusCode : undefined; }

/** The Azure implementation over one container. */
export function azureStatePort(container: ContainerClient): StateBlobPort {
  const download = async (name: string, ifNoneMatch?: string): Promise<{ text: string; etag: string } | 'not-modified' | null> => {
    try {
      const res = await container.getBlockBlobClient(name).download(0, undefined, ifNoneMatch ? { conditions: { ifNoneMatch } } : undefined);
      if ((res.contentLength ?? 0) > MAX_STATE_BYTES) throw new RangeError(`site-state blob ${name.slice(0, 80)} is larger than ${MAX_STATE_BYTES} bytes`);
      const chunks: Buffer[] = [];
      let total = 0;
      for await (const c of res.readableStreamBody ?? []) {
        const b = Buffer.isBuffer(c) ? c : Buffer.from(c as never);
        total += b.length;
        if (total > MAX_STATE_BYTES) throw new RangeError(`site-state blob ${name.slice(0, 80)} is larger than ${MAX_STATE_BYTES} bytes`);
        chunks.push(b);
      }
      return { text: Buffer.concat(chunks).toString('utf8'), etag: res.etag ?? '' };
    // eslint-disable-next-line local/require-warn-on-degraded-catch-return -- 304 and 404 are the service's own answers (unchanged, absent), not a degraded path; every other status is rethrown
    } catch (err) { /* telemetry — silent by design: 304/404 are answers; anything else is rethrown to the module, which counts and WARNs it */
      if (status(err) === 304) return 'not-modified';
      // Only the blob's own absence is "absent". A 404 for the container (wrong name, prod and staging mixed up) or any other 404 is a failure, never an empty store (Security t/2426#5).
      if (err instanceof RestError && err.code === 'BlobNotFound') return null;
      throw err;
    }
  };
  return {
    async read(name) { const r = await download(name); return r === 'not-modified' ? null : r; },
    async readIfChanged(name, etag) {
      const r = await download(name, etag);
      if (r === 'not-modified') return { notModified: true };
      return r === null ? null : { notModified: false, text: r.text, etag: r.etag };
    },
    async write(name, text, expected) {
      try {
        const body = Buffer.from(text, 'utf8');
        const res = await container.getBlockBlobClient(name).upload(body, body.length, {
          blobHTTPHeaders: { blobContentType: 'application/json; charset=utf-8' },
          conditions: expected === null ? { ifNoneMatch: '*' } : { ifMatch: expected },
        });
        return { etag: res.etag ?? '' };
      } catch (err) { /* telemetry — silent by design: a refused precondition becomes StateConflictError; anything else is rethrown to the module, which counts and WARNs it */
        const s = status(err);
        const code = err instanceof RestError ? err.code : undefined;
        if (s === 412 || (s === 409 && code === 'BlobAlreadyExists')) throw new StateConflictError(name); // any other 409 (a lease, an immutability policy) is a failure, not a retryable conflict
        throw err;
      }
    },
  };
}

/** The production port: `AZURE_STORAGE_ACCOUNT_URL` plus the user-content container, authenticated by the managed identity. Null when no account is configured (local, desktop). */
export function azureStatePortFromEnv(env: NodeJS.ProcessEnv, containerName: string): StateBlobPort | null {
  const accountUrl = env.AZURE_STORAGE_ACCOUNT_URL?.trim();
  if (!accountUrl) return null;
  return azureStatePort(new BlobServiceClient(accountUrl, new DefaultAzureCredential()).getContainerClient(containerName));
}
