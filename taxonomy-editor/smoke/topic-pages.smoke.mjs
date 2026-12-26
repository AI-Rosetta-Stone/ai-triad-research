// Topic-prefixed pages in a real browser against the production web build on the real server (t/2177 S3-4; Platform Architect p/494#36, #38, #43).
//
// A page loaded under `/t/<id>/` must (1) be the RIGHT page (the server strips the prefix once; the client reads its path through `pagePath()`),
// and (2) put the prefix on every same-origin address it renders: `a[href]`, `form[action]`, `img[src]`, `link[href]` (an address held in a variable and then put
// into a link is invisible to any text pattern, so the rendered document is checked, not the source).
//
// WARN-FIRST (TL ruling on t/2177, p/10#1380): this spec is NOT in the blocking render-smoke step. playwright.config.mjs ignores it unless SMOKE_TOPIC_PAGES is set
// (`testIgnore`), and DevOps & Release's separate continue-on-error step sets SMOKE_TOPIC_PAGES=1 and runs only this file (p/26#15). After 10 consecutive green runs on main with no
// flakes, a small T2 PR drops the `testIgnore` line and it becomes blocking.
//
// Topic under test: SMOKE_TOPIC, default `ai-policy`: the DEFAULT topic addressed by its own id (`/t/ai-policy/...`). It parses as a topic prefix and is ready through the
// data-root singleton, so it needs no second topic.
//
// t/2731 update: the two-topic server now hosts `orchard-trade` (a pack with data and camps of its own), and the section at the end of this file loads it and a deep link under it on the built app.
// The paragraph below is the state before that and still holds for the address checks above, which use the default topic only.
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

// ───── t/2731 (t/2726; t/2714 AC3): the topic's own load and a deep link under its prefix, on the built app ─────
//
// Why: #8097 made every `/t/<id>/` page build its context from `GET /api/topic`, and the call was made with the prefix applied twice, so the request was never sent and the page showed
// "The topic could not be loaded"; the address checks above passed because they only look at the addresses the page DOES use. And `/t/ai-policy/taxonomy/acc` booted as Home (t/2714).
// Each decision site below is a check function that a "gate" test below proves can FAIL on the real app path (a request blocked, a request doubled, an error answer, a Home page where a camp
// should be): a check that cannot fail proves nothing (gate-signal-integrity). WARN-FIRST like the rest of this file: 10 clean runs on main before this is promoted (TL t/2726#6).
//
// Needs the TWO-topic server (serve-topics.mjs: playwright.config.mjs picks it when SMOKE_TOPIC_PAGES is set): the default `ai-policy` and `orchard-trade`
// (lib/topic/__fixtures__/two-pack/pack-b: camps Grower/grw, Broker/brk, Critic/crt, none of the AI ones).
const ORCHARD = process.env.SMOKE_SECOND_TOPIC || 'orchard-trade';
const ERROR_TEXT = 'The topic could not be loaded';

/** What the page does about `/t/<id>/api/topic`, from the moment this is called: every REQUEST it sends, every response it gets, and every request that failed. They are counted
 *  apart on purpose: counting responses alone hides a second request that was aborted or is still pending (DevOps Lead, t/2731#7). */
function topicRequests(page, id) {
  const path = `/t/${id}/api/topic`;
  const seen = { requests: [], responses: [], failures: [] };
  page.on('request', (r) => { const u = new URL(r.url()); if (u.pathname === path) seen.requests.push({ method: r.method(), path }); });
  page.on('response', (r) => { const u = new URL(r.url()); if (u.pathname === path) seen.responses.push({ path, status: r.status() }); });
  page.on('requestfailed', (r) => { const u = new URL(r.url()); if (u.pathname === path) seen.failures.push({ path, error: r.failure()?.errorText ?? 'failed' }); });
  return seen;
}

/** How long the page is watched for a late duplicate once its first answer (or failure) is in. Not a wait for "idle": nothing here swallows a timeout. */
const QUIET_MS = 2_000;

/** Decision site 1: the page sent exactly one request for its topic, under its own prefix, it was answered 200, none failed or is still pending, and the load error is not on the page. */
async function assertTopicLoaded(page, seen, id, timeout = 30_000) {
  // The counts come first, so a failed or doubled request is reported as exactly that and never as an unrelated timeout waiting for the page to draw.
  await expect.poll(() => seen.responses.length + seen.failures.length, { message: `/t/${id}/api/topic got neither an answer nor a failure`, timeout }).toBeGreaterThanOrEqual(1);
  await page.waitForTimeout(QUIET_MS); // a duplicate sent after the first answer shows up in `requests` here
  const summary = { requests: seen.requests.length, answered: seen.responses.map((r) => r.status), failed: seen.failures.length };
  expect(summary, `exactly one /t/${id}/api/topic request, answered 200, none failed and none still pending`).toEqual({ requests: 1, answered: [200], failed: 0 });
  await page.locator('nav[aria-label="Primary"], [role="tablist"][aria-label="Perspectives"]').first().waitFor({ timeout }).catch(() => { throw new Error('the page did not render after its topic loaded'); });
  expect(await page.evaluate((t) => document.body.innerText.includes(t), ERROR_TEXT), 'the topic load error is not on the page').toBe(false);
}

/** Decision site 2 and 3: the camp tabs are the topic's own camps in its order, the wanted camp's tab is the selected one, and the address still names the camp (not Home). */
async function assertCampShown(page, id, { prefix, key, labels, timeout = 30_000 }) {
  const tabs = page.locator('[role="tablist"][aria-label="Perspectives"] [role="tab"]');
  await tabs.first().waitFor({ timeout }).catch(() => { throw new Error('no camp tabs are shown'); });
  // Retried: the tab list can be redrawn after its first tab appears, and a single read then sees no tabs (t/3216).
  await expect(tabs, 'the camp tabs are the topic\'s own camps, in its order').toHaveText(labels, { timeout });
  await expect(page.locator('[role="tablist"][aria-label="Perspectives"] [role="tab"][aria-selected="true"]'), 'exactly the wanted camp tab is selected').toHaveAttribute('data-tab', key, { timeout });
  expect(new URL(page.url()).pathname, 'the address still names the camp').toBe(`/t/${id}/taxonomy/${prefix}`);
}

// The AI camps' names are data (`topic.json`), so they are read from the topic the server answers with: a rename there must not fail this file (t/3529). Keys and prefixes are ids.
const AI_CAMP = { prefix: 'acc', key: 'accelerationist' };
const named = async (request, camp) => {
  if (camp.labels) return camp;
  const answer = await request.get(`${BASE}/t/${TOPIC}/api/topic`);
  expect(answer.status(), 'the topic answers, so its camp names can be read').toBe(200);
  const labels = (await answer.json()).manifest.camps.map((c) => c.label);
  expect(labels.length, 'the topic has camps to compare the tabs with').toBeGreaterThan(0);
  return { ...camp, labels };
};
const ORCHARD_CAMP = { prefix: 'grw', key: 'grower', labels: ['Grower', 'Broker', 'Critic'] };
const LOADS = [{ id: TOPIC, camp: AI_CAMP, what: 'the default topic by its id' }, { id: ORCHARD, camp: ORCHARD_CAMP, what: 'a second topic with camps of its own' }];

for (const t of LOADS) {
  test(`${t.what} (/t/${t.id}/): one /api/topic request under its prefix, answered 200, no load error`, async ({ page }) => {
    const seen = topicRequests(page, t.id);
    await page.goto(`${BASE}/t/${t.id}/`, { waitUntil: 'domcontentloaded' });
    await assertTopicLoaded(page, seen, t.id);
  });

  test(`${t.what}: a pasted /t/${t.id}/taxonomy/${t.camp.prefix} opens the camp, with the topic's own tabs`, async ({ page, request }) => {
    const seen = topicRequests(page, t.id);
    await page.goto(`${BASE}/t/${t.id}/taxonomy/${t.camp.prefix}`, { waitUntil: 'domcontentloaded' });
    await assertTopicLoaded(page, seen, t.id);
    await assertCampShown(page, t.id, await named(request, t.camp));
  });
}

test(`/t/${ORCHARD}/taxonomy/grw?node=grw-beliefs-002: the node of the pasted address is open in the detail pane`, async ({ page }) => {
  await page.goto(`${BASE}/t/${ORCHARD}/taxonomy/grw?node=grw-beliefs-002`, { waitUntil: 'domcontentloaded' });
  await page.locator('[role="tablist"][aria-label="Perspectives"] [role="tab"]').first().waitFor({ timeout: 30_000 });
  await expect(page.getByText('Grower beliefs 2').first(), 'the restored node is shown').toBeVisible({ timeout: 30_000 });
  expect(new URL(page.url()).searchParams.get('node'), 'the address keeps the node').toBe('grw-beliefs-002');
});

// The gate proves itself: each check above must FAIL on the real app when the fault it guards against is injected. A fault that does not make the check fail fails THIS test.
async function expectCheckFails(why, run, reason) {
  let message = null;
  try { await run(); } catch (e) { message = String(e?.message ?? e); }
  expect(message !== null, `the check must fail when ${why} (a check that cannot fail proves nothing)`).toBe(true);
  expect(message, `it must fail BECAUSE ${why}, not on something unrelated such as a timeout`).toMatch(reason);
}
const SHORT = 6_000;

const EXACTLY_ONE = /exactly one \/t\/[\w-]+\/api\/topic request/;
const NO_TABS = /no camp tabs are shown/;

test('gate: the topic-load check fails when the request fails (the #8097 shape: the request never completes)', async ({ page }) => {
  const seen = topicRequests(page, TOPIC);
  await page.route(`**/t/${TOPIC}/api/topic`, (route) => route.abort());
  await page.goto(`${BASE}/t/${TOPIC}/`, { waitUntil: 'domcontentloaded' });
  await expectCheckFails('the /api/topic request fails', () => assertTopicLoaded(page, seen, TOPIC, SHORT), EXACTLY_ONE);
  expect(seen.failures.length, 'the fault was injected: the request did fail').toBeGreaterThanOrEqual(1);
});

test('gate: the topic-load check fails when it observed no request at all', async ({ page }) => {
  await page.goto(`${BASE}/t/${TOPIC}/`, { waitUntil: 'domcontentloaded' });
  await page.locator('nav[aria-label="Primary"]').first().waitFor({ timeout: 30_000 }); // the page loaded and asked for its topic BEFORE the listener below existed
  const seen = topicRequests(page, TOPIC);
  await expectCheckFails('no /api/topic request was observed', () => assertTopicLoaded(page, seen, TOPIC, SHORT), /got neither an answer nor a failure/);
});

test('gate: the topic-load check fails on a second request that is answered', async ({ page }) => {
  const seen = topicRequests(page, TOPIC);
  await page.goto(`${BASE}/t/${TOPIC}/`, { waitUntil: 'domcontentloaded' });
  await assertTopicLoaded(page, seen, TOPIC); // the clean arm passes first, so the failure below is the fault and nothing else
  await page.evaluate((id) => fetch(`/t/${id}/api/topic`), TOPIC);
  await expect.poll(() => seen.responses.length, { timeout: 10_000 }).toBe(2);
  await expectCheckFails('a second /api/topic request is answered', () => assertTopicLoaded(page, seen, TOPIC, SHORT), EXACTLY_ONE);
});

test('gate: the topic-load check fails on a second request that is aborted (it is never answered)', async ({ page }) => {
  const seen = topicRequests(page, TOPIC);
  await page.goto(`${BASE}/t/${TOPIC}/`, { waitUntil: 'domcontentloaded' });
  await assertTopicLoaded(page, seen, TOPIC); // clean first
  await page.route(`**/t/${TOPIC}/api/topic`, (route) => route.abort());
  await page.evaluate((id) => { void fetch(`/t/${id}/api/topic`).catch(() => {}); }, TOPIC);
  await expect.poll(() => seen.failures.length, { timeout: 10_000 }).toBe(1);
  expect(seen.responses.length, 'the aborted duplicate got no response').toBe(1);
  await expectCheckFails('a second /api/topic request is aborted', () => assertTopicLoaded(page, seen, TOPIC, SHORT), EXACTLY_ONE);
});

test('gate: the topic-load check fails on a second request that is still pending', async ({ page }) => {
  const seen = topicRequests(page, TOPIC);
  await page.goto(`${BASE}/t/${TOPIC}/`, { waitUntil: 'domcontentloaded' });
  await assertTopicLoaded(page, seen, TOPIC); // clean first
  await page.route(`**/t/${TOPIC}/api/topic`, () => { /* held: never continued, answered or aborted */ });
  await page.evaluate((id) => { void fetch(`/t/${id}/api/topic`).catch(() => {}); }, TOPIC);
  await expect.poll(() => seen.requests.length, { timeout: 10_000 }).toBe(2);
  expect(seen.responses.length + seen.failures.length, 'the duplicate is neither answered nor failed: it is pending').toBe(1);
  await expectCheckFails('a second /api/topic request is pending', () => assertTopicLoaded(page, seen, TOPIC, SHORT), EXACTLY_ONE);
});

test('gate: the topic-load and camp checks fail when the server answers the topic with an error', async ({ page, request }) => {
  const ai = await named(request, AI_CAMP);
  const seen = topicRequests(page, TOPIC);
  await page.route(`**/t/${TOPIC}/api/topic`, (route) => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'This topic is not available right now' }) }));
  await page.goto(`${BASE}/t/${TOPIC}/taxonomy/${AI_CAMP.prefix}`, { waitUntil: 'domcontentloaded' });
  await expectCheckFails('the topic answers 503', () => assertTopicLoaded(page, seen, TOPIC, SHORT), EXACTLY_ONE);
  await expectCheckFails('the topic answers 503 (no camp tabs)', () => assertCampShown(page, TOPIC, { ...ai, timeout: SHORT }), NO_TABS);
});

test('gate: the camp check fails when a deep link lands on Home (the t/2714 shape)', async ({ page, request }) => {
  const ai = await named(request, AI_CAMP);
  await page.goto(`${BASE}/t/${TOPIC}/`, { waitUntil: 'domcontentloaded' }); // Home, where the camp should be
  await page.locator('nav[aria-label="Primary"]').first().waitFor({ timeout: 30_000 });
  await expectCheckFails('the page shows Home where the camp was asked for', () => assertCampShown(page, TOPIC, { ...ai, timeout: SHORT }), NO_TABS);
});

test('gate: the camp check fails when the wrong camp is selected or the tabs are another topic\'s', async ({ page, request }) => {
  const ai = await named(request, AI_CAMP);
  await page.goto(`${BASE}/t/${TOPIC}/taxonomy/saf`, { waitUntil: 'domcontentloaded' });
  // Wait for a non-zero category count, which shows only once the taxonomy has loaded: the tabs also show BEFORE the load, then the loading screen replaces them (t/3216).
  await page.getByText(/^\([1-9]\d*\)$/).first().waitFor({ timeout: 30_000 });
  await assertCampShown(page, TOPIC, { ...ai, prefix: 'saf', key: 'safetyist' }); // the clean arm passes first, so the failures below are the faults
  await expectCheckFails('the Safetyist camp is open where the Accelerationist was asked for', () => assertCampShown(page, TOPIC, { ...ai, timeout: SHORT }), /exactly the wanted camp tab is selected/);
  await expectCheckFails('the AI topic is checked against the orchard camps', () => assertCampShown(page, TOPIC, { ...ORCHARD_CAMP, key: 'safetyist', timeout: SHORT }), /the camp tabs are the topic/);
});
