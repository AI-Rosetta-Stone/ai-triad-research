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
  if (mode === 'die_once' && marker && !fs.existsSync(marker)) { fs.writeFileSync(marker, 'x'); process.exit(3); }
  if (mode === 'slow') return;
  const req = JSON.parse(line);
  if (mode === 'unknown_id') { console.log(JSON.stringify({ id: 'nobody' })); return; }
  if (mode === 'entity') {
    // mimics lib/entities/cli.ts: one reply per document with every occurrence of the surfaces below, UTF-16 offsets
    const surfaces = [['Alpha Corp', 'ent-1', 'organization'], ['Beta', 'ent-2', 'model']];
    const hits = [];
    for (const [surface, ent, type] of surfaces) { let i = req.text.indexOf(surface); while (i >= 0) { hits.push({ start: i, end: i + surface.length, quote: surface, surface, entity_id: ent, entity_type: type, match_mode: 'insensitive' }); i = req.text.indexOf(surface, i + 1); } }
    hits.sort((a, b) => a.start - b.start);
    console.log(JSON.stringify({ id: req.id, resolver_version: 'alias:test1', config_hash: 'cfg123', nfc_changed: process.env.MOCK_NFC === '1', hits }));
    return;
  }
  const reply = { id: req.id, text_length: typeof req.text === 'string' ? req.text.length : null, echo: req.text ?? null, pid: process.pid };
  if (mode === 'reverse') { batch.unshift(reply); if (batch.length === Number(process.env.MOCK_BATCH ?? 2)) { for (const r of batch.splice(0)) console.log(JSON.stringify(r)); } return; }
  console.log(JSON.stringify(reply));
});
