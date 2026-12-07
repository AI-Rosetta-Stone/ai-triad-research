// A mock of the JSON-lines bridge protocol (lib/claims/jsonLinesBridge.ts) for the PowerShell tests: one reply per line, always echoing the id.
// Behaviour by env MOCK_MODE: echo (default) | reverse (replies a batch in reverse order) | die_once (exits on the first request, when MOCK_MARKER is absent) |
// die_always | unknown_id (replies with an id nobody asked for) | slow (never answers). MOCK_MARKER is a file path used to remember the first death.
import fs from 'node:fs';
import readline from 'node:readline';
const mode = process.env.MOCK_MODE ?? 'echo';
const marker = process.env.MOCK_MARKER;
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
const batch = [];
process.stderr.write('mock bridge started\n');
rl.on('line', (line) => {
  if (!line.trim()) return;
  if (mode === 'die_always') process.exit(3);
  if (mode === 'die_once' && marker) { let first = false; try { fs.writeFileSync(marker, 'x', { flag: 'wx' }); first = true; } catch { /* already died once */ } if (first) process.exit(3); }
  if (mode === 'noise') console.log('[onnxEmbedding] Using dml EP (stdout noise)');
  if (mode === 'slow') return;
  const req = JSON.parse(line);
  if (process.env.MOCK_REQLOG) fs.appendFileSync(process.env.MOCK_REQLOG, line + String.fromCharCode(10));
  const fault = process.env.MOCK_FAULT ?? '';
  if (fault === 'error') { console.log(JSON.stringify({ id: req.id, error: { code: 'bad_request', message: 'mock refusal' } })); return; }
  if (mode === 'heavy') {
    // heavy stderr per request and a ~200 KB reply per request: 40 requests written in one go would fill every pipe on both sides (t/1412 pilot hang).
    process.stderr.write('x'.repeat(100000) + String.fromCharCode(10));
    // a SYNCHRONOUS write, like a Windows pipe in node: it blocks while the pipe is full, so the child stops reading stdin too
    // (a loop: a partial write is continued, and EAGAIN on a non-blocking POSIX pipe waits a moment and retries)
    const out = Buffer.from(JSON.stringify({ id: req.id, echo: req.text, pad: 'y'.repeat(200000) }) + String.fromCharCode(10));
    for (let off = 0; off < out.length;) {
      try { off += fs.writeSync(1, out, off, out.length - off); }
      catch (e) { if (e.code !== 'EAGAIN') throw e; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5); }
    }
    return;
  }
  if (mode === 'unknown_id') { console.log(JSON.stringify({ id: 'nobody' })); return; }
  if (mode === 'entity') {
    // mimics lib/entities/cli.ts: one reply per document with every occurrence of the surfaces below, UTF-16 offsets
    const surfaces = [['Alpha Corp', 'ent-1', 'organization'], ['Beta', 'ent-2', 'model']];
    const hits = [];
    for (const [surface, ent, type] of surfaces) { let i = req.text.indexOf(surface); while (i >= 0) { hits.push({ start: i, end: i + surface.length, quote: surface, surface, entity_id: ent, entity_type: type, match_mode: 'insensitive' }); i = req.text.indexOf(surface, i + 1); } }
    hits.sort((a, b) => a.start - b.start);
    if (fault === 'badoffset') for (const h of hits) { h.start += 1; h.end += 1; }
    if (fault === 'nofields') { console.log(JSON.stringify({ id: req.id, hits })); return; }
    console.log(JSON.stringify({ id: req.id, resolver_version: 'alias:test1', config_hash: 'cfg123', nfc_changed: process.env.MOCK_NFC === '1', hits }));
    return;
  }
  if (mode === 'translation') {
    // mimics lib/translation/cli.ts (E5): locate / resolve / prompt / info. Terms: alignment (phrase stage), bias (leftover), reward (ensemble).
    const common = { id: req.id, resolver_version: 'tr:test1+onnx:abc', config_hash: 'dict123' };
    if (req.op === 'info' && fault === 'noinfo') { console.log(JSON.stringify({ id: req.id, prompt_path: 'x' })); return; }
    if (req.op === 'info') { console.log(JSON.stringify({ ...common, prompt_path: 'lib/translation/fallbackPrompt.md', prompt_sha256: 'p'.repeat(64) })); return; }
    if (req.op === 'locate') {
      const occ = []; const re = /\b(alignment|bias|reward)\b/gi; let m;
      while ((m = re.exec(req.text)) !== null) occ.push({ term: m[1].toLowerCase(), start: m.index, end: m.index + m[0].length, quote: m[0], context_before: req.text.slice(Math.max(0, m.index - 30), m.index), context_after: req.text.slice(m.index + m[0].length, m.index + m[0].length + 30) });
      if (process.env.MOCK_FORCE_OCC === '1' && occ.length === 0) occ.push({ term: 'alignment', start: 0, end: 5, quote: req.text.slice(0, 5), context_before: '', context_after: req.text.slice(5, 35) });
      if (fault === 'badoffset') for (const o of occ) { o.start += 1; o.end += 1; }
      if (fault === 'noocc') { console.log(JSON.stringify({ ...common })); return; }
      console.log(JSON.stringify({ ...common, occurrences: occ, ...(process.env.MOCK_LOWER === '1' ? { lowercase_length_changed: true } : {}) })); return;
    }
    if (req.op === 'prompt') { console.log(JSON.stringify({ ...common, prompt: `Which sense of "${req.term}"? ${req.context_before} [${req.term}] ${req.context_after}`, prompt_sha256: 'p'.repeat(64), prompt_path: 'lib/translation/fallbackPrompt.md', senses: [req.term + '-a', req.term + '-b'] })); return; }
    const stages = { alignment: ['phrase', 'alignment-a', 0.99], reward: ['ensemble', 'reward-a', 0.7], bias: ['leftover', null, 0.2] };
    const [stage, sense, score] = stages[req.term] ?? ['leftover', null, 0];
    console.log(JSON.stringify({ ...common, stage, sense_id: sense, top_sense: sense, score, margin: 0.1, camp_default_sense: process.env.MOCK_NO_DEFAULT === '1' ? null : req.term + '-default' }));
    return;
  }
  const reply = { id: req.id, text_length: typeof req.text === 'string' ? req.text.length : null, echo: req.text ?? null, pid: process.pid };
  if (mode === 'reverse') { batch.unshift(reply); if (batch.length === Number(process.env.MOCK_BATCH ?? 2)) { for (const r of batch.splice(0)) console.log(JSON.stringify(r)); } return; }
  console.log(JSON.stringify(reply));
});
