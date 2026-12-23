// t/2896: add the PI-approved (D-243, t/2896#6) policy entries. Reads the frozen list; dry-run unless --apply.
// usage: node apply_t2896.mjs <data-worktree> [--apply]
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const root = process.argv[2];
const apply = process.argv.includes('--apply');
const dir = path.join(root, 'data-mutations', 't2896');
const file = path.join(root, 'taxonomy', 'Origin', 'policy_actions.json');
const entries = JSON.parse(fs.readFileSync(path.join(dir, 'entries_t2896.json'), 'utf8'))
  .map(({ _source, ...e }) => e); // _source is a citation for the record, not a registry field
const frozen = JSON.parse(fs.readFileSync(path.join(dir, 'frozen_policy_entries.json'), 'utf8'));
const frozenIds = frozen.targets.map((t) => t.id).sort();
if (JSON.stringify(frozenIds) !== JSON.stringify(entries.map((e) => e.id).sort())) throw new Error('entries differ from frozen list');

const text = fs.readFileSync(file, 'utf8');
const before = JSON.parse(text);
if (JSON.stringify(before, null, 2) + '\n' !== text) throw new Error('input does not round-trip byte-for-byte');
const have = new Set(before.policies.map((p) => p.id));
for (const e of entries) if (have.has(e.id)) throw new Error(`id exists: ${e.id}`);

const after = structuredClone(before);
after.policies.push(...entries);
after.policies.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)); // file is string-sorted by id
after.policy_count = after.policies.length;
const out = JSON.stringify(after, null, 2) + '\n';

// 0-collateral: every pre-existing policy deep-equal, only frozen ids added, only policy_count changed at top level
const byId = new Map(after.policies.map((p) => [p.id, p]));
for (const p of before.policies) if (JSON.stringify(byId.get(p.id)) !== JSON.stringify(p)) throw new Error(`changed: ${p.id}`);
const added = after.policies.filter((p) => !have.has(p.id)).map((p) => p.id).sort();
if (JSON.stringify(added) !== JSON.stringify(frozenIds)) throw new Error('added ids differ from frozen');
for (const k of Object.keys(before)) if (k !== 'policies' && k !== 'policy_count' && JSON.stringify(before[k]) !== JSON.stringify(after[k])) throw new Error(`top-level changed: ${k}`);
if (JSON.stringify(JSON.parse(out), null, 2) + '\n' !== out) throw new Error('output not canonical');
console.log(JSON.stringify({ apply, before: before.policies.length, after: after.policies.length, added, sha256: crypto.createHash('sha256').update(out).digest('hex') }));
if (apply) fs.writeFileSync(file, out);
