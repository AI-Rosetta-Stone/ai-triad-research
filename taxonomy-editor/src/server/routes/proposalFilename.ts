// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2034 (t/1943): the proposals routes name a file at the DATA ROOT, so they take only proposal names, on every backend. Without this a request
// could write or read any root-level file whose name is a safe name, topic.json (the topic manifest) among them. The pattern is the one
// storage/dataRepoWriteAllowlist.ts admits at the root (and fileIO.listProposals lists), case-sensitive on purpose: on a case-insensitive
// filesystem 'TOPIC.json' must not slip past as another name.

import { ActionableError } from '../../../../lib/debate/errors.js';

export const PROPOSAL_FILENAME_RE = /^taxonomy-proposal[A-Za-z0-9_.-]*\.json$/;

/** Throws a 400 ActionableError (code INVALID_PROPOSAL_FILENAME) unless `value` is a proposal file name. */
export function assertProposalFilename(value: string): void {
  if (PROPOSAL_FILENAME_RE.test(value) && !value.includes('..')) return; // the pattern has no separator, so no traversal; '..' is refused as fileIO.assertSafeFilename does
  throw Object.assign(new ActionableError({
    goal: 'Validate input parameter',
    problem: `Invalid proposal filename: must look like taxonomy-proposal*.json, got "${value.slice(0, 80)}"`,
    location: 'server/routes/proposalFilename.ts → assertProposalFilename',
    nextSteps: ['Use a name that starts with taxonomy-proposal and ends .json (the names GET /api/proposals lists)'],
    httpStatus: 400,
    code: 'INVALID_PROPOSAL_FILENAME',
  }), { statusCode: 400 }); // httpStatus for the routes that catch, statusCode for the central handler (server.ts), as assertSafeFilename does
}
