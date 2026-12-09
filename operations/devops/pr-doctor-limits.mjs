// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1740 (Lead p/233#882, from t/1495#18): the PR doctor's time limits. No gh call had a timeout, so a stalled call blocked the run until the next
// 30-minute tick started another one (12-09: a run that never reported; 6.5 min for 34 calls). Two limits, both HARD and validated like the daily
// cap (t/1723): a whole number in a stated range, anything else is an ActionableError, nothing is silently replaced by the default.
//   GH_CALL_TIMEOUT_S   one gh call may take this long, then it is killed (SIGKILL) and the read is a named facts-failed (code ETIMEDOUT)
//   RUN_BUDGET_MIN      the whole sweep may read facts for this long; when it is spent the sweep stops reading, says how many PRs it did not read,
//                       exits non-zero and ACTS ON NOTHING (partial facts are never acted on)

export const GH_CALL_TIMEOUT_S = 60;
export const GH_CALL_TIMEOUT_MIN_S = 5;
export const GH_CALL_TIMEOUT_MAX_S = 300;
export const RUN_BUDGET_MIN = 15;
export const RUN_BUDGET_MIN_MIN = 1;
export const RUN_BUDGET_MAX_MIN = 60;

const LOCATION = 'operations/devops/pr-doctor-limits.mjs';

function actionableError({ goal, problem, nextSteps }) {
  const err = new Error(`  Goal:       ${goal}\n  Problem:    ${problem}\n  Location:   ${LOCATION}\n  Next Steps: ${nextSteps.map((s, i) => `${i + 1}. ${s}`).join(' ')}`);
  return Object.assign(err, { name: 'ActionableError', goal, problem, location: LOCATION, nextSteps });
}

/** A whole number from min to max: a number, or a string of digits only. Returns the number; throws an ActionableError otherwise. */
function wholeInRange(value, { min, max, what, unit }) {
  const ok = (typeof value === 'number' && Number.isInteger(value))
    || (typeof value === 'string' && /^[0-9]{1,6}$/.test(value));
  const n = ok ? Number(value) : NaN;
  if (!ok || !(n >= min && n <= max)) {
    throw actionableError({
      goal: `Run the PR doctor with a valid ${what}`,
      problem: `${what} must be a whole number of ${unit} from ${min} to ${max}; got ${typeof value === 'string' ? JSON.stringify(value) : String(value)}. It is not replaced by the default: a limit that is silently changed is not a limit.`,
      nextSteps: [`Pass a whole number from ${min} to ${max}, or pass nothing to use the default.`],
    });
  }
  return n;
}

/** The per-call timeout in SECONDS, validated. */
export const validateGhCallTimeoutS = (value) => wholeInRange(value, { min: GH_CALL_TIMEOUT_MIN_S, max: GH_CALL_TIMEOUT_MAX_S, what: 'gh call timeout', unit: 'seconds' });
/** The whole-run budget in MINUTES, validated. */
export const validateRunBudgetMin = (value) => wholeInRange(value, { min: RUN_BUDGET_MIN_MIN, max: RUN_BUDGET_MAX_MIN, what: 'run budget', unit: 'minutes' });

/** The execFileSync options every doctor gh call carries for the limit: `timeout` in ms and a kill that cannot be ignored. */
export function ghLimitOptions(seconds = GH_CALL_TIMEOUT_S) {
  return { timeout: validateGhCallTimeoutS(seconds) * 1000, killSignal: 'SIGKILL' };
}

/** The run's deadline in ms since the epoch, from its start. */
export const runDeadlineMs = (startMs, minutes = RUN_BUDGET_MIN) => startMs + validateRunBudgetMin(minutes) * 60_000;
