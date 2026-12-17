// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * The shapes of a behaviour_revision value (t/2377 v4), kept in a file with NO imports so the runtime module, the replication gate and the generator can share them without the generator
 * dragging the TypeScript compiler into a shipped server.
 */

/** A plain revision: exactly 12 lowercase hex. The only form that counts toward the replication n, and the only form a CI or prod build accepts. */
export const PLAIN_REVISION = /^[0-9a-f]{12}$/;

/** Every hex form a from-source run may record: plain, or the hash of the real working-tree bytes with a +dirty or +nogit flag. The literal 'unknown' is added by behaviourRevision.ts, never by the generator. */
export const REVISION_FORM = /^[0-9a-f]{12}(\+dirty|\+nogit)?$/;

/** True only for a plain 12-hex revision (what counts toward the replication n). */
export const isPlainRevision = (v: unknown): v is string => typeof v === 'string' && PLAIN_REVISION.test(v);
