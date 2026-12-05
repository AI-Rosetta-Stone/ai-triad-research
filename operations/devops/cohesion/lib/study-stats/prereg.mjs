// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1135: the pre-registration gate of study-analysis-plan.md section 5. `outcomes` refuses to compute unless the preregistration file exists, its
// prediction hash equals a recomputed SHA-256 of prediction.json, and the plan file's blob sha matches the one recorded. Pure over injected readers.

import fs from 'node:fs';
import crypto from 'node:crypto';
import { actionableError } from '../git-cochange/index.mjs';

export const sha256Bytes = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

/** The git blob id of `bytes` (what `git hash-object` gives for these exact bytes). */
export const gitBlobSha = (bytes) => {
  const b = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  return crypto.createHash('sha1').update(Buffer.concat([Buffer.from(`blob ${b.length}\0`), b])).digest('hex');
};

const refuse = (problem, nextSteps) => actionableError({
  goal: 'Compute the study outcomes only after the pre-registration (plan section 5)', problem, location: 'operations/devops/cohesion/study.mjs outcomes', nextSteps,
});

/**
 * Throws an ActionableError (the refusal) unless: the preregistration file exists and parses; prediction.json exists; sha256(prediction.json bytes) equals
 * the recorded predictionSha256; sha256(mde.json bytes) equals the recorded mdeSha256; the plan's blob sha (planBlobSha(planFile)) equals the recorded planBlobSha.
 * Returns { prereg, predictionBytes, mdeBytes }.
 */
export function verifyPreregistration({ preregFile, predictionFile, mdeFile, planFile, planBlobSha }) {
  if (!fs.existsSync(preregFile)) {
    throw refuse(`the preregistration file ${preregFile} does not exist`, ['Run `node study.mjs predict` (replay prediction only), commit study-preregistration.json, then run outcomes']);
  }
  let prereg;
  try { prereg = JSON.parse(fs.readFileSync(preregFile, 'utf8')); } catch (err) {
    throw refuse(`the preregistration file ${preregFile} is not valid JSON: ${err.message}`, ['Restore it from git; do not edit it']);
  }
  if (!prereg.predictionSha256 || !prereg.planBlobSha) {
    throw refuse(`the preregistration file ${preregFile} lacks predictionSha256 or planBlobSha`, ['Restore it from git; do not edit it']);
  }
  if (!fs.existsSync(predictionFile)) {
    throw refuse(`prediction.json is missing at ${predictionFile}`, ['Run `node study.mjs predict` again on the same commit; its hash must equal the committed one']);
  }
  const predictionBytes = fs.readFileSync(predictionFile);
  const actual = sha256Bytes(predictionBytes);
  if (actual !== prereg.predictionSha256) {
    throw refuse(`the SHA-256 of ${predictionFile} is ${actual}, the preregistration recorded ${prereg.predictionSha256}`, [
      'The prediction changed after it was registered: restore prediction.json, or if the change is deliberate record it as a dated amendment and register again before outcomes',
    ]);
  }
  if (!prereg.mdeSha256) {
    throw refuse(`the preregistration file ${preregFile} records no mdeSha256: the MDE was not registered`, ['Run `node study.mjs mde` (placebo and treated PRE data only), commit study-preregistration.json, then run outcomes']);
  }
  if (!mdeFile || !fs.existsSync(mdeFile)) {
    throw refuse(`mde.json is missing at ${mdeFile}`, ['Run `node study.mjs mde` again on the same commit; its hash must equal the committed one']);
  }
  const mdeBytes = fs.readFileSync(mdeFile);
  const mdeActual = sha256Bytes(mdeBytes);
  if (mdeActual !== prereg.mdeSha256) {
    throw refuse(`the SHA-256 of ${mdeFile} is ${mdeActual}, the preregistration recorded ${prereg.mdeSha256}`, ['The MDE changed after it was registered: restore mde.json, or record a dated amendment and register again before outcomes']);
  }
  const planNow = planBlobSha(planFile);
  if (planNow !== prereg.planBlobSha) {
    throw refuse(`the plan file blob sha is ${planNow}, the preregistration recorded ${prereg.planBlobSha}`, ['The plan was edited after registration: changes are dated amendments at the foot and need a new registration']);
  }
  return { prereg, predictionBytes, mdeBytes };
}
