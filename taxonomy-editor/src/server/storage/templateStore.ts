// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Brief template store (t/2853). Mirrors briefExportStore.ts — per-user directory under
// users/<storageUserId>/brief-templates/, each template gets its own subdirectory with
// the .potx blob + record.json. An _index.json provides a flat listing.
// Anonymous users are rejected at the API boundary before any store call.
//
// t/2948: templates are user data kept until the user deletes them, so they live in the
// user-content store. Until t/2948's one-time copy has run and its fallback is removed, the
// default topic also READS the old brief-exports container (which deletes after 30 days)
// and DELETE clears both.

import { ActionableError } from '../../../../lib/debate/errors.js';
import { log } from '../logger.js';
import { getBriefExportBackend, getUserContentBackend, assertSafeId } from './fileIO.js';
import type { StorageBackend } from './storageBackend.js';
import { isAnonymousUser, getStorageUserId } from '../security/userContext.js';
import { userStoreScope, type UserStoreScope } from './userStoreScope.js';

export interface TemplateRecord {
  templateId: string;
  name: string;
  size: number;
  createdAt: string;
}

const TEMPLATE_FILE = 'template.potx';
const INDEX_FILE = '_index.json';

/** This user's template folder for the request topic (t/2172 2a). */
function templates(): UserStoreScope {
  return userStoreScope(getStorageUserId(), 'brief-templates', getUserContentBackend);
}
/** The old brief-exports copy of the same folder, or null where there is none: another topic (nothing was ever written there) or one backend serving both stores. */
function legacyOf(scope: UserStoreScope): UserStoreScope | null {
  const userContent = getUserContentBackend();
  const old = getBriefExportBackend();
  if (scope.backend !== userContent || old === userContent) return null;
  return { backend: old, dir: scope.dir, join: scope.join };
}
const templateFile = (scope: UserStoreScope, templateId: string, name: string): string => scope.join(`template-${templateId}`, name);

async function readIndexOf(backend: StorageBackend, file: string): Promise<TemplateRecord[]> {
  const raw = await backend.readFile(file);
  if (raw === null) return [];
  try { return JSON.parse(raw) as TemplateRecord[]; } catch (err) {
    log.server.warn({ err, file }, 'Template index is not valid JSON; treated as empty');
    return [];
  }
}
/** The index of the new store plus any entry only the old one has (the new one wins). */
async function readIndex(scope: UserStoreScope): Promise<TemplateRecord[]> {
  const entries = await readIndexOf(scope.backend, scope.join(INDEX_FILE));
  const legacy = legacyOf(scope);
  if (legacy === null) return entries;
  const have = new Set(entries.map(e => e.templateId));
  const only = (await readIndexOf(legacy.backend, legacy.join(INDEX_FILE))).filter(e => !have.has(e.templateId));
  return [...entries, ...only];
}
async function writeIndex(scope: UserStoreScope, entries: TemplateRecord[]): Promise<void> {
  await scope.backend.writeFile(scope.join(INDEX_FILE), JSON.stringify(entries, null, 2));
}
async function upsertIndex(rec: TemplateRecord): Promise<void> {
  const scope = templates();
  const entries = await readIndex(scope);
  const i = entries.findIndex(e => e.templateId === rec.templateId);
  if (i >= 0) entries[i] = rec; else entries.push(rec);
  await writeIndex(scope, entries);
}
/** Removes the entry from each index that holds it. The old index is rewritten too, or the deleted template would come back through the fallback read. */
async function removeFromIndex(templateId: string): Promise<void> {
  const scope = templates();
  for (const at of [scope, legacyOf(scope)]) {
    if (at === null) continue;
    const entries = await readIndexOf(at.backend, at.join(INDEX_FILE));
    const filtered = entries.filter(e => e.templateId !== templateId);
    if (filtered.length !== entries.length) await writeIndex(at, filtered);
  }
}

export async function saveTemplate(rec: TemplateRecord, bytes: Buffer): Promise<void> {
  assertSafeId(rec.templateId, 'template id');
  if (isAnonymousUser()) {
    throw new ActionableError({
      goal: 'Store a brief template',
      problem: 'Anonymous users cannot store templates',
      location: 'server/storage/templateStore.ts → saveTemplate',
      nextSteps: ['Sign in to upload brief templates'],
    });
  }
  const scope = templates();
  await scope.backend.writeBinaryFile(templateFile(scope, rec.templateId, TEMPLATE_FILE), bytes);
  await scope.backend.writeFile(templateFile(scope, rec.templateId, 'record.json'), JSON.stringify(rec, null, 2));
  await upsertIndex(rec).catch(err => {
    log.server.warn({ err, templateId: rec.templateId }, 'Template index upsert failed (best-effort)');
  });
}

export async function listTemplates(): Promise<TemplateRecord[]> {
  if (isAnonymousUser()) return [];
  const scope = templates();
  const legacy = legacyOf(scope);
  const listed = await readIndex(scope);
  const present = await Promise.all(listed.map(async e => {
    const file = templateFile(scope, e.templateId, TEMPLATE_FILE);
    const found = await scope.backend.fileExists(file) || (legacy !== null && await legacy.backend.fileExists(file));
    if (!found) log.server.warn({ templateId: e.templateId }, 'Listed template has no file; hidden from the list');
    return found;
  }));
  return listed.filter((_, i) => present[i]);
}

/** The bytes of a stored template. A template that is asked for and not there THROWS: an export must never fall back to the default template in silence (t/2948). */
export async function loadTemplateBytes(templateId: string): Promise<Buffer> {
  assertSafeId(templateId, 'template id');
  if (!isAnonymousUser()) {
    const scope = templates();
    const file = templateFile(scope, templateId, TEMPLATE_FILE);
    const bytes = await scope.backend.readBinaryFile(file);
    if (bytes !== null) return bytes;
    const legacy = legacyOf(scope);
    const old = legacy === null ? null : await legacy.backend.readBinaryFile(file);
    if (old !== null) {
      log.server.warn({ templateId }, 'Template read from the old brief-exports container (not yet copied to user content)');
      return old;
    }
  }
  throw new ActionableError({
    goal: 'Load the chosen brief template',
    problem: `template ${templateId} was not found`,
    location: 'server/storage/templateStore.ts → loadTemplateBytes',
    nextSteps: ['Upload the template again, or export without choosing a template'],
  });
}

export async function deleteTemplate(templateId: string): Promise<void> {
  assertSafeId(templateId, 'template id');
  if (isAnonymousUser()) return;
  const scope = templates();
  // Both backends treat an absent file as done, so any error here is a real failure and must reach the user: a copy left behind would bring the template back.
  for (const at of [scope, legacyOf(scope)]) {
    if (at === null) continue;
    await at.backend.deleteFile(templateFile(scope, templateId, TEMPLATE_FILE));
    await at.backend.deleteFile(templateFile(scope, templateId, 'record.json'));
  }
  await removeFromIndex(templateId);
}
