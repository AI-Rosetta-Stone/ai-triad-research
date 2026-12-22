// t/2852 (caching half, TL decision option 3): read the per-call `[usage]` lines the adapter writes to stderr during a CLI debate
// and tabulate how much of each prompt was served from the provider's cache. No model calls, no key.
// Capture the lines with:  npm run debate -- --config <cfg.json> 2> usage.log
// Then:                    npx tsx lib/debate/tools/usageLinesTable.mts usage.log [model]
// A `[usage]` line looks like: [usage] {"ts":...,"backend":"gemini","model":"gemini-3.5-flash-lite","latencyMs":..,"promptTokens":..,"completionTokens":..,"cachedTokens":..}
// Calls of one debate run one at a time, so the order of the lines is the order of the calls; the table gives the call number, not a stage name.
// What it answers (t/2852): are the static blocks (vocabulary, tensions) served from the cache on the 2nd and later calls, and how much of the
// input does the provider bill at the cached rate? Prices are read from ai-models.json so the saving is stated in dollars at the model's own rates.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const [file, modelArg] = process.argv.slice(2);
if (!file) { console.error('usage: tsx usageLinesTable.mts <stderr-log> [model]'); process.exit(2); }
const here = path.dirname(fileURLToPath(import.meta.url));
const PRICES = JSON.parse(fs.readFileSync(path.resolve(here, '../../../ai-models.json'), 'utf8')).pricing as Record<string, { inputPer1M: number; outputPer1M: number; cachedInputPer1M?: number }>;

interface Row { n: number; model: string; prompt: number; completion: number; cached: number }
const rows: Row[] = [];
for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
  const m = /^\[usage\] (\{.*\})/.exec(line.trim()); if (!m) continue;
  try {
    const o = JSON.parse(m[1]);
    if (typeof o.promptTokens !== 'number') continue;
    rows.push({ n: rows.length + 1, model: String(o.modelId ?? o.model ?? 'unknown'), prompt: o.promptTokens, completion: Number(o.completionTokens ?? 0), cached: Number(o.cachedTokens ?? 0) });
  } catch { /* skip a line that is not JSON */ }
}
const pct = (a: number, b: number) => (b ? (100 * a / b).toFixed(1) + '%' : '-');
const models = [...new Set(rows.map(r => r.model))].filter(m => !modelArg || m === modelArg);
if (!rows.length) { console.log('no [usage] lines with token counts found in ' + file); process.exit(0); }
for (const model of models) {
  const R = rows.filter(r => r.model === model);
  const p = PRICES[model];
  console.log(`\n== ${model}: ${R.length} calls`);
  console.log(['call', 'promptTokens', 'cachedTokens', 'cached share', 'completionTokens'].join('\t'));
  for (const r of R) console.log([r.n, r.prompt, r.cached, pct(r.cached, r.prompt), r.completion].join('\t'));
  const tp = R.reduce((a, r) => a + r.prompt, 0), tc = R.reduce((a, r) => a + r.cached, 0);
  const later = R.slice(1), lp = later.reduce((a, r) => a + r.prompt, 0), lc = later.reduce((a, r) => a + r.cached, 0);
  console.log(`total: prompt ${tp}, cached ${tc} (${pct(tc, tp)}); calls 2 and later: prompt ${lp}, cached ${lc} (${pct(lc, lp)}); calls with no cached tokens: ${R.filter(r => r.cached === 0).length} of ${R.length}`);
  if (p) {
    const full = (tp * p.inputPer1M) / 1e6, billed = ((tp - tc) * p.inputPer1M + tc * (p.cachedInputPer1M ?? p.inputPer1M)) / 1e6;
    console.log(`input cost at ai-models.json rates: $${billed.toFixed(4)} billed vs $${full.toFixed(4)} with no caching; saved $${(full - billed).toFixed(4)} (${pct(full - billed, full)})`);
  } else console.log('no price for this model in ai-models.json');
}
console.log('\nLimit: a handful of turns of one debate; hit rates depend on the provider\'s cache lifetime and on how fast calls follow each other.');
