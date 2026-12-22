// t/2904 V2: the brief prompts carry the copy-or-omit GROUNDING WEIGHTS paragraph (accepted by Main CL, t/2904#11: invented weights 11.5% vs 31.1%,
// fidelity 98.9%, judge even, parse failures equal; one model family, one judge, thresholds stipulated; not a measure of whole-debate effect).
// Scope as tested (t/2904#12): the debate-turn brief prompts (briefStagePrompt and briefStagePromptV2) only; the 7 opening-statement brief prompts are untouched and keep their pre-D text.
// These are sha256 hashes (LF-normalised) of the 19 brief prompt snapshots (12 debate-turn with that paragraph, 7 opening unchanged). The prompt-parity test ties each renderer to its
// snapshot, so together they pin the brief prompt to the tested text. Before D and since the D revert (t/2853#26) the paragraph asked the model
// for weights "from the taxonomy context"; a later change to a brief prompt must change these hashes on purpose, with the reasoning on t/2904.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { SNAPSHOT_DIR } from './harness.js';

const V2_SHA256: Record<string, string> = {
  'opening/briefOpeningStagePrompt@accelerationist.txt': 'faf9665eb0d41030f628ad5b002cdc981700df0e780efa869c76897f0f551c90',
  'opening/briefOpeningStagePrompt@pack-domain.txt': '79c991c0d524413dc3a58b1fae4044742c8d6e1d3815a99ee53abb2b51e3366c',
  'opening/briefOpeningStagePrompt@safetyist.txt': 'b32a17fd673a1e709bdd1d43cf8363bcc7272177391565e3729d0e40118d1272',
  'opening/briefOpeningStagePrompt@skeptic-compact.txt': '8f7c0b8c32edfaab9d18186140342324c95755633101593529baa43686fb577b',
  'opening/briefOpeningStagePrompt@skeptic-document.txt': '6abbc4cb985ce322b0e755a44bacb4f6018eb1be366ffa4afd18fdbd94886705',
  'opening/briefOpeningStagePrompt@skeptic-rich.txt': 'f6d19aecb400d6a6877aa61f90e71195d10febaea0ab3c2b547787fdfb845f9e',
  'opening/briefOpeningStagePrompt@skeptic.txt': '8f7c0b8c32edfaab9d18186140342324c95755633101593529baa43686fb577b',
  'turn-pipeline/briefStagePrompt@accelerationist.txt': '1a9a0bce9ffbdf6b4cedfb8b50cee6bb23e3fab49ff40db88ad3f8fc95b5a3ba',
  'turn-pipeline/briefStagePrompt@pack-domain.txt': 'bf8daa491db9750f357c945618b2ea105268a9c576f3e3b8d648f0031161bdeb',
  'turn-pipeline/briefStagePrompt@safetyist-compact.txt': 'e36b607dd5f2c0b4e7f5bcf2063c09835a706858044ffb4dbf92caa519c2980a',
  'turn-pipeline/briefStagePrompt@safetyist-document.txt': '972a95448f5e07f66a0f72f08ae234f1856db21377c5a002c468f133b9f2ffc4',
  'turn-pipeline/briefStagePrompt@safetyist-rich.txt': '96063663524ceaf0c478811da4289c9999d317a4633bf7ff3ad03671f6e051e2',
  'turn-pipeline/briefStagePrompt@safetyist.txt': 'e36b607dd5f2c0b4e7f5bcf2063c09835a706858044ffb4dbf92caa519c2980a',
  'turn-pipeline/briefStagePrompt@skeptic.txt': 'f94576200340333ea5d9c37055e4f7f4db16091684b2e6f2f138cdb523090b95',
  'turn-pipeline/briefStagePromptV2@accelerationist.txt': 'bb1068f468d195e46bc27c478fba5f0a1828d1be80d6cbc22066dd7355efa9d3',
  'turn-pipeline/briefStagePromptV2@pack-domain.txt': 'bbd0da630164abca02c8aa1592679f5a321cfd68f5e732b66a9a288c737217ca',
  'turn-pipeline/briefStagePromptV2@safetyist-rich.txt': 'e74feb22f4afab75b2ae5933b9c534e21afda3df94dc98eaa792634b8ca22758',
  'turn-pipeline/briefStagePromptV2@safetyist.txt': '513d52463f590427aabaeefc796411892d1ccb390695d273d8a6c2a6ed97b46d',
  'turn-pipeline/briefStagePromptV2@skeptic.txt': '304053a708409e845c6ffcc126a03e6eb0ad3cb0fda385ae226f4ea803a703bc',
};

const sha = (s: string): string => createHash('sha256').update(s.replace(/\r\n/g, '\n'), 'utf8').digest('hex');

describe('brief prompts carry the tested V2 weights paragraph (t/2904)', () => {
  for (const [rel, expected] of Object.entries(V2_SHA256)) {
    it(rel, () => {
      expect(sha(fs.readFileSync(path.join(SNAPSHOT_DIR, rel), 'utf8'))).toBe(expected);
    });
  }

  it('has the tested copy-or-omit paragraph and keeps the schema example', () => {
    const text = fs.readFileSync(path.join(SNAPSHOT_DIR, 'turn-pipeline', 'briefStagePrompt@safetyist.txt'), 'utf8');
    expect(text).toContain('GROUNDING WEIGHTS: Some taxonomy nodes above show a weight beside their ID:');
    expect(text).toContain('When a node shows no weight, omit the field. Do not estimate a weight.');
    expect(text).not.toContain('from the taxonomy context. For Desire');
    expect(text).toContain('"confidence"');
    expect(text).toContain('"operationality"');
  });
});
