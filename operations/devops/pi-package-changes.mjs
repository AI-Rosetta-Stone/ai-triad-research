// t/3857: what a move brings to the installed packages, and whether installing it needs the Tech Lead's go (terms: t/3857#2, plan #4).
// PURE: texts in, findings out. Everything it cannot read or explain needs a go. No imports: the tool sets node_modules aside, so it uses none.
import { createHash } from 'node:crypto';

/** The block-YAML subset pnpm writes: maps by indentation, `- ` lists, `{}`/`[]` flow values, quoted keys and strings. Anything else throws. */
export function parseYaml(text) {
  const lines = String(text).replace(/\r/g, '').split('\n').map((raw) => ({ indent: raw.length - raw.trimStart().length, body: raw.trim() })).filter((l) => l.body && !l.body.startsWith('#'));
  let i = 0;
  const unquote = (s) => {
    if (s.startsWith("'")) { if (!s.endsWith("'") || s.length < 2) throw new Error(`unreadable string: ${s}`); return s.slice(1, -1).replace(/''/g, "'"); }
    if (s.startsWith('"')) return JSON.parse(s);
    return s;
  };
  const splitFlow = (s) => {
    const parts = []; let depth = 0; let quote = ''; let last = 0;
    for (let k = 0; k < s.length; k += 1) {
      const c = s[k];
      if (quote) { if (c === quote) quote = ''; } else if (c === "'" || c === '"') quote = c; else if ('{['.includes(c)) depth += 1; else if ('}]'.includes(c)) depth -= 1; else if (c === ',' && !depth) { parts.push(s.slice(last, k)); last = k + 1; }
    }
    parts.push(s.slice(last));
    return parts.map((p) => p.trim()).filter(Boolean);
  };
  const splitKey = (s) => {
    const m = /^('(?:[^']|'')*'|"(?:[^"\\]|\\.)*"|[^'"{[][^]*?):(?:\s+([^]*))?$/.exec(s);
    if (!m) throw new Error(`unreadable line: ${s}`);
    return [unquote(m[1]), (m[2] ?? '').replace(/\s+#.*$/, '').trim()];
  };
  const value = (s) => {
    if (s.startsWith('{') && s.endsWith('}')) return Object.fromEntries(splitFlow(s.slice(1, -1)).map((p) => { const [k, v] = splitKey(p); return [k, value(v)]; }));
    if (s.startsWith('[') && s.endsWith(']')) return splitFlow(s.slice(1, -1)).map(value);
    if (/^[|>&*!{[]/.test(s)) throw new Error(`unreadable value: ${s}`);
    return unquote(s);
  };
  const block = (indent) => {
    if (lines[i].body.startsWith('- ')) {
      const list = [];
      while (i < lines.length && lines[i].indent === indent && lines[i].body.startsWith('- ')) { list.push(value(lines[i].body.slice(2).trim())); i += 1; }
      return list;
    }
    const map = {};
    while (i < lines.length && lines[i].indent === indent) {
      const [key, rest] = splitKey(lines[i].body);
      if (Object.hasOwn(map, key)) throw new Error(`key twice: ${key}`);
      i += 1;
      if (rest) map[key] = value(rest);
      else if (i < lines.length && (lines[i].indent > indent)) map[key] = block(lines[i].indent);
      else map[key] = null;
    }
    if (i < lines.length && lines[i].indent > indent) throw new Error(`unexpected indent at: ${lines[i].body}`);
    return map;
  };
  if (!lines.length) return {};
  const out = block(lines[0].indent);
  if (i < lines.length) throw new Error(`unread from: ${lines[i].body}`);
  return out;
}

const nameOf = (key) => key.slice(0, key.indexOf('@', 1));
const versionOf = (key) => key.slice(key.indexOf('@', 1) + 1);
const semver = (v) => { const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(v); return m ? m.slice(1).map(Number) : null; };
const later = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** The snapshot keys reachable from any importer's runtime (`dependencies`, `optionalDependencies`) and, separately, from any dependency. */
function closure(lock, fields) {
  const seen = new Set(); const queue = [];
  const ref = (name, version) => {
    if (typeof version !== 'string') throw new Error(`no version for ${name}`);
    if (version.startsWith('link:') || version.startsWith('file:') || version.startsWith('workspace:')) return;
    const key = Object.hasOwn(lock.snapshots, `${name}@${version}`) ? `${name}@${version}` : version;   // an alias is written as the full key
    if (!Object.hasOwn(lock.snapshots, key)) throw new Error(`no snapshot for ${name}@${version}`);
    if (!seen.has(key)) { seen.add(key); queue.push(key); }
  };
  for (const importer of Object.values(lock.importers)) for (const f of fields) for (const [n, d] of Object.entries(importer?.[f] ?? {})) ref(n, d?.version);
  while (queue.length) {
    const snap = lock.snapshots[queue.pop()] ?? {};
    for (const f of ['dependencies', 'optionalDependencies']) for (const [n, v] of Object.entries(snap[f] ?? {})) ref(n, v);
  }
  return new Set([...seen].map((k) => k.replace(/\(.*$/, '')));
}

const DEP_FIELDS = ['dependencies', 'devDependencies', 'optionalDependencies'];
const RUNTIME_FIELDS = ['dependencies', 'optionalDependencies'];
/** Always needs a go, however it is declared. */
export const ALWAYS_NEEDS_GO = Object.freeze(['electron']);

function readLock(text) {
  const lock = parseYaml(text);
  for (const k of ['importers', 'packages', 'snapshots']) if (!lock[k] || typeof lock[k] !== 'object') throw new Error(`the lockfile has no ${k}`);
  if (String(lock.lockfileVersion) !== '9.0') throw new Error(`lockfile version ${lock.lockfileVersion} is not the one this reads (9.0)`);
  return lock;
}

/** Why the two lockfiles (and the two workspace files) need a go; also the changed packages. */
export function lockChanges({ before, after, workspaceBefore, workspaceAfter }) {
  const reasons = []; const need = (r) => { if (!reasons.includes(r)) reasons.push(r); };
  const added = []; const removed = [];
  try {
    const a = readLock(before); const b = readLock(after);
    const wa = parseYaml(workspaceBefore); const wb = parseYaml(workspaceAfter);
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) if (!['importers', 'packages', 'snapshots', 'overrides'].includes(k) && !same(a[k], b[k])) need(`the lockfile's ${k} changed`);
    for (const k of new Set([...Object.keys(wa), ...Object.keys(wb)])) if (k !== 'overrides' && !same(wa[k], wb[k])) need(`pnpm-workspace.yaml's ${k} changed`);
    for (const k of Object.keys(b.packages)) if (!Object.hasOwn(a.packages, k)) added.push(k);
    for (const k of Object.keys(a.packages)) if (!Object.hasOwn(b.packages, k)) removed.push(k);
    for (const k of Object.keys(b.packages)) if (Object.hasOwn(a.packages, k) && !same(a.packages[k], b.packages[k])) need(`${k}: the same version now resolves differently`);
    const builds = new Set([...Object.keys(wa.allowBuilds ?? {}), ...Object.keys(wb.allowBuilds ?? {})]);
    if (wa.dangerouslyAllowAllBuilds || wb.dangerouslyAllowAllBuilds) need('every package may run an install script');
    const runtimeBefore = closure(a, RUNTIME_FIELDS); const runtimeAfter = closure(b, RUNTIME_FIELDS);
    closure(a, DEP_FIELDS); closure(b, DEP_FIELDS);   // a lockfile with a dangling reference is not one this can judge
    const names = new Set([...added, ...removed].map(nameOf));
    for (const key of added) {
      const name = nameOf(key); const v = semver(versionOf(key));
      const olds = Object.keys(a.packages).filter((k) => nameOf(k) === name);
      if (!olds.length) { need(`${key}: a new package`); continue; }
      const ok = v && olds.some((o) => { const p = semver(versionOf(o)); return p && p[0] === v[0] && (v[0] > 0 || p[1] === v[1]) && later(v, p) > 0 && (v[0] > 0 || v[1] > 0 || v[2] === p[2]); });
      if (!ok) need(`${key}: not a patch or minor update of an installed version (${olds.map(versionOf).join(', ')})`);
      if (runtimeAfter.has(key)) need(`${key}: used by the running app`);
    }
    for (const key of removed) if (runtimeBefore.has(key)) need(`${key}: removed, and the running app used it`);
    for (const key of runtimeAfter) if (!runtimeBefore.has(key) && !added.includes(key)) need(`${key}: now used by the running app`);
    for (const key of runtimeBefore) if (!runtimeAfter.has(key) && !removed.includes(key)) need(`${key}: no longer used by the running app`);
    for (const key of [...added, ...removed]) {
      const name = nameOf(key); const meta = b.packages[key] ?? a.packages[key] ?? {};
      if (ALWAYS_NEEDS_GO.includes(name)) need(`${key}: Electron`);
      if (builds.has(name)) need(`${key}: may run a script at install`);
      if (meta.cpu || meta.os || meta.libc) need(`${key}: a native (platform) package`);
    }
    for (const [dir, imp] of Object.entries(b.importers)) {
      const had = new Set(DEP_FIELDS.flatMap((f) => Object.keys(a.importers[dir]?.[f] ?? {})));
      for (const n of DEP_FIELDS.flatMap((f) => Object.keys(imp?.[f] ?? {}))) if (!had.has(n)) need(`${dir}: ${n} is a new dependency`);
    }
    for (const dir of new Set([...Object.keys(a.importers), ...Object.keys(b.importers)])) if (!a.importers[dir] || !b.importers[dir]) need(`${dir}: a workspace folder was added or removed`);
    for (const [label, x, y] of [['lockfile', a.overrides ?? {}, b.overrides ?? {}], ['pnpm-workspace.yaml', wa.overrides ?? {}, wb.overrides ?? {}]]) {
      for (const sel of new Set([...Object.keys(x), ...Object.keys(y)])) {
        if (same(x[sel], y[sel])) continue;
        const name = sel.indexOf('@', 1) > 0 ? sel.slice(0, sel.indexOf('@', 1)) : sel;
        if (!names.has(name)) need(`override ${sel} changed in the ${label}, and no ${name} version changed with it`);
      }
    }
  } catch (err) { need(`the lockfiles could not be read: ${err.message}`); }
  return { added: added.sort(), removed: removed.sort(), reasons };
}

/** Why one changed package.json needs a go: anything but its dependency lists (judged by the lockfile), its version, and scripts an install does not run. */
export function manifestReasons(file, before, after, onlyScriptLinesChanged) {
  if (before === null || after === null) return [`${file}: added or removed`];
  try {
    const strip = (t) => { const p = JSON.parse(t); for (const k of [...DEP_FIELDS, 'version']) delete p[k]; return JSON.stringify(p); };
    return onlyScriptLinesChanged(strip(before), strip(after)) ? [] : [`${file}: something besides dependencies changed`];
  } catch (err) { return [`${file}: could not be read (${err.message})`]; }
}

// Lockfiles the local install does not read (Docker builds use them).
export const STANDALONE_LOCKS = Object.freeze(['taxonomy-editor/pnpm-lock.yaml', 'lib/debate/pnpm-lock.yaml']);

/**
 * The whole change between two commits. `files`: the changed package files; `read(side, file)`: its text at 'before' or 'after', null if absent.
 * Returns { files, added, removed, goReasons, fingerprint }. The fingerprint names exactly these package files and contents, so a go cannot carry over to others.
 */
export function packageChanges({ files, read, onlyScriptLinesChanged }) {
  const sorted = [...files].sort();
  const goReasons = [];
  for (const f of sorted) {
    if (/(^|\/)package\.json$/.test(f)) goReasons.push(...manifestReasons(f, read('before', f), read('after', f), onlyScriptLinesChanged));
    else if (!['pnpm-lock.yaml', 'pnpm-workspace.yaml', ...STANDALONE_LOCKS].includes(f)) goReasons.push(`${f}: a package file this does not judge`);
  }
  let lock = { added: [], removed: [], reasons: [] };
  if (sorted.length) lock = lockChanges({ before: read('before', 'pnpm-lock.yaml'), after: read('after', 'pnpm-lock.yaml'), workspaceBefore: read('before', 'pnpm-workspace.yaml'), workspaceAfter: read('after', 'pnpm-workspace.yaml') });
  goReasons.push(...lock.reasons);
  const hash = createHash('sha256');
  for (const f of sorted) hash.update(`${f}\0${read('before', f) ?? ''}\0${read('after', f) ?? ''}\0`);
  return { files: sorted, added: lock.added, removed: lock.removed, goReasons, fingerprint: hash.digest('hex').slice(0, 12) };
}
