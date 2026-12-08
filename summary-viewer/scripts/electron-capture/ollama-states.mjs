// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Capture scenario for summary-viewer's Ollama row and picker (t/1542, part of t/1541; Design's section 5 check of t/1517,
// docs/ux/remote-ollama.md). Run with the harness (see taxonomy-editor/scripts/electron-capture/README.md):
//
//   node taxonomy-editor/scripts/electron-capture/capture.mjs --dev --app-dir summary-viewer \
//     --scenario summary-viewer/scripts/electron-capture/ollama-states.mjs \
//     --out <dir outside any repo> --data-root <scratch> --sources-root <scratch>
//
// Fixtures we own: six fake Ollama servers started HERE on 127.0.0.1 (no real Ollama, no network, no paid calls).
// The only things driven that a person would not: the Settings menu item is clicked from main (the dialog opens from
// the app menu only), and the saved server URL is first set through the app's own IPC so the first listing never
// reaches a real Ollama on this machine. Both are said in every shot's label.

import http from 'node:http';

const HOST = '127.0.0.1';
const THEMES = ['light', 'dark', 'bkc'];
const MODELS_A = [
  { name: 'qwen3:8b', size: 5_200_000_000, details: { family: 'qwen3', parameter_size: '8B', quantization_level: 'Q4_K_M' } },
  { name: 'llama3.1:70b', size: 40_000_000_000, details: { family: 'llama', parameter_size: '70B', quantization_level: 'Q4_0' } },
  { name: 'gemma3:1b', size: 800_000_000, details: { family: 'gemma3', parameter_size: '1B', quantization_level: 'Q8_0' } },
];
const MODELS_B = [{ name: 'phi4:14b', size: 9_000_000_000, details: { family: 'phi', parameter_size: '14B', quantization_level: 'Q4_K_M' } }];

const json = (res, body) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
const tags = (models) => (req, res) => (req.url === '/api/tags' ? json(res, { models }) : json(res, { model_info: { 'llama.context_length': 8192 } }));

/** port -> handler. 11599 is deliberately NOT served (connection refused or dropped). */
const SERVERS = {
  11500: tags(MODELS_A),
  11501: (req, res) => json(res, { models: [] }),
  11502: (req, res) => json(res, { hello: 'world' }),
  11503: (req, res) => { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('<html><body>not ollama</body></html>'); },
  11504: () => { /* never answers: the Loading state, then the timeout line */ },
  11505: tags(MODELS_B),
};

const url = (port) => `http://${HOST}:${port}`;

export default async function (h) {
  const servers = await Promise.all(Object.entries(SERVERS).map(([port, handler]) => new Promise((resolve, reject) => {
    const s = http.createServer(handler);
    s.once('error', reject);
    s.listen(Number(port), HOST, () => resolve(s));
  })));
  try {
    await run(h);
  } finally {
    for (const s of servers) { s.closeAllConnections?.(); s.close(); }
  }
}

async function run(h) {
  const { win } = h;
  const field = () => win.getByLabel('Ollama server URL');
  const testResult = () => win.locator('div[role="status"][aria-live="polite"]');
  const stateLine = () => win.locator('#ollama-state-line');
  const modelSelect = () => win.locator('.settings-model-row select');

  let caption = '';
  /** One shot per theme for the current state; the state persists across the data-theme switch. */
  const shots = async (name, themes = THEMES, width = 1280) => {
    await h.setWidth(width);
    for (const theme of themes) {
      await h.setTheme(theme);
      await h.label(`DEV BUILD (summary-viewer, origin/main renderer) | ${caption} | ${theme} | ${width}px | fake Ollama on ${HOST}; Settings opened via its menu item; first URL set via the app's own IPC`);
      await h.shot(`${name}_${theme}_${width}`);
    }
    await h.setWidth(1280);
  };

  /** Type a server URL and save it (Enter), which re-lists the models. */
  const setUrl = async (port) => { await field().fill(url(port)); await field().press('Enter'); };
  const clickTest = async () => {
    await win.getByRole('button', { name: 'Test', exact: true }).click();
    await win.waitForFunction(() => {
      const r = document.querySelector('div[role="status"][aria-live="polite"]');
      return r && r.textContent && !r.textContent.startsWith('Testing');
    }, null, { timeout: 30_000 });
  };
  /** Wait for the picker to leave Loading. */
  const pickerSettled = () => win.waitForFunction(() => {
    const s = document.querySelector('.settings-model-row select');
    return s && !(s.disabled && s.textContent.includes('Loading models'));
  }, null, { timeout: 30_000 });

  // 1. Start on a fake server, so the first listing never reaches a real Ollama on this machine.
  await win.waitForLoadState('domcontentloaded');
  await win.evaluate((u) => window.electronAPI.setOllamaBaseUrl(u), url(11500));
  // Settings opens from the app menu only; click that menu item from main (what a person's click does). The app registers
  // its listener for it after the first render, so wait until the UI is up and retry: the click is harmless to repeat.
  await win.waitForSelector('.theme-switcher', { timeout: 60_000 });
  // The top-level "Settings" menu is a container; its "Settings…" item is the leaf that opens the dialog.
  const openSettings = () => h.app.evaluate(({ Menu }) => {
    const find = (items) => {
      for (const i of items) {
        if (i.label && i.label.startsWith('Settings') && !i.submenu) return i;
        const f = i.submenu && find(i.submenu.items);
        if (f) return f;
      }
      return null;
    };
    const item = find(Menu.getApplicationMenu().items);
    if (!item) throw new Error('no Settings menu item found');
    item.click();
  });
  let opened = false;
  for (let attempt = 1; attempt <= 6 && !opened; attempt++) {
    await openSettings();
    opened = await win.locator('.settings-dialog').waitFor({ state: 'visible', timeout: 3000 }).then(() => true, () => false);
    if (!opened) h.note(`Settings did not open on attempt ${attempt}; retrying`);
  }
  if (!opened) throw new Error('the Settings dialog never opened after 6 menu clicks');
  await win.locator('select.settings-select').first().selectOption('ollama');
  await pickerSettled();

  // 2. Connected, 3 models: the picker (Loaded) and the Test line.
  caption = '01 connected: picker loaded (3 models)';
  await shots('01_picker_loaded');
  await modelSelect().selectOption({ label: 'qwen3:8b (8B) Q4_K_M' });
  await clickTest();
  caption = '02 Test: Connected: 3 models';
  await shots('02_test_connected');

  // 3. The saved model (qwen3:8b on :11500) is not on another server.
  await setUrl(11505);
  await pickerSettled();
  caption = '03 picker: saved model not on this server (server :11505 has other models)';
  await shots('03_picker_model_not_on_server');
  caption = '03b picker: saved model not on this server, narrow';
  await shots('03b_picker_model_not_on_server_narrow', THEMES, 390);
  await clickTest();
  caption = '04 Test: Connected: 1 model (:11505)';
  await shots('04_test_connected_one', ['light']);

  // 4. A server with no models.
  await setUrl(11501);
  await pickerSettled();
  caption = '05 picker: empty (no models on :11501)';
  await shots('05_picker_empty');
  await clickTest();
  caption = '06 Test: connected, no models installed';
  await shots('06_test_none');

  // 5. Answers, but is not Ollama: JSON without models, and HTML.
  await setUrl(11502);
  await pickerSettled();
  await clickTest();
  caption = '07 Test and picker: JSON answer is not Ollama (:11502)';
  await shots('07_not_ollama_json');
  caption = '07b Test and picker: JSON answer is not Ollama, narrow';
  await shots('07b_not_ollama_json_narrow', THEMES, 390);
  await setUrl(11503);
  await pickerSettled();
  await clickTest();
  caption = '08 Test and picker: HTML answer is not Ollama (:11503)';
  await shots('08_not_ollama_html');

  // 6. Nothing listening.
  await setUrl(11599);
  await pickerSettled();
  await clickTest();
  caption = '09 Test and picker: unreachable (:11599, nothing listening)';
  await shots('09_unreachable');

  // 7. A server that never answers: Loading while it waits, then the timeout line.
  await setUrl(11504);
  await win.waitForFunction(() => { const s = document.querySelector('.settings-model-row select'); return s && s.disabled && s.textContent.includes('Loading models'); }, null, { timeout: 10_000 });
  caption = '10 picker: Loading (server :11504 does not answer yet)';
  await shots('10_picker_loading');
  await pickerSettled();
  await clickTest();
  caption = '11 Test and picker: no answer (:11504 timed out)';
  await shots('11_timeout');

  // 8. Narrow window (390 px), the two states that carry the most text.
  await setUrl(11500);
  await pickerSettled();
  caption = '12 picker loaded, narrow';
  await shots('12_narrow_loaded', THEMES, 390);
  await setUrl(11599);
  await pickerSettled();
  await clickTest();
  caption = '13 unreachable, narrow';
  await shots('13_narrow_unreachable', THEMES, 390);

  // 9. The live-region markup, as the accessibility tree sees it, for Design to read next to the pictures.
  const tree = await win.locator('.settings-dialog').ariaSnapshot();
  h.note(`ARIA SNAPSHOT of the Settings dialog (unreachable state):\n${tree}`);
  const region = await win.locator('div[role="status"][aria-live="polite"]').evaluate((el) => el.outerHTML);
  h.note(`Test result live region: ${region}`);
  const line = await stateLine().evaluate((el) => el.outerHTML);
  h.note(`Picker state line: ${line}`);
}
