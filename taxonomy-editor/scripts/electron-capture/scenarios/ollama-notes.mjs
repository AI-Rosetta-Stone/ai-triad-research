// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1514 scenario (Design p/25#769): the debate and op-ed notes with an Ollama model picked (real local Ollama), and a debate stopped
// by a model that answers with prose instead of JSON (a throwaway MOCK Ollama on 127.0.0.1:11512 that lists one model and answers every
// chat call with prose). Nothing in the app is stubbed.
import http from 'node:http';

const json = (res, obj, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
function prose(port) {
  return new Promise((resolve) => {
    const s = http.createServer((req, res) => {
      req.on('data', () => {});
      req.on('end', () => {
        if (req.url === '/api/tags') return json(res, { models: [{ name: 'prose-model:7b', size: 1, details: { parameter_size: '7B' } }] });
        if (req.url === '/api/show') return json(res, { capabilities: ['completion'], model_info: { 'x.context_length': 8192 } });
        if (req.url === '/v1/chat/completions') return json(res, { model: 'prose-model:7b', choices: [{ message: { role: 'assistant', content: 'Sure! Here are my thoughts in plain prose, with no JSON anywhere.' }, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 12, total_tokens: 17 } });
        return json(res, {}, 404);
      });
    }).listen(port, '127.0.0.1', () => resolve(s));
  });
}

export default async function ollamaNotes(h) {
  const { win } = h;
  const mock = await prose(11512);
  try {
    await win.waitForTimeout(8000);
    await h.setTheme('harvard');

    const setServer = async (url) => {
      await win.getByRole('button', { name: 'Settings' }).click({ timeout: 30_000 });
      await win.locator('.settings-dialog select.settings-select').first().selectOption({ value: 'ollama' });
      await win.getByRole('tab', { name: 'API Keys' }).click();
      const field = win.getByRole('textbox', { name: 'Ollama server URL' });
      await field.fill(url);
      await field.press('Enter');
      await win.getByRole('button', { name: 'Test', exact: true }).click();
      await win.getByText(/Connected/).first().waitFor({ timeout: 30_000 });
      await win.getByRole('button', { name: 'Close', exact: true }).click();
    };

    // 1. New Debate with the family set to Ollama (real local server): the 'Note:' line.
    await setServer('http://127.0.0.1:11434');
    await win.getByRole('button', { name: 'Rosetta Stone' }).first().click().catch(() => {});
    await win.locator('#home-hero-topic').fill('Should labs self-regulate or face binding rules?');
    await win.getByRole('button', { name: 'Start the debate' }).click();
    await win.getByRole('button', { name: /Advanced settings/ }).click({ timeout: 30_000 });
    await win.getByRole('button', { name: 'Model & providers' }).click();
    await win.getByRole('combobox', { name: 'Model family' }).selectOption({ value: 'ollama' });
    await win.waitForTimeout(3500);
    await win.locator('.model-picker-structured-note').scrollIntoViewIfNeeded();
    await h.label('PACKED APP, nothing stubbed - New Debate > Debate settings > Model & providers, Ollama picked (local Ollama)');
    await h.shot('ollama-note-debate_harvard_1280');
    await win.getByRole('button', { name: 'Close settings' }).click();
    await win.getByRole('button', { name: 'Cancel' }).first().click().catch(() => {});

    // 2. New Op-Ed with the family set to Ollama.
    await win.getByRole('button', { name: /^Op-Ed/ }).first().click({ timeout: 20_000 });
    await win.getByRole('button', { name: /New Op-?Ed/ }).first().click({ timeout: 20_000 });
    await win.getByRole('button', { name: /More options/ }).click({ timeout: 20_000 });
    await win.getByRole('button', { name: 'Model', exact: true }).click();
    await win.getByRole('combobox', { name: 'Model family' }).selectOption({ value: 'ollama' });
    await win.waitForTimeout(3500);
    await win.locator('.model-picker-structured-note').scrollIntoViewIfNeeded();
    await h.label('PACKED APP, nothing stubbed - New Op-Ed > More options > Model, Ollama picked (local Ollama)');
    await h.shot('ollama-note-oped_harvard_1280');
    await win.getByRole('button', { name: 'Close settings' }).click();
    await win.getByRole('button', { name: 'Cancel' }).first().click().catch(() => {});
    h.note('notes done');

    // 3. A debate stopped by a model that returns prose: the mock server, model prose-model:7b.
    await setServer('http://127.0.0.1:11512');
    await win.getByRole('button', { name: 'Rosetta Stone' }).first().click().catch(() => {});
    await win.locator('#home-hero-topic').fill('Should labs self-regulate or face binding rules?');
    await win.getByRole('button', { name: 'Start the debate' }).click();
    await win.getByRole('button', { name: /Advanced settings/ }).click({ timeout: 30_000 });
    await win.getByRole('button', { name: 'Model & providers' }).click();
    await win.getByRole('combobox', { name: 'Model family' }).selectOption({ value: 'ollama' });
    await win.getByRole('option', { name: /prose-model/ }).waitFor({ state: 'attached', timeout: 20_000 });
    await win.getByRole('combobox', { name: 'Model', exact: true }).selectOption({ label: 'prose-model:7b · 7B' });
    await win.getByRole('button', { name: 'Apply' }).click();
    await win.getByRole('button', { name: /Start debate/ }).click();
    // A Gemini key prompt can appear over the new debate on a fresh profile; dismiss it (once) and carry on.
    const later = win.getByRole('button', { name: /I'll do this later/ });
    const begin = win.getByRole('button', { name: 'Begin Debate' });
    await Promise.race([later.waitFor({ timeout: 20_000 }), begin.waitFor({ timeout: 20_000 })]).catch(() => {});
    if (await later.isVisible().catch(() => false)) await later.click();
    await win.getByRole('button', { name: 'Begin Debate' }).click({ timeout: 60_000 });
    await win.getByText(/Debate stopped:/).first().waitFor({ timeout: 180_000 });
    await h.label('PACKED APP, nothing stubbed - a debate stopped by a model that answers in prose (mock Ollama on 127.0.0.1:11512)');
    await h.shot('ollama-debate-stopped_harvard_1280');
  } finally {
    mock.close();
  }
}
