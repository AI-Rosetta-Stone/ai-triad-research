// t/3857: the start check's scenario for capture.mjs. The app has started when its window shows its own text and controls.
export default async function start(h) {
  const { win } = h; const errors = [];
  win.on('pageerror', (e) => errors.push(String(e).slice(0, 200)));
  await win.waitForFunction(() => document.body && document.body.innerText.length > 300, null, { timeout: 60000 });
  await win.waitForTimeout(5000);
  const seen = await win.evaluate(() => ({ title: document.title, chars: document.body.innerText.length, buttons: document.querySelectorAll('button').length }));
  await h.shot('main-window');
  h.note('RESULT ' + JSON.stringify({ ...seen, pageErrors: errors }));
  if (!seen.buttons) throw new Error('the window shows no controls');
  if (errors.length) throw new Error(`the page reported ${errors.length} error(s): ${errors[0]}`);
}
