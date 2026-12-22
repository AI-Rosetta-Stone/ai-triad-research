// t/2853 D was reverted (Main CL t/2853#26): the brief prompts must equal their text from before D, which asked for confidence/priority/operationality.
// These are sha256 hashes (LF-normalised) of the 19 brief prompt snapshots as they stood at the commit before D (f5cd95730~1). The prompt-parity
// test ties each renderer to its snapshot, so together they pin the brief prompt to its pre-D text exactly.
// A later change to a brief prompt must change these hashes on purpose, with the reasoning on t/2853.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { SNAPSHOT_DIR } from './harness.js';

const PRE_D_SHA256: Record<string, string> = {
  'opening/briefOpeningStagePrompt@accelerationist.txt': 'faf9665eb0d41030f628ad5b002cdc981700df0e780efa869c76897f0f551c90',
  'opening/briefOpeningStagePrompt@pack-domain.txt': '79c991c0d524413dc3a58b1fae4044742c8d6e1d3815a99ee53abb2b51e3366c',
  'opening/briefOpeningStagePrompt@safetyist.txt': 'b32a17fd673a1e709bdd1d43cf8363bcc7272177391565e3729d0e40118d1272',
  'opening/briefOpeningStagePrompt@skeptic-compact.txt': '8f7c0b8c32edfaab9d18186140342324c95755633101593529baa43686fb577b',
  'opening/briefOpeningStagePrompt@skeptic-document.txt': '6abbc4cb985ce322b0e755a44bacb4f6018eb1be366ffa4afd18fdbd94886705',
  'opening/briefOpeningStagePrompt@skeptic-rich.txt': 'f6d19aecb400d6a6877aa61f90e71195d10febaea0ab3c2b547787fdfb845f9e',
  'opening/briefOpeningStagePrompt@skeptic.txt': '8f7c0b8c32edfaab9d18186140342324c95755633101593529baa43686fb577b',
  'turn-pipeline/briefStagePrompt@accelerationist.txt': 'ae8bd47443d8a49f500cd540890afb138c19d7056aab26282e2f12d6f0607feb',
  'turn-pipeline/briefStagePrompt@pack-domain.txt': '154779d18a8ccf26659c5fb1a0681a5267d3106f2a6ed00c759ca090755953a1',
  'turn-pipeline/briefStagePrompt@safetyist-compact.txt': '7c2ed20a34cde7afe970b8952ac1dcd3fbbcce0bd6c26208ab48f10137bbb603',
  'turn-pipeline/briefStagePrompt@safetyist-document.txt': 'b1403fe1884569eb180a4c6d63466ae968981b9d217a23940848c200879966d1',
  'turn-pipeline/briefStagePrompt@safetyist-rich.txt': '0e7382f293e2e15c68cf685e7de28f6a8d51ddd546ce75603425111add6bfd8b',
  'turn-pipeline/briefStagePrompt@safetyist.txt': '7c2ed20a34cde7afe970b8952ac1dcd3fbbcce0bd6c26208ab48f10137bbb603',
  'turn-pipeline/briefStagePrompt@skeptic.txt': '4677aa4895cb9775ade483cfc67bfeee560d38c46a7d979104f86a434a5d0228',
  'turn-pipeline/briefStagePromptV2@accelerationist.txt': '6a2219e183d4e4243b88589fa46643af95584c6651b96ddb216d59793d037391',
  'turn-pipeline/briefStagePromptV2@pack-domain.txt': '881878f347b9bf0948afa4f00994daad6872b0347307dfe02497d8048c8d63e6',
  'turn-pipeline/briefStagePromptV2@safetyist-rich.txt': 'bcae7efca6a4f040800f753b5156404d9a3feb8b5530b5ac77e71f5a48097404',
  'turn-pipeline/briefStagePromptV2@safetyist.txt': 'f6d17d1a00fb5d315647df7c2954ac4fa02357412e97b138b447821271ece0ed',
  'turn-pipeline/briefStagePromptV2@skeptic.txt': '4481761cc6ce6b8cda92f1aebc7a2e61da3bde1111fc06c1ccf3e671564e770c',
};

const sha = (s: string): string => createHash('sha256').update(s.replace(/\r\n/g, '\n'), 'utf8').digest('hex');

describe('brief prompts equal their pre-D text (t/2853 D reverted)', () => {
  for (const [rel, expected] of Object.entries(PRE_D_SHA256)) {
    it(rel, () => {
      expect(sha(fs.readFileSync(path.join(SNAPSHOT_DIR, rel), 'utf8'))).toBe(expected);
    });
  }

  it('asks for the grounding weights again', () => {
    const text = fs.readFileSync(path.join(SNAPSHOT_DIR, 'turn-pipeline', 'briefStagePrompt@safetyist.txt'), 'utf8');
    expect(text).toContain('GROUNDING WEIGHTS:');
    expect(text).toContain('"confidence"');
    expect(text).toContain('"operationality"');
  });
});
