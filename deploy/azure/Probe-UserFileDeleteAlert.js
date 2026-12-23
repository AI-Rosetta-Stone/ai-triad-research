// t/3009 proof A: inside the STAGING container, write one fake file and delete it with no intent, through the server's own compiled backend and the
// app's identity, so the real delete line reaches the container's log stream and the alert. Touches one blob name. Run by exec (see Invoke-DeleteAlertProbe.ps1).
function probe() {
  const NAME = 'users/t3009-probe/debates/debate-probe-comments.json';
  const APP = 'taxonomy-editor-staging';
  const CONTAINER = 'staging-user-content';
  const env = process.env;
  const say = (text) => process.stdout.write('t3009-probe ' + text + '\n');
  if (env.CONTAINER_APP_NAME !== APP || env.AZURE_USER_CONTENT_CONTAINER !== CONTAINER) {
    say('REFUSED not-staging');
    process.exitCode = 2;
    return;
  }
  if (!env.PROBE_CHILD) {
    // an exec session's own output never reaches Log Analytics: run again with stdout on the main process's stream
    const fd = require('fs').openSync('/proc/1/fd/1', 'a');
    const run = require('child_process').spawnSync(process.execPath, ['-e', '(' + probe.toString() + ')()'],
      { env: { ...env, PROBE_CHILD: '1' }, stdio: ['ignore', fd, 'inherit'], timeout: 60000 });
    say('child exit=' + run.status);
    process.exitCode = run.status === 0 ? 0 : 1;
    return;
  }
  (async () => {
    const mod = await import('/app/dist/server/taxonomy-editor/src/server/storage/azureBlobBackend.js');
    const Backend = mod.AzureBlobBackend || mod.default.AzureBlobBackend;
    const backend = new Backend({ accountUrl: env.AZURE_STORAGE_ACCOUNT_URL, userContentContainer: CONTAINER, communityContainer: env.AZURE_COMMUNITY_CONTAINER });
    if ((await backend.readFile(NAME)) !== null) { say('REFUSED exists'); process.exitCode = 3; return; }
    await backend.writeFile(NAME, '{"probe":"t/3009, fake file, safe to delete"}');
    await backend.deleteFile(NAME);
    say((await backend.readFile(NAME)) === null ? 'done deleted' : 'FAILED still-present');
  })().catch((err) => { say('FAILED ' + (err && err.name)); process.exitCode = 1; });
}
probe();
