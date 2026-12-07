// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1514 scenario (Design p/25#769): the Ollama row and picker in their unreachable, empty and loaded states, light and dark, plus the
// debate and op-ed notes and a debate stopped by a model that returns prose instead of JSON. Two throwaway MOCK Ollama servers run inside
// this scenario (ports 11501 and 11502, localhost only): 'empty' lists no models; 'prose' lists one model and answers every chat call
// with prose. The real local Ollama (default address) is used for the loaded shots. Every shot says which server it used.
import http from 'node:http';

function mock(port, handler) {
  return new Promise((resolve) => {
    const s = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => handler(req, res, body));
    }).listen(port, '127.0.0.1', () => resolve(s));
  });
}
const json = (res, obj, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };

export default async function ollamaStates(h) {
  const { win } = h;
  const empty = await mock(11501, (req, res) => (req.url === '/api/tags' ? json(res, { models: [] }) : json(res, {}, 404)));
  const prose = await mock(11502, (req, res) => {
    if (req.url === '/api/tags') return json(res, { models: [{ name: 'prose-model:7b', size: 1, details: { parameter_size: '7B' } }] });
    if (req.url === '/api/show') return json(res, { capabilities: ['completion'], model_info: { 'x.context_length': 8192 } });
    if (req.url === '/v1/chat/completions') return json(res, { model: 'prose-model:7b', choices: [{ message: { role: 'assistant', content: 'Sure! Here are my thoughts in plain prose, with no JSON anywhere.' }, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 12, total_tokens: 17 } });
    return json(res, {}, 404);
  });
  try {
    await win.waitForTimeout(8000);

    const setServer = async (url, label) => {
      await win.getByRole('button', { name: 'Settings' }).click({ timeout: 30_000 });
      await win.locator('.settings-dialog select.settings-select').first().selectOption({ value: 'ollama' });
      await win.getByRole('tab', { name: 'API Keys' }).click();
      const field = win.getByRole('textbox', { name: 'Ollama server URL' });
      await field.fill(url);
      await field.press('Enter');
      await win.getByRole('button', { name: 'Test', exact: true }).click();
      await win.getByText(/Connected|Can't reach|doesn't look like|No answer/).first().waitFor({ timeout: 30_000 });
      await h.label(`PACKED APP, nothing stubbed - Settings > API Keys, Test - ${label}`);
    };
    const closeSettings = () => win.getByRole('button', { name: 'Close', exact: true }).click();
    const pickerShot = async (name, label) => {
      await win.getByRole('button', { name: /^Chat/ }).first().click({ timeout: 20_000 });
      await win.getByRole('button', { name: /New Chat/ }).first().click({ timeout: 20_000 });
      await win.getByRole('combobox', { name: 'Model family' }).selectOption({ value: 'ollama' });
      const model = win.getByRole('combobox', { name: 'Model', exact: true });
      await model.waitFor();
      await win.waitForTimeout(4000);
      await model.scrollIntoViewIfNeeded();
      await win.locator('[id$="-model-state"]').first().scrollIntoViewIfNeeded().catch(() => {});
      await h.label(`PACKED APP, nothing stubbed - New Chat picker - ${label}`);
      await h.shot(name);
      await win.getByRole('button', { name: 'Cancel' }).click();
    };

    // 1. Unreachable: nothing listens on port 11599.
    await h.setTheme('harvard');
    await setServer('http://127.0.0.1:11599', 'unreachable (nothing listening)');
    await h.shot('ollama-settings-unreachable_harvard_1280');
    await closeSettings();
    await pickerShot('ollama-picker-unreachable_harvard_1280', 'unreachable (nothing listening)');

    // 2. Empty: a mock server with no models.
    await setServer('http://127.0.0.1:11501', 'empty (mock server, no models)');
    await h.shot('ollama-settings-empty_harvard_1280');
    await closeSettings();
    await pickerShot('ollama-picker-empty_harvard_1280', 'empty (mock server, no models)');

    // 3. Dark: the real local server, Settings row and picker.
    await h.setTheme('dark');
    await setServer('http://localhost:11434', 'local Ollama, dark');
    await h.shot('ollama-settings-test_dark_1280');
    await closeSettings();
    await pickerShot('ollama-picker-loaded_dark_1280', 'local Ollama, dark');
    await h.setTheme('harvard');
    h.note('part 1 done');
  } finally {
    empty.close();
    prose.close();
  }
}
