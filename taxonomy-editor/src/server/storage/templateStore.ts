// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Brief template store (t/2853). Mirrors briefExportStore.ts — per-user directory under
// users/<storageUserId>/brief-templates/, each template gets its own subdirectory with
// the .potx blob + record.json. An _index.json provides a flat listing.
// Anonymous users are rejected at the API boundary before any store call.
//
// t/2948: templates are user data kept until the user deletes them, so they live in the
// user-content store, never in brief-exports (which deletes after 30 days).

import { ActionableError } from '../../../../lib/debate/errors.js';
import { log } from '../logger.js';
import { getUserContentBackend, assertSafeId } from './fileIO.js';
import { listingStore } from './listingStore.js';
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
const templateFile = (scope: UserStoreScope, templateId: string, name: string): string => scope.join(`template-${templateId}`, name);

async function readIndex(scope: UserStoreScope): Promise<TemplateRecord[]> {
  const file = scope.join(INDEX_FILE);
  const raw = await listingStore(scope.backend).readFile(file);
  if (raw === null) return [];
  try { return JSON.parse(raw) as TemplateRecord[]; } catch (err) {
    log.server.warn({ err, file }, 'Template index is not valid JSON; treated as empty');
    return [];
  }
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
async function removeFromIndex(templateId: string): Promise<void> {
  const scope = templates();
  const entries = await readIndex(scope);
  const filtered = entries.filter(e => e.templateId !== templateId);
  if (filtered.length !== entries.length) await writeIndex(scope, filtered);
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
  const store = listingStore(scope.backend);
  const listed = await readIndex(scope);
  const present = await Promise.all(listed.map(async e => {
    const found = await store.fileExists(templateFile(scope, e.templateId, TEMPLATE_FILE));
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
    const bytes = await scope.backend.readBinaryFile(templateFile(scope, templateId, TEMPLATE_FILE));
    if (bytes !== null) return bytes;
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
  // Both backends treat an absent file as done, so any error here is a real failure and reaches the user.
  await scope.backend.deleteFile(templateFile(scope, templateId, TEMPLATE_FILE), { intent: 'user-delete', source: 'deleteTemplate' });
  await scope.backend.deleteFile(templateFile(scope, templateId, 'record.json'), { intent: 'user-delete', source: 'deleteTemplate' });
  await removeFromIndex(templateId);
}
