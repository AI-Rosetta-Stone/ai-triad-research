// t/2901: paired replay of the debate-turn CITE stage, shortlist (N) vs full block (A), noise floor B = A again.
// Rule: t/2901#5 as amended in #6 and #8 (Main CL). gemini-3.5-flash-lite only; months replay in the order 2026-10, 2026-12, 2026-07, 2026-09.
// Run by Comp-Linguist 2 (TL ruling, t/2901): this file is the harness, it makes model calls only in the gen and judge phases.
//
// What it does, per stored debate turn (statement turn with ok brief, plan, draft and cite stages):
//   1. parse the turn's taxonomy block out of the stored cite prompt (entries, in order) and rebuild it with formatTaxonomyContext
//      from the code under test: A and B = every parsed entry, N = only the ids selectCiteShortlist keeps (N pov / N situation nodes).
//      Entry order and primary entries are kept by scoring nodes by their position in the stored block. The rest of the stored prompt
//      (draft, vocabulary, commitments, planned moves) is unchanged, so A, B and N differ only in the taxonomy block.
//   2. call the model once per arm (A, B, N) at the stored cite temperature; one retry on invalid JSON, the same for every arm.
// Outcomes (report phase), per month and per model: Jaccard of the cited ids with A's; self-found retention as k of m (ids cited in A that
// the plan and brief did not name; m < 30: not measured); claim-substance share (judge, arm-blind); refs per call; first-attempt parse
// failures; N's outside-shortlist count. The harm lines of t/2901#5/#6/#8 are applied on the point estimate.
//
// Safety: reads GEMINI_API_KEY from the environment and never prints it. Spend is counted from the provider's own token counts (the
// adapter's [usage] line: promptTokens, completionTokens, cachedTokens at the cached rate), priced from ai-models.json; chars/4 (output
// counted double) only for a call with no usage. The run stops itself at MAX_USD, checked before every call (default 3.5, hard stop 4).
// Model output is kept as per-call metrics; the `relevance` text needed by the substance judge sits in <work>.refs.jsonl only until judged,
// and the judge phase deletes that file when every call is judged.
//
// Phases (resumable, append-only): gen, judge, report.
// Usage: tsx citeShortlistReplay.mts <gen|judge|report> <debates-dir> <work-prefix> [maxUsd=3.5]
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createCLIAdapter } from '../aiAdapter.js';
import { selectCiteShortlist } from '../turnPipeline/citeShortlist.js';
import { formatTaxonomyContext } from '../taxonomyContext.js';
import { BEHAVIOUR_REVISION } from '../calibrationLogger/behaviourRevision.generated.js';

const [phase, dir, work, usdArg] = process.argv.slice(2);
if (!['dry', 'gen', 'judge', 'report'].includes(phase ?? '') || !dir || !work) {
  console.error('usage: tsx citeShortlistReplay.mts <dry|gen|judge|report> <debates-dir> <work-prefix> [maxUsd=3.5]');
  process.exit(2);
}
const MAX_USD = Number(usdArg || 3.5);
const MODEL = 'gemini-3.5-flash-lite', JUDGE = 'gemini-3.8-flash';
const MONTHS = ['2026-10', '2026-12', '2026-07', '2026-09']; // thin months last (CL t/2901#8 item 3)
const PER_MONTH = 25, PER_DEBATE = 2, N_POV = 15, N_SIT = 12;
if (!process.env.GEMINI_API_KEY && (phase === 'gen' || phase === 'judge')) { console.error('GEMINI_API_KEY is not set in this process; stopping.'); process.exit(2); }

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../../..');
const h = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const jl = (p: string) => (fs.existsSync(p) ? fs.readFileSync(p, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : []);
const F = { metrics: work + '.metrics.jsonl', refs: work + '.refs.jsonl', judged: work + '.judged.jsonl', spend: work + '.spend.jsonl' };
const spent = () => jl(F.spend).reduce((a, r) => a + r.usd, 0);

// ── prices from ai-models.json (never hard-coded) ──
const PRICES = JSON.parse(fs.readFileSync(path.join(repoRoot, 'ai-models.json'), 'utf8')).pricing as Record<string, { inputPer1M: number; outputPer1M: number; cachedInputPer1M?: number }>;
const price = (model: string) => { const p = PRICES[model]; if (!p) throw new Error(`no price for ${model} in ai-models.json`); return p; };
function costOf(model: string, u: { promptTokens?: number; completionTokens?: number; cachedTokens?: number } | null, promptChars: number, outChars: number): number {
  const p = price(model);
  if (u && typeof u.promptTokens === 'number' && typeof u.completionTokens === 'number') {
    const cached = u.cachedTokens ?? 0;
    return ((u.promptTokens - cached) * p.inputPer1M + cached * (p.cachedInputPer1M ?? p.inputPer1M) + u.completionTokens * p.outputPer1M) / 1e6;
  }
  return ((promptChars / 4) * p.inputPer1M + (outChars / 4) * 2 * p.outputPer1M) / 1e6; // fallback estimator, a call with no usage
}

// ── usage capture: the adapter writes one `[usage] {json}` line to stderr per call; calls run one at a time ──
let lastUsage: { promptTokens?: number; completionTokens?: number; cachedTokens?: number } | null = null;
const realWrite = process.stderr.write.bind(process.stderr);
(process.stderr as any).write = (chunk: any, ...rest: any[]) => {
  const s = typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
  const m = /^\[usage\] (\{.*\})/.exec(s);
  if (m) { try { lastUsage = JSON.parse(m[1]); } catch { /* ignore */ } return true; }
  return realWrite(chunk, ...rest);
};

// ── taxonomy data ──
const TAX_DIR = path.resolve(dir, '../taxonomy/Origin');
const loadNodes = (f: string, key: string) => { try { return (JSON.parse(fs.readFileSync(path.join(TAX_DIR, f), 'utf8')) as any)[key] ?? []; } catch { return []; } };
const POV_NODE = new Map<string, any>(), SIT_NODE = new Map<string, any>();
for (const f of ['accelerationist.json', 'safetyist.json', 'skeptic.json']) for (const n of loadNodes(f, 'nodes')) if (n?.id) POV_NODE.set(n.id, n);
for (const n of [...loadNodes('situations.json', 'nodes'), ...loadNodes('situations.json', 'situations')]) if (n?.id) SIT_NODE.set(n.id, n);
let POLICY: { id: string; action: string; source_povs?: string[] }[] = [];
try { const pa = JSON.parse(fs.readFileSync(path.join(TAX_DIR, 'policy_actions.json'), 'utf8')); POLICY = (Array.isArray(pa) ? pa : pa.policies ?? []).map((p: any) => ({ id: p.id, action: p.action, source_povs: p.source_povs })); } catch { /* policy section then renders from the ids that are found */ }

const ENTRY = /^(?:★ | {2})\[((?:acc|saf|skp|cc)-[a-z]+-\d+|sit-[a-z0-9-]+)\]\s*(.*)$/;
const HEAD = '=== TAXONOMY CONTEXT ===\n', TAIL = '=== VOCABULARY CONSTRAINTS ===';
const strip = (t: string) => t.replace(/^\s*```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '');
const lastOk = (stages: any[], name: string) => [...stages].reverse().find(s => s.stage === name && s.raw_response && !s.parse_error);

interface Item { key: string; month: string; prompts: Record<'A' | 'B' | 'N', string>; temperature: number; statement: string; named: string[]; keep: string[]; candidates: number; chars: { A: number; N: number } }

function buildPrompts(stored: string, pov: string, statement: string, planJson: string, briefJson: string) {
  const b0 = stored.indexOf(HEAD), b1 = stored.indexOf(TAIL, b0);
  if (b0 < 0 || b1 < 0) return null;
  const region = stored.slice(b0 + HEAD.length, b1);
  const lines = region.split('\n');
  const candidates: { id: string; text: string; situation: boolean }[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < lines.length; i++) {
    const m = ENTRY.exec(lines[i]); if (!m || seen.has(m[1])) continue;
    seen.add(m[1]);
    const n = POV_NODE.get(m[1]) ?? SIT_NODE.get(m[1]);
    if (!n) return null; // an entry we cannot rebuild from today's taxonomy: the call is excluded, counted by the caller
    candidates.push({ id: m[1], text: `${n.label ?? ''} ${n.description ?? ''}`, situation: SIT_NODE.has(m[1]) });
  }
  if (candidates.length < 5) return null;
  const keep = selectCiteShortlist(candidates, statement, planJson, briefJson, N_POV, N_SIT);
  const named = selectCiteShortlist(candidates, statement, planJson, briefJson, 0, 0);
  const policyIds = [...region.matchAll(/\[(pol-\d+)\]/g)].map(m => m[1]);
  const registry = policyIds.map(id => POLICY.find(p => p.id === id)).filter((p): p is NonNullable<typeof p> => !!p);
  // Position in the stored block becomes the score, so the renderer keeps the stored order and the same primary entries.
  const nodeScores = new Map(candidates.map((c, i) => [c.id, (candidates.length - i) / candidates.length]));
  const render = (ids: ReadonlySet<string>) => formatTaxonomyContext({
    povNodes: candidates.filter(c => !c.situation && ids.has(c.id)).map(c => POV_NODE.get(c.id)),
    situationNodes: candidates.filter(c => c.situation && ids.has(c.id)).map(c => SIT_NODE.get(c.id)),
    policyRegistry: registry, nodeScores,
  } as any, pov, undefined, { policyMax: registry.length || undefined } as any);
  const swap = (rendered: string) => stored.slice(0, b0 + HEAD.length) + rendered + '\n' + stored.slice(b1);
  const all = new Set(candidates.map(c => c.id));
  const A = swap(render(all)), N = swap(render(keep));
  return { A, N, named: [...named], keep: [...keep], candidates: candidates.length };
}

function buildSample(): { sample: Item[]; excluded: number; considered: number } {
  const perMonth = new Map<string, Item[]>(); let excluded = 0, considered = 0;
  for (const f of fs.readdirSync(dir).filter(f => /^debate-[0-9a-f-]{36}\.json$/.test(f))) {
    let d: any; try { d = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch { continue; }
    const month = String(d.created_at ?? '').slice(0, 7);
    if (d.debate_model !== MODEL || !MONTHS.includes(month)) continue;
    for (const t of d.transcript || []) {
      if (t.type !== 'statement') continue;
      const stages = d.diagnostics?.entries?.[t.id]?.stage_diagnostics; if (!stages) continue;
      const cite = lastOk(stages, 'cite'), plan = lastOk(stages, 'plan'), brief = lastOk(stages, 'brief'), draft = lastOk(stages, 'draft');
      if (!cite?.prompt || !plan || !brief || !draft) continue;
      considered++;
      let statement = ''; try { statement = String(JSON.parse(strip(draft.raw_response)).statement ?? ''); } catch { statement = t.content || ''; }
      const built = buildPrompts(cite.prompt, String(t.speaker), statement, strip(plan.raw_response), strip(brief.raw_response));
      if (!built) { excluded++; continue; }
      const it: Item = { key: d.id.slice(0, 8) + ':' + String(t.id).slice(0, 8), month, prompts: { A: built.A, B: built.A, N: built.N }, temperature: typeof cite.temperature === 'number' ? cite.temperature : 0.3, statement, named: built.named, keep: built.keep, candidates: built.candidates, chars: { A: built.A.length, N: built.N.length } };
      (perMonth.get(month) ?? perMonth.set(month, []).get(month)!).push(it);
      (it as any)._debate = d.id;
    }
  }
  const perDebate = new Map<string, number>(); const sample: Item[] = [];
  for (const month of MONTHS) {
    const items = (perMonth.get(month) ?? []).sort((x, y) => h('c' + x.key).localeCompare(h('c' + y.key)));
    let taken = 0;
    for (const it of items) {
      const deb = (it as any)._debate as string; const k = perDebate.get(deb) ?? 0;
      if (k >= PER_DEBATE || taken >= PER_MONTH) continue;
      perDebate.set(deb, k + 1); taken++; sample.push(it);
    }
  }
  return { sample, excluded, considered };
}

function parseRefs(text: string): { ids: string[]; refs: { id: string; relevance: string }[] } | null {
  try {
    const t = strip(text); const o = JSON.parse(t.slice(t.indexOf('{'), t.lastIndexOf('}') + 1));
    const refs = (o.taxonomy_refs || []).filter((r: any) => typeof r?.node_id === 'string').map((r: any) => ({ id: r.node_id as string, relevance: String(r.relevance ?? '') }));
    return { ids: refs.map((r: any) => r.id), refs };
  } catch { return null; }
}

// ── judge rubric: fixed here and posted on the ticket before any run (CL t/2901#6 item 4) ──
export const RUBRIC = [
  'You rate citations. Each citation links a taxonomy node to a debate statement, with a short relevance text written by the debater.',
  'Rate each relevance text against the DRAFT STATEMENT only:',
  '- "specific": the text names a particular claim, move or mechanism that appears in the draft statement and says how the cited node bears on it.',
  '- "generic": the text could be attached to many statements: it restates the node, or says the node "supports", "is relevant to" or "informs" the argument without naming what in the draft it bears on.',
  'Return JSON only: {"ratings":[{"i":<number>,"rating":"specific"|"generic"}]}, one entry per citation, in the order given.',
].join('\n');

async function main() {
  if (phase === 'report') return report();
  const { sample, excluded, considered } = buildSample();
  console.log(`behaviour_revision ${BEHAVIOUR_REVISION}; model ${MODEL}; N ${N_POV} pov / ${N_SIT} sit; months ${MONTHS.join(', ')}`);
  console.log(`turns considered ${considered}, excluded (an entry not rebuildable from today's taxonomy) ${excluded}, sampled ${sample.length} (${MONTHS.map(m => m + ':' + sample.filter(s => s.month === m).length).join(' ')})`);
  console.log(`spent so far $${spent().toFixed(3)}; internal stop $${MAX_USD} (hard stop $4)`);

  if (phase === 'dry') {
    const avg = (xs: number[]) => (xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : 0);
    console.log(`prompt chars, mean: A/B ${avg(sample.map(s => s.chars.A))}, N ${avg(sample.map(s => s.chars.N))}; candidates per turn ${avg(sample.map(s => s.candidates))}, kept ${avg(sample.map(s => s.keep.length))}`);
    const est = sample.reduce((a, s) => a + costOf(MODEL, null, s.chars.A, 5600) * 2 + costOf(MODEL, null, s.chars.N, 5600), 0);
    console.log(`estimated cite calls ${sample.length * 3}; cost by the chars/4 estimator (output counted double, 1.4k tokens per call) $${est.toFixed(2)}; the judge adds about 10 to 15 percent`);
    return;
  }
  const adapter = createCLIAdapter(repoRoot);

  if (phase === 'gen') {
    const done = new Set(jl(F.metrics).map(r => r.key + '|' + r.arm));
    for (const it of sample) for (const arm of ['A', 'B', 'N'] as const) {
      if (done.has(it.key + '|' + arm)) continue;
      const prompt = it.prompts[arm];
      if (spent() + costOf(MODEL, null, prompt.length, 4000) > MAX_USD) { console.log(`STOP: the next call would pass $${MAX_USD}; spent $${spent().toFixed(3)}`); return; }
      let parsed: ReturnType<typeof parseRefs> = null, okFirst = false, usd = 0, usage: typeof lastUsage = null;
      for (let attempt = 0; attempt < 2 && !parsed; attempt++) {
        lastUsage = null; let text = '';
        try { text = await adapter.generateText(prompt, MODEL, { temperature: it.temperature, timeoutMs: 180_000 } as any); } catch { text = ''; }
        usage = lastUsage; const c = costOf(MODEL, usage, prompt.length, text.length); usd += c;
        fs.appendFileSync(F.spend, JSON.stringify({ kind: 'cite', key: it.key, arm, usd: c, tokens: usage }) + '\n');
        parsed = text ? parseRefs(text) : null; if (attempt === 0) okFirst = !!parsed;
      }
      fs.appendFileSync(F.metrics, JSON.stringify({ key: it.key, month: it.month, arm, okFirst, ok: !!parsed, ids: parsed?.ids ?? [], promptChars: prompt.length, usd, cached: usage?.cachedTokens ?? null, prompt_tokens: usage?.promptTokens ?? null }) + '\n');
      if (parsed) fs.appendFileSync(F.refs, JSON.stringify({ key: it.key, arm, refs: parsed.refs }) + '\n');
    }
    console.log(`GEN done: ${jl(F.metrics).length} results; spent $${spent().toFixed(3)}`);
    return;
  }

  // judge: one call per (turn, arm), the judge sees only the draft statement and that arm's relevance texts
  const refsRows = jl(F.refs); const judged = new Set(jl(F.judged).map(r => r.key + '|' + r.arm));
  const byKey = new Map(sample.map(s => [s.key, s]));
  for (const row of refsRows) {
    if (judged.has(row.key + '|' + row.arm) || !byKey.has(row.key) || !row.refs.length) continue;
    // Main CL t/2901#19 amendment 1: the relevance texts are shuffled within the call (deterministic order from a hash of turn and arm),
    // each keeps its original index, so the judge's reading order does not follow the arm's own order.
    const order = row.refs.map((_: unknown, i: number) => i).sort((x: number, y: number) => h(`${row.key}|${row.arm}|${x}`).localeCompare(h(`${row.key}|${row.arm}|${y}`)));
    const prompt = `${RUBRIC}\n\n=== DRAFT STATEMENT ===\n${byKey.get(row.key)!.statement}\n\n=== CITATIONS ===\n${order.map((i: number) => `${i}. node ${row.refs[i].id}: ${row.refs[i].relevance}`).join('\n')}\n`;
    if (spent() + costOf(JUDGE, null, prompt.length, 600) > MAX_USD) { console.log(`STOP (judge): spent $${spent().toFixed(3)}`); return; }
    lastUsage = null; let text = '';
    try { text = await adapter.generateText(prompt, JUDGE, { temperature: 0, timeoutMs: 120_000 } as any); } catch { text = ''; }
    const c = costOf(JUDGE, lastUsage, prompt.length, text.length);
    fs.appendFileSync(F.spend, JSON.stringify({ kind: 'judge', key: row.key, arm: row.arm, usd: c, tokens: lastUsage }) + '\n');
    // Amendment 2: a citation counts as rated only when the judge returns a valid rating for its index; the rest are unrated (n_unrated).
    let specific = 0, total = 0; const rated = new Set<number>();
    try {
      const o = JSON.parse(strip(text).slice(strip(text).indexOf('{'), strip(text).lastIndexOf('}') + 1));
      for (const r of o.ratings ?? []) {
        if (typeof r?.i !== 'number' || r.i < 0 || r.i >= row.refs.length || rated.has(r.i) || (r.rating !== 'specific' && r.rating !== 'generic')) continue;
        rated.add(r.i); total++; if (r.rating === 'specific') specific++;
      }
    } catch { /* unparseable answer: every citation of this call is unrated */ }
    fs.appendFileSync(F.judged, JSON.stringify({ key: row.key, arm: row.arm, specific, total, n_refs: row.refs.length, n_unrated: row.refs.length - total }) + '\n');
  }
  const stillOpen = refsRows.filter(r => r.refs.length && byKey.has(r.key) && !new Set(jl(F.judged).map(x => x.key + '|' + x.arm)).has(r.key + '|' + r.arm));
  if (stillOpen.length === 0 && fs.existsSync(F.refs)) { fs.unlinkSync(F.refs); console.log('every call judged; the relevance-text file is deleted'); }
  console.log(`JUDGE done: ${jl(F.judged).length} rated; spent $${spent().toFixed(3)}`);
}

// ── report ──
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
const jaccard = (a: string[], b: string[]) => { const A = new Set(a), B = new Set(b); const u = new Set([...A, ...B]).size; return u ? [...A].filter(x => B.has(x)).length / u : 1; };
function signP(lowerOnly: number, higherOnly: number): number { // one-sided: probability of at least `lowerOnly` lower pairs out of n discordant, p = 0.5
  const n = lowerOnly + higherOnly; let p = 0; let c = 1;
  for (let k = 0; k <= n; k++) { if (k > 0) c = c * (n - k + 1) / k; if (k >= lowerOnly) p += c / 2 ** n; }
  return n ? p : 1;
}
async function report() {
  const { sample } = buildSample(); const byKey = new Map(sample.map(s => [s.key, s]));
  const M = jl(F.metrics); const J = jl(F.judged);
  const get = (key: string, arm: string) => M.find(r => r.key === key && r.arm === arm);
  const rows = (months: string[]) => sample.filter(s => months.includes(s.month)).map(s => ({ s, a: get(s.key, 'A'), b: get(s.key, 'B'), n: get(s.key, 'N') })).filter(r => r.a?.ok && r.b?.ok && r.n?.ok);
  console.log(`behaviour_revision ${BEHAVIOUR_REVISION}; ${M.length} call results; spent $${spent().toFixed(3)}; not pooled with any other revision`);
  const groups: [string, string[]][] = [['ALL four months (model level)', MONTHS], ...MONTHS.map(m => [m, [m]] as [string, string[]])];
  for (const [label, months] of groups) {
    const R = rows(months);
    const jB = R.map(r => jaccard(r.b.ids, r.a.ids)), jN = R.map(r => jaccard(r.n.ids, r.a.ids));
    const lower = R.filter((_, i) => jN[i] < jB[i] - 1e-9).length, higher = R.filter((_, i) => jN[i] > jB[i] + 1e-9).length;
    let m = 0, kKept = 0; const selfOf = (r: typeof R[number]) => r.a.ids.filter((id: string) => !r.s.named.includes(id));
    for (const r of R) for (const id of selfOf(r)) { m++; if (r.n.ids.includes(id)) kKept++; }
    const sub = (arm: string) => {
      const js = J.filter(x => x.arm === arm && R.some(r => r.s.key === x.key)); const t = js.reduce((a, x) => a + x.total, 0);
      const refs = js.reduce((a, x) => a + (x.n_refs ?? x.total), 0), unrated = js.reduce((a, x) => a + (x.n_unrated ?? 0), 0);
      return { share: t ? js.reduce((a, x) => a + x.specific, 0) / t : NaN, total: t, unrated, refs, unratedShare: refs ? unrated / refs : 0 };
    };
    const sA = sub('A'), sB = sub('B'), sN = sub('N');
    const refsPer = (arm: 'a' | 'b' | 'n') => mean(R.map(r => r[arm].ids.length));
    const fails = (arm: string) => sample.filter(s => months.includes(s.month)).filter(s => get(s.key, arm) && !get(s.key, arm).okFirst).length;
    const outside = R.reduce((a, r) => a + r.n.ids.filter((id: string) => !r.s.keep.includes(id)).length, 0);
    const pct = (x: number) => (Number.isNaN(x) ? 'n/a' : (100 * x).toFixed(1) + '%');
    console.log(`\n== ${label}: n=${R.length} usable triples`);
    console.log(`  Jaccard with A: B ${pct(mean(jB))} (floor), N ${pct(mean(jN))}; N lower in ${lower} pairs, higher in ${higher}; discordant ${lower + higher}; one-sided p(N lower) ${signP(lower, higher).toFixed(3)}`);
    console.log(`  self-found retention (N keeps what A cited that plan/brief did not name): k=${kKept} of m=${m} = ${m < 30 ? 'not measured (m<30)' : pct(kKept / m)}`);
    console.log(`  substance (judged specific share): A ${pct(sA.share)} (${sA.total} refs), B ${pct(sB.share)}, N ${pct(sN.share)}; n_unrated A ${sA.unrated}/${sA.refs}, B ${sB.unrated}/${sB.refs}, N ${sN.unrated}/${sN.refs}; judge guard ${[sA, sB, sN].some(x => x.share > 0.95 || x.share < 0.05) ? 'TRIGGERED (over 95% or under 5% specific): substance uninterpretable' : [sA, sB, sN].some(x => x.unratedShare > 0.05) ? 'TRIGGERED (over 5% unrated in an arm): substance uninterpretable' : 'ok'}`);
    console.log(`  refs per call: A ${refsPer('a').toFixed(2)}, B ${refsPer('b').toFixed(2)}, N ${refsPer('n').toFixed(2)}; first-attempt parse failures: A ${fails('A')}, B ${fails('B')}, N ${fails('N')}; N cites outside the shortlist: ${outside}`);
    const harm: string[] = [];
    if (mean(jB) < 0.6) harm.push('degenerate: Jaccard(B,A) < 0.6, result uninterpretable');
    if (mean(jB) - mean(jN) > 0.10) harm.push(`Jaccard(N,A) ${(100 * (mean(jB) - mean(jN))).toFixed(1)} points below the floor (> 10)`);
    if (m >= 30 && kKept / m < 0.85) harm.push(`retention ${pct(kKept / m)} < 85%`);
    if (!Number.isNaN(sA.share) && (sB.share - sN.share) > 0 && (sA.share - sN.share) - (sA.share - sB.share) > 0.05) harm.push('substance down more than 5 points beyond the floor');
    if (refsPer('b') - refsPer('n') > 0.5 + Math.abs(refsPer('a') - refsPer('b'))) harm.push('refs per call down more than 0.5 beyond the floor');
    console.log(`  harm lines (blocking on the point estimate): ${harm.length ? harm.join('; ') : 'none breached'}; ${lower + higher >= 10 ? 'at least 10 discordant pairs' : 'under 10 discordant pairs: no detectable harm, low power; flag stays off'}`);
  }
  console.log('\nThe result covers this model on the stored debates\' topics; it does not measure the effect on a whole debate. Not a pass unless every measured month clears (CL t/2901#8 item 5).');
}
main().catch(e => { console.error(String(e instanceof Error ? e.message : e).slice(0, 300)); process.exit(1); });
