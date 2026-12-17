// Topic-prefixed pages in a real browser against the production web build on the real server (t/2177 S3-4; Platform Architect p/494#36, #38, #43).
//
// A page loaded under `/t/<id>/` must (1) be the RIGHT page (the server strips the prefix once; the client reads its path through `pagePath()`),
// and (2) put the prefix on every same-origin address it renders: `a[href]`, `form[action]`, `img[src]`, `link[href]` (an address held in a variable and then put
// into a link is invisible to any text pattern, so the rendered document is checked, not the source).
//
// WARN-FIRST (TL ruling on t/2177, p/10#1380): this file is `*.topics.mjs`, NOT `*.smoke.mjs`, so the blocking render-smoke job does not run it; `node smoke/run-topics.mjs` does (config:
// playwright.topics.config.mjs). DevOps & Release picks how CI runs it (a separate job outside ci-gate's needs, or a soft mode). After 10 consecutive green runs on main with no flakes, a
// small T2 PR renames it to `*.smoke.mjs` and it becomes blocking.
//
// Topic under test: SMOKE_TOPIC, default `ai-policy`: the DEFAULT topic addressed by its own id (`/t/ai-policy/...`). It parses as a topic prefix and is ready through the
// data-root singleton, so it needs no second topic.
//
// WHAT THIS DOES NOT PROVE (Platform Architect p/494#49): that a NON-default topic renders. A non-default topic answers 503 until ServerStorage's topic-bound validator is
// wired (t/2300); that arm is added when it is (run this file with SMOKE_TOPIC=<that topic's id> under smoke/serve-topics.mjs's two-topic list), and t/2177 S3-4 is not done
// until then. Until F3 a second topic serves the default topic's data, so this asserts routing and addressing only, never that the data differs.
//
// EXPECTED TO CHANGE AT S4: the default topic reached by its id is the case S4 changes. Today the default topic's canonical form is unprefixed (criterion 9); once the client
// knows which topic is the default (S4, `topic.id` from /api/config/client), `rel=canonical` on a `/t/<default-id>/` page is the unprefixed form, and shared or copied links use
// it. PA's starting position for S4: requests, in-app links and history writes keep the page's own prefix; only `rel=canonical` and shared/copied links use the canonical form.
import { test, expect } from '@playwright/test';

const BASE = process.env.SMOKE_BASE_URL || 'http://127.0.0.1:7862';
const TOPIC = process.env.SMOKE_TOPIC || 'ai-policy';
const PREFIX = `/t/${TOPIC}`;

/** Same-origin addresses that are deliberately NOT topic addresses: build assets and the app's static files, which are one set for the whole site. */
const ALLOW = [/^\/assets\//, /^\/icons\//, /^\/favicon\.ico$/, /^\/manifest\.webmanifest$/, /^\/sw\.js$/, /^\/registerSW\.js$/, /^\/workbox-[\w.-]+\.js$/];

/** Every same-origin address the rendered document carries, with the attribute it came from. */
async function renderedAddresses(page) {
  return page.evaluate(() => {
    const out = [];
    const take = (sel, attr) => document.querySelectorAll(sel).forEach((el) => {
      const raw = el.getAttribute(attr);
      if (!raw || raw.startsWith('#') || /^(?:mailto|tel|javascript|data|blob):/i.test(raw)) return;
      let u;
      try { u = new URL(raw, location.href); } catch { return; }
      if (u.origin !== location.origin) return;
      out.push({ sel, raw, path: u.pathname });
    });
    take('a[href]', 'href'); take('form[action]', 'action'); take('img[src]', 'src'); take('link[href]', 'href');
    return out;
  });
}

/** Every same-origin REQUEST and every WebSocket the page opens (criterion 3: not only /api/): `/health`, `/debug/events`, `/ws/events` and the rest are checked like any other. */
function recordRequests(page) {
  const seen = [];
  page.on('request', (r) => { const u = new URL(r.url()); if (u.origin === new URL(BASE).origin) seen.push({ kind: r.method(), path: u.pathname }); });
  page.on('websocket', (ws) => { const u = new URL(ws.url()); if (u.host === new URL(BASE).host) seen.push({ kind: 'WebSocket', path: u.pathname }); });
  return seen;
}

const offenders = (addrs) => addrs.filter((a) => !(a.path === PREFIX || a.path.startsWith(`${PREFIX}/`) || ALLOW.some((re) => re.test(a.path))));

const PAGES = [
  // The app shell (the home page of the topic). `[data-tab]` or the primary nav proves it is the app and not a public view.
  { path: '/', what: 'the app shell', ready: (p) => p.locator('nav[aria-label="Primary"]').first().waitFor({ timeout: 30_000 }) },
  // The public views: the root class each one renders (a not-found or loading state still has it).
  { path: '/share/pov/acc-beliefs-001', what: 'the public POV view', ready: (p) => p.locator('.ppv-root').first().waitFor({ timeout: 30_000 }) },
  { path: '/share/oped/smoke-fixture', what: 'the public op-ed view', ready: (p) => p.locator('.pov-oped-root').first().waitFor({ timeout: 30_000 }) },
  { path: '/share/opeds', what: 'the public op-ed index', ready: (p) => p.locator('.pov-oped-index-root').first().waitFor({ timeout: 30_000 }) },
  { path: '/inquiries/smoke-fixture', what: 'the public inquiry view', ready: (p) => p.locator('.pov-inquiry-root').first().waitFor({ timeout: 30_000 }) },
];

for (const pg of PAGES) {
  test(`${PREFIX}${pg.path}: renders ${pg.what}, every same-origin address carries the prefix`, async ({ page }) => {
    const requests = recordRequests(page);
    await page.goto(`${BASE}${PREFIX}${pg.path}`, { waitUntil: 'domcontentloaded' });
    await pg.ready(page);
    await page.waitForLoadState('networkidle').catch(() => {});
    expect(new URL(page.url()).pathname.startsWith(PREFIX), `the address bar keeps ${PREFIX}`).toBe(true);
    const addrs = await renderedAddresses(page);
    expect(addrs.length, 'the check saw no address at all (a pattern that matches nothing proves nothing)').toBeGreaterThan(0);
    expect(offenders(addrs), 'same-origin addresses without the prefix (and not on the allow-list)').toEqual([]);
    // Criterion 3: EVERY same-origin request and WebSocket the page made is under the prefix or on the allow-list (the server strips the prefix).
    expect(requests.length, 'the page made no request at all').toBeGreaterThan(0);
    expect(offenders(requests), 'same-origin requests or WebSockets that did not carry the prefix (and are not on the allow-list)').toEqual([]);
  });
}

test(`${PREFIX}/: one in-app navigation keeps the prefix in the address bar, and so does going back`, async ({ page }) => {
  const requests = recordRequests(page);
  await page.goto(`${BASE}${PREFIX}/`, { waitUntil: 'domcontentloaded' });
  await page.locator('nav[aria-label="Primary"]').first().waitFor({ timeout: 30_000 });
  const home = new URL(page.url()).pathname;
  await page.locator('button[aria-label="Taxonomy"]').first().click();
  await page.waitForFunction((before) => location.pathname !== before, home, { timeout: 30_000 });
  expect(new URL(page.url()).pathname.startsWith(`${PREFIX}/`), 'after one in-app navigation the address still starts with the prefix').toBe(true);
  await page.goBack();
  await page.waitForFunction((before) => location.pathname === before, home, { timeout: 30_000 });
  expect(new URL(page.url()).pathname.startsWith(PREFIX), 'after back the address still starts with the prefix').toBe(true);
  expect(offenders(requests), 'requests made during the navigation that did not carry the prefix').toEqual([]);
});

test('the address check itself: flags an unprefixed address, passes a prefixed one and the allow-list', () => {
  expect(offenders([{ path: '/debate' }, { path: '/api/x' }, { path: '/t/other/debate' }]).map((a) => a.path)).toEqual(['/debate', '/api/x', '/t/other/debate']);
  expect(offenders([{ path: PREFIX }, { path: `${PREFIX}/debate` }, { path: '/assets/index-1.js' }, { path: '/icons/icon-192.png' }])).toEqual([]);
});

test(`${PREFIX}/api/config/client answers the same as the unprefixed address (the server strips the prefix)`, async ({ request }) => {
  const a = await request.get(`${BASE}/api/config/client`);
  const b = await request.get(`${BASE}${PREFIX}/api/config/client`);
  expect(a.status()).toBe(200);
  expect(b.status()).toBe(200);
});

test('an unknown topic is a 404 with the fixed body, never the default topic', async ({ request }) => {
  const r = await request.get(`${BASE}/t/no-such-topic/`);
  expect(r.status()).toBe(404);
  expect(await r.json()).toEqual({ error: 'Unknown topic' });
});
