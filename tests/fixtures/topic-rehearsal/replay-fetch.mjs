// t/3184: preloaded (NODE_OPTIONS --import) into the new-topic step programs by tests/rehearsal/TopicRehearsal.Nightly.ps1. It answers their
// model requests from answers.json, so the real programs, prompts and checks run with no key and no network. Anything it has no
// answer for is refused and written to the log, which the test requires to stay empty.
import { appendFileSync, readFileSync } from 'node:fs';

const answers = process.env.TOPIC_REHEARSAL_ANSWERS;
const log = process.env.TOPIC_REHEARSAL_LOG;

const flag = name => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : undefined; };
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

if (answers && log) {
  globalThis.fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input.url ?? String(input));
    // The local embedding model's download: not a model call, and the debate works without it.
    if (url.hostname.endsWith('huggingface.co')) return json({}, 404);
    if (url.pathname.endsWith(':batchEmbedContents')) {
      const { requests } = JSON.parse(init.body);
      return json({ embeddings: requests.map((_, n) => ({ values: Array.from({ length: 384 }, (_v, i) => ((i + n) % 7) / 7) })) });
    }
    const step = flag('--step') ?? (flag('--config') ? 'debate' : undefined);
    const part = flag('--part');
    const key = part && part !== step && step !== 'camps' ? `${step}:${part}` : part ?? step;
    const answer = JSON.parse(readFileSync(answers, 'utf-8'))[key];
    if (url.pathname.endsWith(':countTokens')) return json({ totalTokens: 1000 });
    if (!url.pathname.endsWith(':generateContent') || answer === undefined) {
      appendFileSync(log, `refused ${key} ${url.hostname}${url.pathname}\n`);
      return json({ error: { code: 400, message: `no recorded answer for ${key}` } }, 400);
    }
    appendFileSync(`${log}.used`, `${key}\n`);
    return json({
      candidates: [{ content: { parts: [{ text: JSON.stringify(answer) }], role: 'model' }, finishReason: 'STOP' }],
      usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 500, totalTokenCount: 1500 },
    });
  };
}
