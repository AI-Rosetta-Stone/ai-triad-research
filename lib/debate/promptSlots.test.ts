import { describe, expect, it } from 'vitest';
import { backgroundBlock } from './promptSlots.js';

describe('backgroundBlock (t/2924 item 5)', () => {
  it('is empty for nothing, for a bare URL and for several URLs', () => {
    expect(backgroundBlock(undefined)).toBe('');
    expect(backgroundBlock('')).toBe('');
    expect(backgroundBlock('https://example.org/report')).toBe('');
    expect(backgroundBlock('https://a.org/x http://b.org/y?q=1')).toBe('');
    expect(backgroundBlock('  https://example.org/report  \n')).toBe('');
  });
  it('keeps a background with real words, URL or not, as written', () => {
    const text = 'The report argues that licensing slows research (https://example.org/report).';
    const b = backgroundBlock(text, '\n\n');
    expect(b.startsWith('\n\n=== BACKGROUND CONTEXT ===\n')).toBe(true);
    expect(b.endsWith(text)).toBe(true);
    expect(b).toContain('Use it to inform your analysis');
  });
  it('keeps a short background with one word beside a URL, or one word alone', () => {
    expect(backgroundBlock('see https://example.org/report')).not.toBe('');
    expect(backgroundBlock('test-bg')).not.toBe('');
  });
  it('counts non-Latin words too', () => {
    expect(backgroundBlock('背景 は 次の とおり です')).not.toBe('');
  });
});
