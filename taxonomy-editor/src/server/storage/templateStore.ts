// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Brief template store (t/2853). Mirrors briefExportStore.ts — per-user directory under
// users/<storageUserId>/brief-templates/, each template gets its own subdirectory with
// the .potx blob + record.json. An _index.json provides a flat listing.
// Anonymous users are rejected at the API boundary before any store call.

import { ActionableError } from '../../../../lib/debate/errors.js';
import { log } from '../logger.js';
import { getBriefExportBackend, assertSafeId } from './fileIO.js';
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
  return userStoreScope(getStorageUserId(), 'brief-templates', getBriefExportBackend, 'brief-exports');
}
const templateFile = (scope: UserStoreScope, templateId: string, name: string): string => scope.join(`template-${templateId}`, name);

async function readIndex(): Promise<TemplateRecord[]> {
  const scope = templates();
  const raw = await scope.backend.readFile(scope.join(INDEX_FILE));
  if (raw === null) return [];
  try { return JSON.parse(raw) as TemplateRecord[]; } catch { /* telemetry — silent by design */ return []; }
}
async function writeIndex(entries: TemplateRecord[]): Promise<void> {
  const scope = templates();
  await scope.backend.writeFile(scope.join(INDEX_FILE), JSON.stringify(entries, null, 2));
}
async function upsertIndex(rec: TemplateRecord): Promise<void> {
  const entries = await readIndex();
  const i = entries.findIndex(e => e.templateId === rec.templateId);
  if (i >= 0) entries[i] = rec; else entries.push(rec);
  await writeIndex(entries);
}
async function removeFromIndex(templateId: string): Promise<void> {
  const entries = await readIndex();
  const filtered = entries.filter(e => e.templateId !== templateId);
  if (filtered.length !== entries.length) await writeIndex(filtered);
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
  return readIndex();
}

export async function loadTemplateBytes(templateId: string): Promise<Buffer | null> {
  assertSafeId(templateId, 'template id');
  if (isAnonymousUser()) return null;
  const scope = templates();
  return scope.backend.readBinaryFile(templateFile(scope, templateId, TEMPLATE_FILE));
}

export async function deleteTemplate(templateId: string): Promise<void> {
  assertSafeId(templateId, 'template id');
  if (isAnonymousUser()) return;
  const scope = templates();
  await scope.backend.deleteFile(templateFile(scope, templateId, TEMPLATE_FILE)).catch(() => { /* absent is fine */ });
  await scope.backend.deleteFile(templateFile(scope, templateId, 'record.json')).catch(() => { /* absent is fine */ });
  void removeFromIndex(templateId).catch(err => {
    log.server.warn({ err, templateId }, 'Template index removal failed (best-effort)');
  });
}
