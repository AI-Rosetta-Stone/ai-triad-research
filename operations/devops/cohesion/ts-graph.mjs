// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1133: the TypeScript/TSX pass. One AST per file (measure.mjs's own parser, so symbols and complexity share a parser) gives the
// top-level symbols with their extents, what each symbol references, the imports, and the exports and re-exports. buildGraph then
// resolves every imported name THROUGH barrels to the file that defines it (spec: "barrels hide coupling").

const SKIP_KEYS = new Set(['parent', 'loc', 'range', 'tokens', 'comments']);
const nameOfKey = (n) => n?.name ?? (n?.value === undefined ? null : String(n.value));

/** Names bound by a destructuring pattern, in order. */
function patternNames(p, out = []) {
  if (!p) return out;
  if (p.type === 'Identifier') out.push(p.name);
  else if (p.type === 'ObjectPattern') for (const x of p.properties) patternNames(x.type === 'RestElement' ? x.argument : x.value, out);
  else if (p.type === 'ArrayPattern') for (const x of p.elements) patternNames(x, out);
  else if (p.type === 'RestElement') patternNames(p.argument, out);
  else if (p.type === 'AssignmentPattern') patternNames(p.left, out);
  return out;
}

/** The identifier names (and `ns.member` for the given namespace locals) a subtree references. Property keys and member names are not references. */
export function collectRefs(root, nsLocals) {
  const refs = new Set();
  const walk = (n, parent) => {
    if (Array.isArray(n)) { for (const c of n) walk(c, parent); return; }
    if (!n || typeof n.type !== 'string') return;
    switch (n.type) {
      case 'Identifier':
        if (parent) {
          if (parent.type === 'MemberExpression' && parent.property === n && !parent.computed) return;
          if (['Property', 'MethodDefinition', 'PropertyDefinition', 'TSPropertySignature', 'TSMethodSignature', 'AccessorProperty'].includes(parent.type) && parent.key === n && !parent.computed && !(parent.type === 'Property' && parent.shorthand)) return;
          if (parent.type === 'TSQualifiedName' && parent.right === n) return;
          if (parent.type === 'LabeledStatement' || parent.type === 'BreakStatement' || parent.type === 'ContinueStatement') return;
        }
        refs.add(n.name);
        return;
      case 'JSXIdentifier':
        if (/^[A-Z]/.test(n.name)) refs.add(n.name);
        return;
      case 'MemberExpression':
        if (n.object.type === 'Identifier' && nsLocals.has(n.object.name) && !n.computed && n.property.type === 'Identifier') refs.add(`${n.object.name}.${n.property.name}`);
        break;
      case 'TSQualifiedName':
        if (n.left.type === 'Identifier' && nsLocals.has(n.left.name)) refs.add(`${n.left.name}.${n.right.name}`);
        break;
      default:
    }
    for (const k of Object.keys(n)) if (!SKIP_KEYS.has(k)) walk(n[k], n);
  };
  walk(root, null);
  return refs;
}

/** [{ name, node, loc }] a top-level declaration introduces. `outer` is the statement (with `export`), used for the extent. */
function declared(stmt) {
  const isDefault = stmt.type === 'ExportDefaultDeclaration';
  const inner = (stmt.type === 'ExportNamedDeclaration' || isDefault) && stmt.declaration ? stmt.declaration : stmt;
  switch (inner.type) {
    case 'FunctionDeclaration': case 'TSDeclareFunction': case 'ClassDeclaration': case 'TSInterfaceDeclaration':
    case 'TSTypeAliasDeclaration': case 'TSEnumDeclaration': case 'TSModuleDeclaration': case 'TSAbstractClassDeclaration': {
      const name = nameOfKey(inner.id) ?? (isDefault ? 'default' : null);
      return name ? [{ name, node: stmt, loc: stmt.loc }] : [];
    }
    case 'VariableDeclaration': {
      const many = inner.declarations.length > 1;
      return inner.declarations.map((d) => ({ name: patternNames(d.id).join('+') || '<pattern>', node: d, loc: many ? d.loc : stmt.loc }));
    }
    default:
      if (isDefault) return [{ name: 'default', node: stmt, loc: stmt.loc }];
      return [];
  }
}

/** Extends an extent upward over the comment block directly above it (JSDoc belongs to the symbol below it). */
function withLeadingComments(start, ast, lines) {
  const byEnd = new Map();
  for (const c of ast.comments ?? []) if (lines[c.loc.start.line - 1].slice(0, c.loc.start.column).trim() === '') byEnd.set(c.loc.end.line, c.loc.start.line);
  let s = start;
  while (byEnd.has(s - 1)) s = byEnd.get(s - 1);
  return s;
}

const FN_VALUE = new Set(['FunctionExpression', 'ArrowFunctionExpression', 'TSEmptyBodyFunctionExpression']);
const CLASS_TYPES = new Set(['ClassDeclaration', 'TSAbstractClassDeclaration']);
const isFnMember = (m) => !m.computed && nameOfKey(m.key) !== null
  && (m.type === 'MethodDefinition' || m.type === 'TSAbstractMethodDefinition' || (m.type === 'PropertyDefinition' && FN_VALUE.has(m.value?.type)));

/**
 * B3 (t/1133 review). A top-level class is NOT one symbol: every method, and every property whose value is a function, is its own symbol
 * `Class.member` (so a file that is one big class can still be split-nominated and its history maps to the method that changed). What is left of
 * the class (the header, fields, static blocks, anything that is not a function member) is ONE residual symbol named `Class`: it is placed by
 * the same rules as any other symbol and is the part a proposal keeps in the original file. Extents never overlap: the residual is the
 * class range minus the member ranges, emitted as one extent per gap (all named `Class`).
 * Returns [{ name, startLine, endLine, nodes }] or null when `stmt` is not a class declaration.
 */
function classEntries(stmt, ast, lines) {
  const isDefault = stmt.type === 'ExportDefaultDeclaration';
  const inner = (stmt.type === 'ExportNamedDeclaration' || isDefault) && stmt.declaration ? stmt.declaration : stmt;
  if (!CLASS_TYPES.has(inner.type)) return null;
  const cname = nameOfKey(inner.id) ?? (isDefault ? 'default' : null);
  if (!cname) return null;
  const members = inner.body.body.filter(isFnMember);
  const memberSet = new Set(members);
  const spans = members.map((m) => ({
    name: `${cname}.${nameOfKey(m.key)}`, node: m,
    startLine: withLeadingComments(Math.min(m.loc.start.line, ...(m.decorators ?? []).map((d) => d.loc.start.line)), ast, lines), endLine: m.loc.end.line,
  })).sort((a, b) => a.startLine - b.startLine);
  const shellNodes = [inner.superClass, ...(inner.decorators ?? []), ...(inner.implements ?? []), ...inner.body.body.filter((m) => !memberSet.has(m))].filter(Boolean);
  const out = []; let cur = withLeadingComments(stmt.loc.start.line, ast, lines); const end = stmt.loc.end.line;
  for (const s of spans) {
    if (s.startLine > cur) out.push({ name: cname, startLine: cur, endLine: s.startLine - 1, nodes: shellNodes });
    out.push({ name: s.name, startLine: s.startLine, endLine: s.endLine, nodes: [s.node], member: true });
    cur = Math.max(cur, s.endLine + 1);
  }
  if (cur <= end) out.push({ name: cname, startLine: cur, endLine: end, nodes: shellNodes });
  out.cname = cname; out.memberNames = new Set(spans.map((s) => nameOfKey(s.node.key)));
  return out;
}

/** `Class.x` for every `this.x` or `Class.x` (static) in the subtree where x is a member of the class: that is how methods call each other. */
function memberRefs(root, cname, memberNames) {
  const refs = new Set();
  const walk = (n) => {
    if (Array.isArray(n)) { for (const c of n) walk(c); return; }
    if (!n || typeof n.type !== 'string') return;
    if (n.type === 'MemberExpression' && !n.computed && n.property?.type === 'Identifier' && memberNames.has(n.property.name)
      && (n.object.type === 'ThisExpression' || (n.object.type === 'Identifier' && n.object.name === cname))) refs.add(`${cname}.${n.property.name}`);
    for (const k of Object.keys(n)) if (!SKIP_KEYS.has(k)) walk(n[k]);
  };
  walk(root);
  return refs;
}

/** Every symbol of a statement: [{ name, startLine, endLine, nodes, cls? }]. A class expands per classEntries; everything else is one entry per declaration. */
function entriesOf(stmt, ast, lines) {
  const cls = classEntries(stmt, ast, lines);
  if (cls) return cls.map((e) => ({ ...e, cls: { cname: cls.cname, memberNames: cls.memberNames } }));
  return declared(stmt).map((d) => ({ name: d.name, startLine: withLeadingComments(d.loc.start.line, ast, lines), endLine: d.loc.end.line, nodes: [d.node] }));
}

/**
 * Symbol extents [{ name, startLine, endLine }] (one per declaration or class member or class residual gap; overloads stay separate).
 * Extractor for git-cochange, so history and the HEAD symbol table use the same names.
 */
export function topLevelExtents(ast, text) {
  const lines = text.split('\n');
  const out = [];
  for (const stmt of ast.body) for (const e of entriesOf(stmt, ast, lines)) out.push({ name: e.name, startLine: e.startLine, endLine: e.endLine });
  return out.sort((a, b) => a.startLine - b.startLine || a.endLine - b.endLine || (a.name < b.name ? -1 : 1));
}

/**
 * One file's facts. { symbols: [{ name, startLine, endLine, lines }] (merged by name), exports: { exportName: localName },
 * reexports: [{ from, star, names: [{ exported, imported }] }], imports: [{ from, bindings: [{ local, imported }] }], symbolRefs: { name: [ref...] } }
 * `imported` is a name, 'default' or '*'.
 */
export function analyzeAst(ast, text) {
  const lines = text.split('\n');
  const imports = []; const reexports = []; const exportsMap = {};
  const nsLocals = new Set();
  for (const s of ast.body) {
    if (s.type === 'ImportDeclaration') {
      const bindings = s.specifiers.map((sp) => {
        if (sp.type === 'ImportNamespaceSpecifier') { nsLocals.add(sp.local.name); return { local: sp.local.name, imported: '*' }; }
        if (sp.type === 'ImportDefaultSpecifier') return { local: sp.local.name, imported: 'default' };
        return { local: sp.local.name, imported: nameOfKey(sp.imported) };
      });
      imports.push({ from: s.source.value, bindings });
    } else if (s.type === 'ExportAllDeclaration') {
      reexports.push(s.exported ? { from: s.source.value, star: false, names: [{ exported: nameOfKey(s.exported), imported: '*' }] } : { from: s.source.value, star: true, names: [] });
    } else if (s.type === 'ExportNamedDeclaration') {
      if (s.source) reexports.push({ from: s.source.value, star: false, names: s.specifiers.map((sp) => ({ exported: nameOfKey(sp.exported), imported: nameOfKey(sp.local) })) });
      else if (s.declaration) for (const d of declared(s)) exportsMap[d.name] = d.name;
      else for (const sp of s.specifiers) exportsMap[nameOfKey(sp.exported)] = nameOfKey(sp.local);
    } else if (s.type === 'ExportDefaultDeclaration') {
      exportsMap.default = s.declaration.type === 'Identifier' ? s.declaration.name : (declared(s)[0]?.name ?? 'default');
    }
  }
  const extents = []; const refsByName = new Map(); const linesByName = new Map();
  for (const stmt of ast.body) {
    for (const e of entriesOf(stmt, ast, lines)) {
      extents.push({ name: e.name, startLine: e.startLine, endLine: e.endLine });
      linesByName.set(e.name, (linesByName.get(e.name) ?? 0) + (e.endLine - e.startLine + 1));
      const set = refsByName.get(e.name) ?? new Set();
      for (const node of e.nodes) {
        for (const r of collectRefs(node, nsLocals)) set.add(r);
        if (e.cls) for (const r of memberRefs(node, e.cls.cname, e.cls.memberNames)) if (r !== e.name) set.add(r);
      }
      refsByName.set(e.name, set);
    }
  }
  const symbols = [...linesByName].map(([name, n]) => {
    const mine = extents.filter((e) => e.name === name);
    return { name, startLine: Math.min(...mine.map((e) => e.startLine)), endLine: Math.max(...mine.map((e) => e.endLine)), lines: n };
  }).sort((a, b) => a.startLine - b.startLine || (a.name < b.name ? -1 : 1));
  const symbolRefs = Object.fromEntries([...refsByName].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, [...v].sort()]));
  return { symbols, exports: exportsMap, reexports, imports, symbolRefs };
}

/**
 * Resolves names through barrels and builds the reference graph.
 * @param infos Map file -> analyzeAst result (files that parsed)
 * @param resolveModule (fromFile, spec) -> path | { unresolved } | null (scope.resolveModule bound to the file set)
 * @param warn WARN sink (an unresolvable relative import is reported once per file and specifier)
 * @returns { files: Map "from" -> Map "to" -> Set(symbols), symbolEdges: [[fromFile, fromSym, toFile, toSym]], calls: Map file -> [[a, b]],
 *            barrels: Set(files with re-exports and no declarations), importers: Map file -> Set(files) }
 */
export function buildGraph(infos, resolveModule, warn) {
  const modOf = new Map(); // `${file}\0${spec}` -> resolved path
  const resolve = (file, spec) => {
    const k = `${file}\0${spec}`;
    if (modOf.has(k)) return modOf.get(k);
    const r = resolveModule(file, spec);
    if (r && r.unresolved) { warn(`unresolved import "${spec}" in ${file}: the reference is dropped from the graph`); modOf.set(k, null); return null; }
    modOf.set(k, r);
    return r;
  };
  const bindingsOf = new Map(); // file -> Map local -> { file: moduleFile, imported }
  for (const [file, info] of infos) {
    const m = new Map();
    for (const imp of info.imports) {
      const target = resolve(file, imp.from);
      if (target) for (const b of imp.bindings) m.set(b.local, { file: target, imported: b.imported });
    }
    bindingsOf.set(file, m);
  }
  /** The file and symbol that define `exportName` of `file`, following re-exports. null when it cannot be followed. */
  const resolveExport = (file, exportName, seen = new Set()) => {
    const key = `${file}\0${exportName}`;
    if (seen.has(key)) return null;
    seen.add(key);
    const info = infos.get(file);
    if (!info) return { file, symbol: null };
    if (exportName === '*') return { file, symbol: null };
    const local = info.exports[exportName];
    if (local !== undefined) {
      if (info.symbols.some((s) => s.name === local)) return { file, symbol: local };
      const b = bindingsOf.get(file)?.get(local);
      if (b) return b.imported === '*' ? { file: b.file, symbol: null } : resolveExport(b.file, b.imported, seen);
      return { file, symbol: null };
    }
    for (const r of info.reexports) {
      const target = resolve(file, r.from);
      if (!target) continue;
      const n = r.names.find((x) => x.exported === exportName);
      if (n) { const hit = resolveExport(target, n.imported, seen); if (hit) return hit; }
    }
    if (exportName !== 'default') {
      for (const r of info.reexports.filter((x) => x.star)) {
        const target = resolve(file, r.from);
        const hit = target && resolveExport(target, exportName, seen);
        if (hit) return hit;
      }
    }
    return null;
  };

  const files = new Map(); const symbolEdges = []; const calls = new Map(); const importers = new Map();
  const addFileEdge = (from, to, sym) => {
    if (from === to) return;
    if (!files.has(from)) files.set(from, new Map());
    const m = files.get(from);
    if (!m.has(to)) m.set(to, new Set());
    if (sym) m.get(to).add(sym);
    if (!importers.has(to)) importers.set(to, new Set());
    importers.get(to).add(from);
  };
  const barrels = new Set();
  for (const [file, info] of [...infos].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (info.symbols.length === 0 && info.reexports.length > 0) barrels.add(file);
    const local = new Set(info.symbols.map((s) => s.name));
    const binds = bindingsOf.get(file);
    const nsUsed = new Set();
    for (const [sym, refs] of Object.entries(info.symbolRefs)) {
      for (const r of refs) {
        const dot = r.indexOf('.');
        if (dot > 0 && binds.get(r.slice(0, dot))?.imported === '*') {
          nsUsed.add(r.slice(0, dot));
          const b = binds.get(r.slice(0, dot));
          const hit = resolveExport(b.file, r.slice(dot + 1));
          if (hit) { addFileEdge(file, hit.file, hit.symbol); if (hit.symbol) symbolEdges.push([file, sym, hit.file, hit.symbol]); }
        } else if (local.has(r)) {
          if (r !== sym) { if (!calls.has(file)) calls.set(file, new Set()); calls.get(file).add(`${sym}\0${r}`); }
        } else if (binds.has(r) && binds.get(r).imported !== '*') {
          const b = binds.get(r);
          const hit = resolveExport(b.file, b.imported);
          if (hit) { addFileEdge(file, hit.file, hit.symbol); if (hit.symbol) symbolEdges.push([file, sym, hit.file, hit.symbol]); }
        } else if (binds.has(r)) nsUsed.add(r);
      }
    }
    // Imports that no symbol uses (used by top-level code, or only for side effects) still couple the files.
    for (const imp of info.imports) {
      const target = resolve(file, imp.from);
      if (!target) continue;
      if (imp.bindings.length === 0) addFileEdge(file, target, null);
      for (const b of imp.bindings) {
        if (b.imported === '*') { if (!nsUsed.has(b.local)) addFileEdge(file, target, null); continue; }
        const hit = resolveExport(target, b.imported);
        if (hit) addFileEdge(file, hit.file, hit.symbol);
      }
    }
  }
  const callList = new Map([...calls].map(([f, set]) => [f, [...set].map((k) => k.split('\0')).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : 1))]));
  return { files, symbolEdges, calls: callList, barrels, importers };
}
