// @vitest-environment node
// t/1198, t/1190 (PI F2 d3): the product name in the two server-rendered page titles is the one constant (D-232, t/2761): "Rosetta Stone".
import { describe, it, expect } from 'vitest';
import { buildLoginPage, FORBIDDEN_PAGE } from '../loginPage.js';

describe('server-rendered page titles use the product name (t/1198, t/1190)', () => {
  it('the sign-in page title is exactly "Sign In — Rosetta Stone", with or without the anonymous option', () => {
    for (const anon of [true, false]) expect(buildLoginPage(anon)).toContain('<title>Sign In — Rosetta Stone</title>');
  });
  it('the access-denied page title is exactly "Access Denied — Rosetta Stone"', () => {
    expect(FORBIDDEN_PAGE('someone')).toContain('<title>Access Denied — Rosetta Stone</title>');
  });
  it('neither page still carries the old product names in its title', () => {
    for (const html of [buildLoginPage(true), FORBIDDEN_PAGE('x')]) {
      const title = /<title>([^<]*)<\/title>/.exec(html)![1];
      expect(title).not.toMatch(/AITriad|Taxonomy Editor/);
    }
  });
});
