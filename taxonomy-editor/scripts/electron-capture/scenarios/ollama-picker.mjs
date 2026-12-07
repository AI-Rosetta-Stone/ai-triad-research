// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1514 scenario: the Ollama server row with Test (Settings > API Keys) and the model picker's loaded state (New Chat dialog), against an
// Ollama that runs on this machine at the default address. Nothing is stubbed. The throwaway profile starts with no saved server URL.
export default async function ollamaPicker(h) {
  const { win } = h;
  await win.waitForTimeout(8000); // first load: taxonomy and models
  await h.setTheme('harvard');

  // Settings > AI: pick the Ollama provider, which shows the default-model row, then API Keys for the server row.
  await win.getByRole('button', { name: 'Settings' }).click({ timeout: 30_000 });
  await win.locator('.settings-dialog select.settings-select').first().selectOption({ value: 'ollama' });
  await win.waitForTimeout(2500);
  await h.label('PACKED APP, nothing stubbed - Settings > AI, provider Ollama (local server)');
  await h.shot('ollama-settings-ai_harvard_1280');
  await win.getByRole('tab', { name: 'API Keys' }).click();
  await win.getByRole('button', { name: 'Test', exact: true }).click();
  await win.getByText(/Connected|Can't reach|doesn't look like/).first().waitFor({ timeout: 30_000 });
  await h.label('PACKED APP, nothing stubbed - Settings > API Keys, Ollama server row after Test (local server)');
  await h.shot('ollama-settings-test_harvard_1280');
  await win.getByRole('button', { name: 'Close', exact: true }).click();

  // New Chat dialog: the shared ModelPicker with the Ollama family selected.
  await win.getByRole('button', { name: /^Chat/ }).first().click({ timeout: 20_000 });
  await win.getByRole('button', { name: /New Chat/ }).first().click({ timeout: 20_000 });
  await win.getByRole('combobox', { name: 'Model family' }).selectOption({ value: 'ollama' });
  const model = win.getByRole('combobox', { name: 'Model', exact: true });
  await model.waitFor();
  await win.waitForTimeout(3000);
  await model.scrollIntoViewIfNeeded();
  h.note('Model options: ' + (await model.locator('option').allTextContents()).join(' | '));
  await h.label('PACKED APP, nothing stubbed - New Chat, Ollama family, picker loaded (local server)');
  await h.shot('ollama-picker-loaded_harvard_1280');
}
