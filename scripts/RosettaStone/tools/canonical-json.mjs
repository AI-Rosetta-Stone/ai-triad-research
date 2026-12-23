#!/usr/bin/env node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// The canonical text of a pack's camp and situations files (t/2075 step 4; PA t/2075#31): JSON.stringify(o, null, 2) + "\n",
// UTF-8, no BOM, LF. It is Node and not ConvertTo-Json because PowerShell cannot match JavaScript's number formatting.
//
//   node canonical-json.mjs --in <json file> --out <file to write the canonical text to>
//
// The text goes back to PowerShell through --out, never through standard output (which the console encoding would decode).
// It writes no pack file: the caller writes the text through Write-RSPackTextFile. scripts/json-canonical.mjs states the same
// bytes for the AI corpus; tests/RosettaStone.CampDocument.Tests.ps1 holds the two equal.
// Exit codes: 0 written, 2 usage, 5 unreadable or invalid input, 6 write failed.

import fs from 'node:fs';

function fail(code, message) {
  process.stderr.write(`canonical-json: ${message}\n`);
  process.exit(code);
}

const args = {};
for (let i = 2; i < process.argv.length; i += 2) {
  const key = process.argv[i];
  const value = process.argv[i + 1];
  if (!key?.startsWith('--') || value === undefined) fail(2, 'usage: --in <json file> --out <text file>');
  args[key.slice(2)] = value;
}
if (!args.in || !args.out) fail(2, 'usage: --in <json file> --out <text file>');

let obj;
try {
  obj = JSON.parse(fs.readFileSync(args.in, 'utf8').replace(/^﻿/, ''));
} catch (err) {
  fail(5, `cannot parse ${args.in}: ${err.message}`);
}

try {
  fs.writeFileSync(args.out, JSON.stringify(obj, null, 2) + '\n', { encoding: 'utf8' });
} catch (err) {
  fail(6, `cannot write ${args.out}: ${err.message}`);
}
