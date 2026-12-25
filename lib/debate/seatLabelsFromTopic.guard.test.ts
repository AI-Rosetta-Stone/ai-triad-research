// t/2879 (A4.2b): files that have moved their seat labels onto the debate's topic must not read the AI table again. The list only grows.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const MOVED = [
  'seatInfo.ts',   // the one reader of the table, for the built-in topic
  'debateEngine/phases/crossRespond.ts',
  'debateEngine/phases/crossRespondModerator.ts',
  'debateEngine/phases/crossRespondInput.ts',
  'debateEngine/phases/crossRespondTurn.ts',
  'debateEngine/phases/crossRespondClaims.ts',
  'debateEngine/phases/crossRespondLoopSteps.ts',
  'debateEngine/phases/crossRespondRecord.ts',
  'debateEngine/phases/crossRespondSave.ts',
  'claimExtractionPipeline/extract.ts',
  'claimExtractionPipeline/gapAndDrift.ts',
  'claimExtractionPipeline/helpers.ts',
  'moderator.ts',
  'synthesisReaderText.ts',
  'restatementMetrics.ts',
  'synthesisPipeline.ts',
  'concessionTracker.ts',
  'repairTranscript.ts',
  'helpers.ts',
  'narrativeVoicing.ts',
  'turnPipeline/repair.ts',
  'formatters.ts',
  'debateEngine/phases/opening.ts',
  'debateEngine/phases/documentPreAnalysis.ts',
  'prompts/leadIn.ts',
  'debateEngine/leadInContext.ts',
  'newsReport.ts',
  'argumentNetwork/prompts.ts',
];
describe('moved files do not read POVER_INFO', () => {
  it.each(MOVED.filter(f => f !== 'seatInfo.ts'))('%s', (rel) => {
    const code = fs.readFileSync(path.resolve(here, rel), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
    expect(code).not.toMatch(/\bPOVER_INFO\b/);
  });
});
