// t/3857: loads packages through their links, and the native modules under Electron's own Node. Usage: node pi-package-smoke.cjs <checkout>
const path = require('node:path');
const { createRequire } = require('node:module');
const { execFileSync } = require('node:child_process');

const app = path.join(process.argv[2], 'taxonomy-editor');
const req = createRequire(path.join(app, 'package.json'));
const manifest = req(path.join(app, 'package.json'));
const declared = { ...manifest.devDependencies, ...manifest.dependencies };
for (const m of ['ws', 'zustand', 'react', 'jszip', 'ajv']) if (declared[m]) req(m);
if (declared.vite) req('vite/package.json');
const native = Object.keys(manifest.dependencies ?? {}).filter((d) => /pty|keytar|sqlite|onnx|canvas|sharp|argon/.test(d));
const electron = req('electron');
for (const d of native) {
  execFileSync(electron, ['-e', `require(${JSON.stringify(req.resolve(d))})`], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, timeout: 60000, stdio: 'inherit' });
}
console.log(`loaded; native modules under Electron: ${native.join(', ') || 'none'}`);
