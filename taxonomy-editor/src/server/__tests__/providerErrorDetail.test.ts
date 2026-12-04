// @vitest-environment node
//
// t/1107: the provider's error text goes into the 429 log lines, with key material masked and the length bounded.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { providerErrorDetail } from '../ai/providerErrors.js';

const warn = vi.hoisted(() => vi.fn());
vi.mock('../logger.js', async (orig) => {
  const real = await orig<typeof import('../logger.js')>();
  return { ...real, log: { ...real.log, api: { ...real.log.api, warn, debug: vi.fn() } } };
});

describe('providerErrorDetail (t/1107)', () => {
  it('keeps the quota text a 429 needs', () => {
    const msg = 'Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 10, model: gemini-2.5-flash';
    expect(providerErrorDetail(new Error(msg))).toBe(msg);
  });

  it('masks API keys, key= query values and bearer tokens', () => {
    const out = providerErrorDetail(new Error('429 at https://x/v1?key=AIzaSyA1234567890abcdefghijklmnop&alt=json using AIzaSyB1234567890abcdefghijklmnop and Bearer ya29.abcdefgh12345678'));
    expect(out).not.toMatch(/AIzaSy[A-Za-z0-9]/);
    expect(out).not.toContain('ya29.abcdefgh');
    expect(out).toContain('key=***');
    expect(out).toContain('AIza***');
  });

  it('masks sk- keys (OpenAI, Anthropic), api_key/apiKey assignments and Authorization: Basic (Security p/93#270)', () => {
    const cases: Array<[string, string]> = [
      ['401 Incorrect API key provided: sk-proj-FAKE1234567890abcdefABCDEF', 'sk-proj-FAKE'],
      ['invalid x-api-key sk-ant-api03-FAKE1234567890abcdef-ZZ', 'sk-ant-api03-FAKE'],
      ['bad request {"apiKey": "FAKEsecretvalue123"}', 'FAKEsecretvalue123'],
      ['bad request api_key=FAKEsecretvalue456&x=1', 'FAKEsecretvalue456'],
      ['Authorization: Basic ZmFrZXVzZXI6ZmFrZXBhc3M=', 'ZmFrZXVzZXI6ZmFrZXBhc3M'],
      ['header authorization=Bearer FAKEtoken1234567890', 'FAKEtoken1234567890'],
    ];
    for (const [input, secret] of cases) {
      const out = providerErrorDetail(new Error(input));
      expect(out, input).not.toContain(secret);
      expect(out, input).toContain('***');
    }
    // The text around a secret stays, so the quota or reason is still readable.
    expect(providerErrorDetail(new Error('429 Rate limit reached for gpt-x, api_key=FAKEsecretvalue789 retry in 20s'))).toContain('Rate limit reached for gpt-x');
  });

  it('collapses whitespace and cuts to the bound', () => {
    expect(providerErrorDetail('a\n\n  b')).toBe('a b');
    const long = providerErrorDetail('x'.repeat(1000));
    expect(long.length).toBe(803);
    expect(long.endsWith('...')).toBe(true);
    // t/1168: a realistic Gemini grounded-search quota text, quota metric and limit near its end, is kept whole.
    const quota = 'Perform grounded search via Gemini failed: ' + 'You exceeded your current quota, please check your plan and billing details. '.repeat(4)
      + '* Quota exceeded for metric: generativelanguage.googleapis.com/grounded_search_requests_per_day, limit: 500';
    expect(quota.length).toBeGreaterThan(200);
    expect(providerErrorDetail(new Error(quota))).toContain('grounded_search_requests_per_day, limit: 500');
    expect(providerErrorDetail('x'.repeat(500), 10)).toBe('xxxxxxxxxx...');
  });
});

describe('keyRotator 429 line carries the provider detail (t/1107)', () => {
  beforeEach(async () => { warn.mockClear(); (await import('../ai/keyRotator.js')).resetRotator(); });

  it('logs provider_detail, masked, when a free-pool key 429s', async () => {
    process.env.FREE_TIER_GEMINI_KEY = 'AIzaFreeKeyAAAAAAAAAAAAAAAAAAAAAAA,AIzaFreeKeyBBBBBBBBBBBBBBBBBBBBBBB';
    const { callWithKeyRotation } = await import('../ai/keyRotator.js');
    const keys = process.env.FREE_TIER_GEMINI_KEY.split(',');
    let n = 0;
    const out = await callWithKeyRotation('gemini', keys, async () => {
      if (n++ === 0) throw new Error('429 RESOURCE_EXHAUSTED: Quota exceeded for metric generate_content_free_tier_requests per minute per project, key=AIzaFreeKeyAAAAAAAAAAAAAAAAAAAAAAA');
      return 'ok';
    });
    expect(out).toBe('ok');
    const call = warn.mock.calls.find(c => String(c[1]).includes('429 on key'));
    expect(call).toBeTruthy();
    const detail = String((call![0] as { provider_detail: string }).provider_detail);
    expect(detail).toContain('per minute per project');
    expect(detail).not.toContain('AIzaFreeKeyAAAA');
  });
});
