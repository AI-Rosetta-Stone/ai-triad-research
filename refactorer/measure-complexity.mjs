// Manual McCabe cyclomatic complexity calculator
// CC = E - N + 2P for control flow graph, or count decision points + 1
// Decision points: if, for, while, case, &&, ||, ?, !, &&, ||, ternary, catch

import fs from 'fs';

function countDecisionPoints(code) {
  let points = 0;
  
  // Remove strings and comments to avoid false positives
  let cleaned = code
    // Remove single-line comments
    .replace(/\/\/.*$/gm, '')
    // Remove multi-line comments
    .replace(/\/\*[\s\S]*?\*\//g, '')
    // Remove string literals (basic)
    .replace(/'[^']*'/g, '""')
    .replace(/"[^"]*"/g, '""');
  
  // Count decision points
  const patterns = [
    /\bif\s*\(/g,           // if statements
    /\bfor\s*\(/g,          // for loops
    /\bwhile\s*\(/g,        // while loops
    /\bcase\s+/g,           // case statements
    /\?\s*/g,               // ternary operator
    /&&/g,                  // logical AND
    /\|\|/g,                // logical OR
    /\bcatch\s*\(/g,        // catch blocks
    /\breturn\s*false\b/g,  // early returns (count as paths)
  ];
  
  patterns.forEach(pattern => {
    const matches = cleaned.match(pattern);
    if (matches) {
      points += matches.length;
    }
  });
  
  return points;
}

// Read the file
const filePath = 'C:/Users/jsnov/repos/ai-triad-research/taxonomy-editor/src/server/routes/inquiry.ts';
const content = fs.readFileSync(filePath, 'utf8');

// Extract individual functions
const functionRegex = /(?:export\s+)?function\s+(\w+)\s*([^)]*\))\s*\{/g;
const arrowFunctionRegex = /(\w+)\s*=\s*(?:async\s+)?\([^)]*\)\s*=>/g;
const handlerRegex = /get\('\/api\/inquiry\/:jobId',\s*(async\s+)?\([^)]*\)\s*=>/g;

console.log('McCabe Cyclomatic Complexity Analysis for inquiry.ts\n');
console.log('=' .repeat(70));

// Find the GET /api/inquiry/:jobId handler
const lines = content.split('\n');
let inHandler = false;
let handlerLines = [];
let braceCount = 0;
let startLine = 0;

for (let i = 0; i < lines.length; i++) {
  if (lines[i].includes("get('/api/inquiry/:jobId'")) {
    startLine = i + 1;
    inHandler = true;
    handlerLines.push(lines[i]);
    braceCount += (lines[i].match(/{/g) || []).length;
    braceCount -= (lines[i].match(/}/g) || []).length;
    
    // Continue until we find the closing brace
    for (let j = i + 1; j < lines.length && braceCount !== 0 && j < i + 100; j++) {
      handlerLines.push(lines[j]);
      braceCount += (lines[j].match(/{/g) || []).length;
      braceCount -= (lines[j].match(/}/g) || []).length;
    }
    break;
  }
}

if (inHandler) {
  const handlerCode = handlerLines.join('\n');
  const cc = countDecisionPoints(handlerCode) + 1;
  
  console.log('\nGET /api/inquiry/:jobId handler:');
  console.log('-'.repeat(70));
  console.log(`Line range: ${startLine} - ${startLine + handlerLines.length - 1}`);
  console.log(`Decision points: ${countDecisionPoints(handlerCode)}`);
  console.log(`McCabe Cyclomatic Complexity (CC = decisions + 1): ${cc}`);
  console.log(`Max allowed: 15`);
  console.log(`Status: ${cc <= 15 ? 'PASS' : 'FAIL'}`);
  
  // Print the handler code
  console.log('\nHandler code:');
  console.log('-'.repeat(70));
  handlerLines.forEach((line, i) => {
    console.log(`${startLine + i}: ${line}`);
  });
  
  // Count decision points in detail
  console.log('\nDecision points breakdown:');
  console.log('-'.repeat(70));
  const handlerText = handlerLines.join('\n');
  const checks = [
    { name: 'if statements', count: (handlerText.match(/\bif\s*\(/g) || []).length },
    { name: 'ternary operators', count: (handlerText.match(/\?/g) || []).length },
    { name: 'catch blocks', count: (handlerText.match(/\bcatch\s*\(/g) || []).length },
  ];
  checks.forEach(c => console.log(`  ${c.name}: ${c.count}`));
  console.log(`Total decisions: ${checks.reduce((sum, c) => sum + c.count, 0)}`);
  console.log(`CC = ${checks.reduce((sum, c) => sum + c.count, 0)} + 1 = ${cc}`);
}
