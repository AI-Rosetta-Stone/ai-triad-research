// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/940 item 20: runner for communityCleanup.ts against the hosted `community` container. See that file for the
 * four modes. Auth is DefaultAzureCredential. Only `plan` and `verify` are read-only; `apply` and `prune` write
 * only with `--apply`, and only after `--go <record hash>` matches the frozen record.
 *
 *   cd taxonomy-editor
 *   npx tsx src/server/community/communityCleanupCli.ts plan   --account-url URL --out record.json [--mode t693-owner (--vault-url KV_URL | --secret-env VAR)] [--print-record]
 *   npx tsx src/server/community/communityCleanupCli.ts apply  --account-url URL --record record.json --go <hash> [--apply]
 *   npx tsx src/server/community/communityCleanupCli.ts verify --account-url URL --record record.json
 *   npx tsx src/server/community/communityCleanupCli.ts prune  --account-url URL --record record.json --go <hash> [--print-plan] [--plan-sha <hash> --apply]
 *
 * In a headless job, add `--secret-env VAR` (apply too, t693-owner) and `--record-env VAR` instead of `--record FILE`.
 * Output is counts, the record hash, and (plan) key NAMES and counts. No blob content is printed. The record holds
 * blob names, which are public community item ids, and hashes.
 */

import fs from 'fs';
import { BlobServiceClient, type ContainerClient } from '@azure/storage-blob';
import { DefaultAzureCredential } from '@azure/identity';
import { ActionableError } from '../../../../lib/debate/errors.js';
import { makeArgs, loadRecord as loadRecordFrom, installPseudonymKey as installKey, recordLine } from './communityCleanupCliArgs.js';
import { planCleanup, applyCleanup, verifyCleanup, pruneVersions, type CleanupStore, type CleanupRecord } from './communityCleanup.js';

const args = makeArgs(process.argv);
const { arg, flag, need } = args;

function azureStore(container: ContainerClient): CleanupStore {
  return {
    async list(dir) {
      const prefix = `${dir.replace(/\/$/, '')}/`;
      const names: string[] = [];
      for await (const item of container.listBlobsByHierarchy('/', { prefix })) if (item.kind === 'blob') names.push(item.name.slice(prefix.length));
      return names;
    },
    async read(path) {
      const blob = container.getBlobClient(path);
      if (!(await blob.exists())) return null;
      const res = await blob.download();
      const chunks: Buffer[] = [];
      for await (const c of res.readableStreamBody as AsyncIterable<Buffer>) chunks.push(Buffer.from(c));
      return { text: Buffer.concat(chunks).toString('utf8'), etag: res.etag };
    },
    async write(path, text, etag) {
      const data = Buffer.from(text, 'utf8');
      await container.getBlockBlobClient(path).upload(data, data.byteLength, {
        blobHTTPHeaders: { blobContentType: 'application/json; charset=utf-8' },
        ...(etag ? { conditions: { ifMatch: etag } } : {}),
      });
    },
    async remove(path) { await container.getBlobClient(path).deleteIfExists({ deleteSnapshots: 'include' }); },
    async listVersions(path) {
      const out: { versionId: string; isCurrent: boolean }[] = [];
      for await (const b of container.listBlobsFlat({ prefix: path, includeVersions: true })) {
        if (b.name === path && b.versionId) out.push({ versionId: b.versionId, isCurrent: b.isCurrentVersion === true });
      }
      return out;
    },
    async deleteVersion(path, versionId) { await container.getBlobClient(path).withVersion(versionId).delete(); },
  };
}

const loadRecord = (): CleanupRecord => loadRecordFrom(args, process.env);
const installPseudonymKey = (): Promise<void> => installKey(args, process.env);

async function main(): Promise<void> {
  const mode = process.argv[2];
  const accountUrl = need('account-url');
  const container = new BlobServiceClient(accountUrl, new DefaultAzureCredential()).getContainerClient(arg('container') ?? 'community');
  const store = azureStore(container);
  if (mode === 'plan') {
    const cleanMode = arg('mode') === 't693-owner' ? 't693-owner' : 't940'; // t/1002: --mode t693-owner
    if (cleanMode === 't693-owner') await installPseudonymKey();
    const record = await planCleanup(store, cleanMode);
    if (arg('out')) fs.writeFileSync(need('out'), JSON.stringify(record, null, 2), 'utf8');
    // A headless job keeps no file: the record (blob names, hashes, key names; no values) goes to the log on one line.
    if (flag('print-record')) console.log(recordLine(record));
    console.log(JSON.stringify({ recordSha256: record.sha256, counts: record.counts, removedKeyCounts: record.removedKeyCounts }, null, 2));
  } else if (mode === 'apply') {
    const record = loadRecord();
    if (record.mode === 't693-owner') await installPseudonymKey();
    console.log(JSON.stringify(await applyCleanup(store, record, { go: need('go'), apply: flag('apply') }), null, 2));
  } else if (mode === 'verify') {
    console.log(JSON.stringify(await verifyCleanup(store, loadRecord()), null, 2));
  } else if (mode === 'prune') {
    console.log(JSON.stringify(await pruneVersions(store, loadRecord(), { go: need('go'), apply: flag('apply'), printPlan: flag('print-plan'), planSha: arg('plan-sha') }), null, 2));
  } else {
    throw new ActionableError({ goal: 'Run the t/940 community cleanup', problem: 'Unknown mode', location: 'communityCleanupCli', nextSteps: ['Use plan, apply, verify or prune'] });
  }
}

main().catch((err) => {
  // Class only: a storage error message can carry a blob name.
  console.error(`communityCleanup failed: ${(err as Error)?.name ?? 'Error'}`);
  process.exit(1);
});
