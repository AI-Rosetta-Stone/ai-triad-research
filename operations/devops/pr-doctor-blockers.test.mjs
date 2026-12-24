// t/2863: the doctor's proven blockers. Run: node --test operations/devops/pr-doctor-blockers.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { blockerNotes, annotateBlockers } from './pr-doctor-blockers.mjs';
import { decideActions, TEMPLATES } from './pr-doctor-decide.mjs';

const HEAD = 'a'.repeat(40);
const APP = 'reviewer[bot]';
const NOW = Date.parse('2026-12-23T12:00:00Z');
const table = (n) => ['| Ticket | Owner |', '|---|---|', ...Array.from({ length: n }, (_, i) => `| t/${i + 1} | DevOps |`)].join('\n');
const approval = (role, commitId = HEAD, extra = {}) => ({ state: 'APPROVED', commitId, login: APP, body: `Approved (${role}): ok`, submittedAt: '2026-12-23T10:00:00Z', ...extra });
function item({ headRef = 'fix/x', body = 'Tier: T1', reviews = [], roleReview, author = 'someone', isDraft = false } = {}) {
  return {
    number: 7, ok: true, blocker: { class: 'merge-conflict' }, owner: { to: 'owner-id', why: 'test' }, infra: {},
    facts: { isDraft, labels: [], body, runs: [], roleReview: roleReview === undefined ? { reviews, reviewerAppLogin: APP } : roleReview },
    meta: { headSha: HEAD, headRef, authorLogin: author, createdAt: '2026-12-23T09:00:00Z' },
  };
}
const notes = (o) => blockerNotes(item(o), NOW);

test('a feat/ PR with 2 tickets and 1 owner is feature_too_small; with 3 tickets it is not', () => {
  assert.match(notes({ headRef: 'feat/t1-x', body: table(2) }).join(), /feature_too_small\): its ticket table names 2 ticket\(s\) and 1 owner/);
  assert.deepEqual(notes({ headRef: 'feat/t1-x', body: table(3) }), []);
  assert.deepEqual(notes({ headRef: 'train/devops-20261223a', body: table(1) }), [], 'the rule is for feature branches only');
});

test('Requires: Security is unmet until a reviewer-App Security approval at the exact head', () => {
  const body = 'Tier: T1\nRequires: Security';
  assert.match(notes({ body }).join(), /Unmet .*from: Security/);
  assert.match(notes({ body, reviews: [approval('Security', 'b'.repeat(40))] }).join(), /from: Security/, 'an old-head approval does not count');
  assert.match(notes({ body, reviews: [approval('Security', HEAD, { login: 'other' })] }).join(), /from: Security/, 'another login does not count');
  assert.deepEqual(notes({ body, reviews: [approval('Security')] }), []);
});

test('a Tech Lead approval\'s Requires: line counts at T1, but not at T0 or for Dependabot', () => {
  const reviews = [approval('Tech Lead', HEAD, { body: 'Approved (Tech Lead): ok\nRequires: Security' })];
  assert.match(notes({ reviews }).join(), /from: Security/);
  assert.deepEqual(notes({ reviews, body: 'Tier: T0' }), []);
  assert.deepEqual(notes({ reviews, author: 'dependabot[bot]' }), []);
});

test('unknown Requires role text never reaches notes, pings, or skip reasons', () => {
  const marker = 'PRDOCTOR-INJECTION-MARKER';
  const pr = item({ body: `Tier: T1\nRequires: ${marker}` });
  const note = blockerNotes(pr, NOW).join('\n');
  const decision = decideActions([pr], { keys: {}, episodes: {} }, NOW, {});
  const [action] = decision.actions;
  const ping = TEMPLATES[action.template](action);
  const skipped = [{ pr: 7, reason: 'idle' }];
  annotateBlockers([pr], [], skipped, NOW);
  assert.ok(!note.includes(marker));
  assert.ok(!decision.notes.some(({ note: text }) => text.includes(marker)));
  assert.ok(!ping.includes(marker));
  assert.ok(!skipped[0].reason.includes(marker));
});

test('facts that were not read say "could not be evaluated", never met or unmet', () => {
  assert.match(notes({ roleReview: null }).join(), /Requires:` roles could not be evaluated: the reviews were not read/);
  assert.equal(blockerNotes({ ...item({ headRef: 'feat/t1-x' }), facts: { isDraft: false } }, NOW).filter((l) => /could not be evaluated/.test(l)).length, 2);
});

test('a throwing read is reported, not thrown', () => {
  const roleReview = { reviewerAppLogin: APP, get reviews() { throw new Error('boom'); } };
  assert.match(notes({ roleReview }).join(), /could not be evaluated: boom/);
});

test('the ping and nothing else changes: both conditions appear once each; a clean PR\'s ping is unchanged', () => {
  const run = (o) => decideActions([item(o)], { keys: {}, episodes: {} }, NOW, {}).actions;
  const [a] = run({ headRef: 'feat/t1-x', body: `${table(2)}\nRequires: Security` });
  const text = TEMPLATES[a.template](a);
  assert.equal(text.match(/feature_too_small/g).length, 1);
  assert.equal(text.match(/Unmet `Requires:`/g).length, 1);
  const [clean] = run({});
  assert.equal(clean.blockers, undefined);
  assert.equal(TEMPLATES[clean.template](clean), TEMPLATES[clean.template]({ ...clean, blockers: [] }));
  assert.equal(TEMPLATES[clean.template](clean).includes('\n'), false);
});

test('skip reasons carry the note; drafts and failed reads are left alone', () => {
  const skipped = [{ pr: 7, reason: 'idle' }];
  annotateBlockers([item({ body: 'Requires: Security' })], [], skipped, NOW);
  assert.match(skipped[0].reason, /^idle \| Unmet/);
  const left = [{ pr: 7, reason: 'draft' }];
  annotateBlockers([item({ body: 'Requires: Security', isDraft: true }), { number: 7, ok: false }], [], left, NOW);
  assert.equal(left[0].reason, 'draft');
});

test('t/3085: a check that throws is warned by name, and the warning reaches the decision notes the sweep logs', () => {
  const broken = { ...item({}), facts: { isDraft: false, labels: [], runs: [], body: '', get roleReview() { throw new Error('boom'); } } };
  const warned = [];
  blockerNotes(broken, NOW, (w) => warned.push(w));
  assert.deepEqual(warned.length, 1);
  assert.match(warned[0], /`Requires:` roles threw: boom/);
  const warnings = [];
  annotateBlockers([broken], [], [], NOW, warnings);
  assert.deepEqual(warnings.map((w) => w.pr), [7]);
  const viaDecide = decideActions([item({ roleReview: { reviewerAppLogin: APP, get reviews() { return reviewsThatThrowLater(); } } })], { keys: {}, episodes: {} }, NOW, {});
  assert.ok(viaDecide.notes.some((n) => n.pr === 7 && /threw: late/.test(n.note)));
});
let reads = 0;
const reviewsThatThrowLater = () => { reads += 1; if (reads > 1) throw new Error('late'); return []; };
