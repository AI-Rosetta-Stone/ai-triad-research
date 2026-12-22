// t/2901: the per-group gate run for `cite_shortlist_enabled` (CL ruling t/2901#2 item 3, amendments #6).
// Replays selectCiteShortlist (the code under test, imported from this worktree) on stored statement turns. No model calls.
// Groups cross model with era (calendar month of the debate's created_at by default, ISO week with era=week), because retention figures from one pooled run leave the two
// unseparated. Per group: (a) share of cite refs inside the shortlist, (b) self-found retention as k of m (refs the plan and brief did
// not name). A group needs n >= 300 refs for (a) and m >= 30 for (b); else 'not measured' and the group stays off.
// Refs that are not entries of the turn's taxonomy block are excluded from (a)'s denominator and reported on their own line (CL t/2851#9 item 4).
// Usage: tsx citeShortlistGate.mts <debates-dir> [nPov=15] [nSit=12] [era=month|week]
import fs from 'node:fs';
import path from 'node:path';
import { selectCiteShortlist } from '../turnPipeline/citeShortlist.js';
import { getBehaviourFiles } from '../calibrationLogger/behaviourRevisionFiles.js';
import { BEHAVIOUR_REVISION } from '../calibrationLogger/behaviourRevision.generated.js';

const [dir, nPovArg, nSitArg, eraArg] = process.argv.slice(2);
const ERA = eraArg === 'week' ? 'week' : 'month';
const N_POV = Number(nPovArg ?? 15), N_SIT = Number(nSitArg ?? 12);
const files = fs.readdirSync(dir).filter(f => /^debate-[0-9a-f-]{36}\.json$/.test(f));

const TAX_DIR = path.resolve(dir, '../taxonomy/Origin');
const TAX = new Map<string, string>();
for (const f of ['accelerationist.json', 'safetyist.json', 'skeptic.json', 'situations.json']) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(TAX_DIR, f), 'utf8'));
    for (const n of (j.nodes || j.situations || [])) if (n?.id) TAX.set(n.id, (n.label ?? '') + ' ' + (n.description ?? ''));
  } catch (e) { console.error('taxonomy file not read:', f, String(e).slice(0, 80)); }
}
const ENTRY = /^(?:★ | {2})\[((?:acc|saf|skp|cc)-[a-z]+-\d+|sit-[a-z0-9-]+)\]\s*(.*)$/;
function parseCandidates(block: string) {
  const out: { id: string; text: string; situation: boolean }[] = [];
  const seen = new Set<string>();
  const lines = block.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const m = ENTRY.exec(lines[i]);
    if (!m || seen.has(m[1])) continue;
    seen.add(m[1]);
    out.push({ id: m[1], text: TAX.get(m[1]) ?? (m[2] || lines[i + 1] || '').replace(/["—]/g, ' '), situation: m[1].startsWith('sit-') });
  }
  return out;
}
const lastOk = (stages: any[], name: string) => [...stages].reverse().find(s => s.stage === name && s.raw_response && !s.parse_error);
const strip = (t: string) => t.replace(/^\s*```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '');
const isoWeek = (iso: string): string => {
  const d = new Date(iso); if (Number.isNaN(d.getTime())) return 'unknown';
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const day = t.getUTCDay() || 7; t.setUTCDate(t.getUTCDate() + 4 - day);
  const y0 = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  return ERA === 'week' ? `${t.getUTCFullYear()}-W${String(Math.ceil(((t.getTime() - y0.getTime()) / 86400000 + 1) / 7)).padStart(2, '0')}` : iso.slice(0, 7);
};

type G = { turns: number; blockRefs: number; inside: number; nonBlockRefs: number; self: number; selfKept: number; selfNonBlock: number };
const mk = (): G => ({ turns: 0, blockRefs: 0, inside: 0, nonBlockRefs: 0, self: 0, selfKept: 0, selfNonBlock: 0 });
const groups: Record<string, G> = {};
let skipped = 0;
for (const f of files) {
  let d: any; try { d = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch { continue; }
  const era = isoWeek(d.created_at ?? '');
  for (const t of d.transcript || []) {
    if (t.type !== 'statement') continue;
    const e = d.diagnostics?.entries?.[t.id]; const stages = e?.stage_diagnostics; if (!stages) continue;
    const cite = lastOk(stages, 'cite'), plan = lastOk(stages, 'plan'), brief = lastOk(stages, 'brief'), draft = lastOk(stages, 'draft');
    if (!cite || !plan || !brief || !draft || !cite.prompt) { skipped++; continue; }
    let refs: string[] = [], statement = '';
    try { refs = (JSON.parse(strip(cite.raw_response)).taxonomy_refs || []).map((r: any) => r.node_id).filter((x: any) => typeof x === 'string'); } catch { skipped++; continue; }
    try { statement = String(JSON.parse(strip(draft.raw_response)).statement ?? ''); } catch { statement = t.content || ''; }
    if (!refs.length) { skipped++; continue; }
    const p: string = cite.prompt;
    const b0 = p.indexOf('=== TAXONOMY CONTEXT ==='); const b1 = p.indexOf('=== VOCABULARY CONSTRAINTS ===', b0);
    const candidates = parseCandidates(b0 >= 0 ? p.slice(b0, b1 > b0 ? b1 : undefined) : (e.taxonomy_context || ''));
    if (candidates.length < 5) { skipped++; continue; }
    const candIds = new Set(candidates.map(c => c.id));
    const planJson = strip(plan.raw_response), briefJson = strip(brief.raw_response);
    const named = selectCiteShortlist(candidates, statement, planJson, briefJson, 0, 0);
    const keep = selectCiteShortlist(candidates, statement, planJson, briefJson, N_POV, N_SIT);
    const model = d.debate_model || 'unknown';
    for (const key of ['ALL', `${model} | ${era}`]) {
      const g = (groups[key] ??= mk()); g.turns++;
      for (const id of refs) {
        if (!candIds.has(id)) { g.nonBlockRefs++; if (!named.has(id)) g.selfNonBlock++; continue; }
        g.blockRefs++;
        const inside = keep.has(id); if (inside) g.inside++;
        if (!named.has(id)) { g.self++; if (inside) g.selfKept++; }
      }
    }
  }
}
const pct = (a: number, b: number) => (b ? (100 * a / b).toFixed(1) + '%' : '-');
console.log(`behaviour_revision ${BEHAVIOUR_REVISION} (${getBehaviourFiles().length} files); N pov=${N_POV} sit=${N_SIT}; turns skipped=${skipped}`);
console.log("(b') counts self-found refs that are not entries of the block (never inside) in the denominator too; CL's earlier 84.5% was that variant. The gate verdict below uses (b), the block-entry denominator, as CL's t/2851#9 item 4 excludes non-block refs from (a); a ruling is needed on (b).");
console.log('(a) inside the shortlist, of refs that are entries of the block; needs n >= 300 block refs. (b) self-found retention k of m; needs m >= 30. Gate: a >= 95% and b >= 85%.');
console.log(['group', 'turns', 'n block refs', '(a) inside', 'm self-found', 'k kept', '(b) retention', "(b') incl. non-block self-found", 'non-block refs', 'a', 'b', 'verdict'].join('\t'));
for (const [k, g] of Object.entries(groups).sort((x, y) => y[1].blockRefs - x[1].blockRefs)) {
  const aVal = g.blockRefs ? g.inside / g.blockRefs : 0, bVal = g.self ? g.selfKept / g.self : 0;
  const aS = g.blockRefs < 300 ? 'not measured (n<300)' : aVal >= 0.95 ? 'pass' : 'FAIL';
  const bS = g.self < 30 ? 'not measured (m<30)' : bVal >= 0.85 ? 'pass' : 'FAIL';
  console.log([k, g.turns, g.blockRefs, pct(g.inside, g.blockRefs), g.self, g.selfKept, pct(g.selfKept, g.self), pct(g.selfKept, g.self + g.selfNonBlock), g.nonBlockRefs, aS, bS, k === 'ALL' ? '(pooled, not used to enable)' : (aS === 'pass' && bS === 'pass' ? 'GROUP PASSES' : 'stays off')].join('\t'));
}
