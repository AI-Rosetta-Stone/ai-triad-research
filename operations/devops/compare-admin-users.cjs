'use strict';

const { spawnSync } = require('node:child_process');
const vm = require('node:vm');
const ts = require('typescript');

const baseline = '9f33cf9eaf1c0118b7b7dc1e97a9d6063f91b20a';
const candidate = '964e9511ea4440d729f652645457f7a3fe246f03';
const revision = 'taxonomy-editor--deploy-3e7d227-64239';
const image = 'ghcr.io/ai-rosetta-stone/taxonomy-editor@sha256:171581891dec4707fe33e4d7ee8ac836fe21f99a772780ec483e1f5a3256e2c6';
const matcher = 'taxonomy-editor/src/server/community/communityAdmin.ts';
const identity = 'lib/allowlist/identity.ts';
const ownFile = 'operations/devops/compare-admin-users.cjs';
const metaQuery = '{revision:name,active:properties.active,weight:properties.trafficWeight,containers:properties.template.containers[].{name:name,image:image,command:command,args:args}}';
const envQuery = "properties.template.containers[].env[] | [?name=='ADMIN_USERS']";

function fail() { throw new Error('REFUSED'); }
function command(file, args) {
  const result = spawnSync(file, args, { encoding: 'utf8', windowsHide: true, maxBuffer: 8 * 1024 * 1024 });
  if (result.error || result.status !== 0 || result.signal) fail();
  return result.stdout;
}
function runAz(query, invoke = command) {
  if (![metaQuery, envQuery].includes(query)) fail();
  const escaped = query.replace(/'/g, "''");
  const script = `$ErrorActionPreference = 'Stop'; $out = & az containerapp revision show --name taxonomy-editor --resource-group ai-triad --revision ${revision} --query '${escaped}' --output json 2>$null; if ($LASTEXITCODE -ne 0) { exit 1 }; $out`;
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  return invoke('pwsh', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded]);
}
function parse(text) {
  try { return JSON.parse(text); } catch { fail(); }
}
function verifyRevision(text) {
  const value = parse(text);
  if (value.revision !== revision || value.active !== true || value.weight !== 100 || !Array.isArray(value.containers) || value.containers.length !== 1) fail();
  const c = value.containers[0];
  if (c.name !== 'taxonomy-editor' || c.image !== image || (c.command != null && (!Array.isArray(c.command) || c.command.length !== 0)) || (c.args != null && (!Array.isArray(c.args) || c.args.length !== 0))) fail();
}
function readConfig(text) {
  const entries = parse(text);
  if (!Array.isArray(entries) || entries.length !== 1 || entries[0].name !== 'ADMIN_USERS') fail();
  const entry = entries[0];
  if (entry.secretRef != null || typeof entry.value !== 'string' || !entry.value.trim() || /[\r\n]/.test(entry.value)) fail();
  return entry.value;
}
function compile(source, requireMock, state) {
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const exports = {};
  const module = { exports };
  vm.runInNewContext(js, { exports, module, require: requireMock, process: { env: state } }, { timeout: 1000 });
  return module.exports;
}
function loadMatcher(rev, show) {
  const env = Object.create(null);
  const warnings = [];
  const logger = { log: { security: { warn(...args) { warnings.push(args); } } } };
  const context = { getStableId() {}, getStorageUserId() {} };
  const requireMock = (specifier) => {
    if (specifier.endsWith('security/userContext.js')) return context;
    if (specifier.endsWith('logger.js')) return logger;
    if (specifier.endsWith('allowlist/identity.js')) return compile(show(rev, identity), () => fail(), env);
    return fail();
  };
  return { api: compile(show(rev, matcher), requireMock, env), env, warnings };
}
function compare(config, show) {
  if (typeof config !== 'string' || !config.trim() || /[\r\n]/.test(config)) fail();
  const before = loadMatcher(baseline, show);
  const after = loadMatcher(candidate, show);
  before.env.ADMIN_USERS = config;
  after.env.ADMIN_USERS = config;
  const a = Array.from(before.api.getAdminUsers());
  const b = Array.from(after.api.getAdminUsers());
  if (a.length !== b.length || a.some((entry, i) => entry !== b[i])) fail();
  let matched = 0, lost = 0, gained = 0;
  for (const entry of a) {
    const oldMatch = before.api.isAdminStableId(entry);
    const newMatch = after.api.isAdminStableId(entry);
    if (oldMatch && newMatch) matched++;
    else if (oldMatch) lost++;
    else if (newMatch) gained++;
  }
  before.api.validateAdminEntries();
  after.api.validateAdminEntries();
  if (JSON.stringify(before.warnings) !== JSON.stringify(after.warnings)) fail();
  const raw = config.split(',').filter((s) => s.trim());
  if (raw.length !== a.length) fail();
  return { entries: a.length, matched, lost, gained, bare: a.filter((s) => !s.includes(':')).length, whitespace: raw.filter((s) => /\s/.test(s)).length };
}
function run(io) {
  io.verifyCheckout();
  io.verifyCandidate();
  verifyRevision(io.az(metaQuery));
  const config = readConfig(io.az(envQuery));
  const counts = compare(config, io.show);
  verifyRevision(io.az(metaQuery));
  io.verifyCandidate();
  return counts;
}
function liveIO() {
  const git = (...args) => command('git', args);
  return {
    az: runAz,
    show: (rev, file) => git('show', `${rev}:${file}`),
    verifyCheckout() {
      const head = git('rev-parse', 'HEAD').trim();
      if (!/^[0-9a-f]{40}$/.test(head) || git('status', '--porcelain', '--', ownFile).trim()) fail();
      if (git('show', `${head}:${ownFile}`) !== require('node:fs').readFileSync(ownFile, 'utf8')) fail();
    },
    verifyCandidate() {
      const data = parse(command('gh', ['pr', 'view', '7955', '--repo', 'AI-Rosetta-Stone/ai-triad-research', '--json', 'headRefOid,isDraft,state,labels,autoMergeRequest']));
      if (data.headRefOid !== candidate || !data.isDraft || data.state !== 'OPEN' || data.autoMergeRequest || !data.labels.some((l) => l.name === 'no-auto-enqueue')) fail();
    },
  };
}
if (require.main === module) {
  try {
    const counts = run(liveIO());
    for (const [label, value] of Object.entries(counts)) process.stdout.write(`${label}: ${value}\n`);
  } catch {
    process.stderr.write('REFUSED\n');
    process.exitCode = 1;
  }
}
module.exports = { compare, run, runAz, liveIO, metaQuery, envQuery };
