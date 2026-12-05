// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/76 (Orca t/4416): SHADOW-MODE decision on whether the t1-approval-guard COULD reuse an older
// reviewer-App approval after a rebase that changed no code. It only reports. It never changes a
// guard verdict, and nothing calls it from the guard's verdict path (TL t/76#6: turning reuse on is
// a separate T2 change after a period of shadow results, back through Second Opinion and the TL).
//
// RULES (SO t/76#3, accepted in full by the TL t/76#6):
//  1. Only a reviewer-App REVIEW can be reused. Approval comments carry no commit, so they never are.
//     The review must be APPROVED (a DISMISSED one is a different state), on a commit other than the
//     head, with no later CHANGES_REQUESTED from the reviewer App.
//  2. The patch-id of the two diffs (base_A..A and base_H..H, `git patch-id --verbatim`) is only a
//     cheap PRE-FILTER that can REFUSE. `--stable` is not used: it ignores whitespace, so a nested and
//     a sibling YAML key hash alike. `--verbatim` still ignores where a hunk lands, so equal ids prove
//     nothing by themselves (a hunk moved between two identical blocks keeps its id).
//  3. THE PROOF: H must be A re-applied onto H's base. `git merge-tree --write-tree --merge-base
//     <base_A> <base_H> <A>` must exit clean (no conflicts) and its tree must equal H's tree. That is
//     placement-sensitive, so the moved-hunk case fails it.
//  4. FAIL CLOSED: any read, git or parse error, an empty diff, or a diff whose file count differs
//     from the expected one means REFUSE. The compare API's JSON `files` list truncates at 300; the
//     diff media type does not (t/76#12), and the file-count check means a silent truncation can never
//     produce a match.
//
// Pure apart from the injected readers: `readDiff(baseSha, headSha)` returns the unified diff text
// (the compare API's diff media type) and `git(args, { input })` returns { status, stdout, stderr }.

export const REUSE = 'would_reuse';
export const REFUSE = 'refuse';

const refuse = (reason, extra = {}) => ({ verdict: REFUSE, reason, ...extra });

// PURE. The newest APPROVED reviewer-App review that is not at the head and is not overridden by a
// later CHANGES_REQUESTED from the reviewer App. Returns { review } or { refusal }.
export function pickReusableApproval({ reviews, reviewerAppLogin, headSha }) {
  if (!reviewerAppLogin) return { refusal: 'no reviewer App login given' };
  const mine = (reviews ?? [])
    .filter((r) => r && r.user?.login === reviewerAppLogin && r.submitted_at)
    .sort((a, b) => Date.parse(a.submitted_at) - Date.parse(b.submitted_at));
  if (mine.length === 0) return { refusal: 'no reviewer-App review on this PR' };
  const last = mine[mine.length - 1];
  if (last.state === 'CHANGES_REQUESTED') return { refusal: 'the reviewer App\'s latest review requests changes' };
  const approvals = mine.filter((r) => r.state === 'APPROVED');
  if (approvals.length === 0) return { refusal: 'no APPROVED reviewer-App review (dismissed or comment-only reviews do not count)' };
  const newest = approvals[approvals.length - 1];
  const laterChanges = mine.some((r) => r.state === 'CHANGES_REQUESTED' && Date.parse(r.submitted_at) > Date.parse(newest.submitted_at));
  if (laterChanges) return { refusal: 'a changes-requested review came after the approval' };
  if (!newest.commit_id) return { refusal: 'the approval carries no commit id' };
  if (newest.commit_id === headSha) return { refusal: 'the approval is already at the head, so there is nothing to reuse' };
  return { review: newest };
}

export function countDiffFiles(diff) {
  return (String(diff ?? '').match(/^diff --git /gm) ?? []).length;
}

// The patch-id (first token) of a diff, `--verbatim`. Throws on a git failure or no output.
export function verbatimPatchId(diff, git) {
  const r = git(['patch-id', '--verbatim'], { input: diff });
  if (r.status !== 0) throw new Error(`git patch-id failed: ${String(r.stderr ?? '').trim().slice(0, 200)}`);
  const id = String(r.stdout ?? '').trim().split(/\s+/)[0];
  if (!/^[0-9a-f]{40}$/.test(id)) throw new Error('git patch-id printed no id (empty diff)');
  return id;
}

// DECIDE. Inputs: reviews, reviewerAppLogin, headSha (H), baseA / baseH (the merge bases of A and H
// with the PR's base branch), readDiff, git, and optionally expectedFilesA / expectedFilesH (the file
// counts the API reports for each side). Never throws: any error is a refusal.
export function approvalReuseVerdict(input) {
  const { reviews, reviewerAppLogin, headSha, baseA, baseH, readDiff, git, expectedFilesA = null, expectedFilesH = null } = input;
  try {
    const picked = pickReusableApproval({ reviews, reviewerAppLogin, headSha });
    if (picked.refusal) return refuse(picked.refusal);
    const A = picked.review.commit_id;
    const need = { baseA, baseH, headSha };
    for (const [k, v] of Object.entries(need)) {
      if (!/^[0-9a-f]{7,40}$/.test(String(v ?? ''))) return refuse(`missing or malformed ${k}`, { approvedSha: A });
    }

    // Pre-filter: the two diffs must exist, be whole, and carry the same verbatim patch-id.
    const diffA = readDiff(baseA, A);
    const diffH = readDiff(baseH, headSha);
    const filesA = countDiffFiles(diffA);
    const filesH = countDiffFiles(diffH);
    if (filesA === 0 || filesH === 0) return refuse('a diff came back empty', { approvedSha: A });
    if (expectedFilesA != null && filesA !== expectedFilesA) return refuse(`approved diff has ${filesA} files, the API reports ${expectedFilesA} (truncated)`, { approvedSha: A });
    if (expectedFilesH != null && filesH !== expectedFilesH) return refuse(`head diff has ${filesH} files, the API reports ${expectedFilesH} (truncated)`, { approvedSha: A });
    if (filesA !== filesH) return refuse(`the diffs touch a different number of files (${filesA} vs ${filesH})`, { approvedSha: A });
    const idA = verbatimPatchId(diffA, git);
    const idH = verbatimPatchId(diffH, git);
    if (idA !== idH) return refuse('the patch-ids differ, so the code changed', { approvedSha: A });

    // Proof: A's change re-applied onto H's base must give exactly H's tree.
    const mt = git(['merge-tree', '--write-tree', '--merge-base', baseA, baseH, A]);
    if (mt.status === 1) return refuse('re-applying the approved change onto the new base conflicts', { approvedSha: A, patchIdMatch: true });
    if (mt.status !== 0) return refuse(`git merge-tree failed: ${String(mt.stderr ?? '').trim().slice(0, 200)}`, { approvedSha: A });
    const reapplied = String(mt.stdout ?? '').trim().split(/\s+/)[0];
    const headTree = git(['rev-parse', `${headSha}^{tree}`]);
    if (headTree.status !== 0) return refuse('could not read the head tree', { approvedSha: A });
    if (!/^[0-9a-f]{40}$/.test(reapplied)) return refuse('git merge-tree printed no tree', { approvedSha: A });
    if (reapplied !== String(headTree.stdout).trim()) {
      return refuse('the re-applied tree differs from the head tree (a moved hunk or an extra change)', { approvedSha: A, patchIdMatch: true });
    }
    return { verdict: REUSE, reason: `head ${String(headSha).slice(0, 9)} is the approved commit ${A.slice(0, 9)} re-applied onto the new base`, approvedSha: A, patchIdMatch: true };
  } catch (err) {
    return refuse(`could not evaluate: ${err?.message ?? err}`);
  }
}
