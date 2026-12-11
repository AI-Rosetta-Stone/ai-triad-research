// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect } from 'vitest';
import { scanAliases } from './aliasScan.js';
import { buildRegistryMatchers, registryMatchersFor, type RegistryRow } from './registryAliasScan.js';

const org = (id: string, name: string, short_name?: string, over: Partial<RegistryRow> = {}): RegistryRow => ({ kind: 'organization', id, name, short_name, status: 'active', ...over });
const ent = (id: string, name: string, aliases: string[] = [], over: Partial<RegistryRow> = {}): RegistryRow => ({ kind: 'entity', id, name, aliases, status: 'approved', ...over });

const refs = (rows: RegistryRow[], text: string): string[] => {
  const { matchers } = buildRegistryMatchers(rows);
  return scanAliases(text, matchers).map((h) => h.ref);
};

describe('organization short names (t/1886 A)', () => {
  const NIST = org('org-001', 'National Institute of Standards and Technology', 'NIST');

  it('NIST matches NIST, and not Nist or nist', () => {
    expect(refs([NIST], 'The NIST framework')).toEqual(['org-001']);
    expect(refs([NIST], 'The Nist framework')).toEqual([]);
    expect(refs([NIST], 'the nist framework')).toEqual([]);
  });

  it('the hit carries kind organization, and entity-only matchers carry none', () => {
    const { matchers } = buildRegistryMatchers([NIST, ent('ent-001', 'Pentagon')]);
    const hits = scanAliases('NIST and the Pentagon', matchers);
    expect(hits.map((h) => [h.ref, h.kind])).toEqual([['org-001', 'organization'], ['ent-001', 'entity']]);
  });

  it('the full name still matches case-insensitively', () => {
    expect(refs([NIST], 'the national institute of standards and technology said')).toEqual(['org-001']);
  });

  it('respects word boundaries: NIST inside another word does not match', () => {
    expect(refs([NIST], 'NISTS and ANIST and NIST_X')).toEqual([]);
    expect(refs([NIST], '(NIST), NIST.')).toEqual(['org-001', 'org-001']);
  });

  it('a 3 to 5 letter all-caps short name is exact-case; so is a longer all-caps one', () => {
    const rows = [org('org-002', 'Center for AI Safety', 'CAIS'), org('org-003', 'UK AI Safety Institute', 'UK AISI'), org('org-004', 'Future of Life', 'FLI')];
    expect(refs(rows, 'CAIS, UK AISI and FLI')).toEqual(['org-002', 'org-003', 'org-004']);
    expect(refs(rows, 'cais, uk aisi and fli')).toEqual([]);
  });

  it('a short name under 3 characters is not matched without allow_short_name', () => {
    const eu = org('org-005', 'European Union', 'EU');
    expect(refs([eu], 'The EU said so')).toEqual([]);
    expect(refs([org('org-005', 'European Union', 'EU', { allow_short_name: false })], 'The EU said so')).toEqual([]);
  });

  it('with allow_short_name a short name under 3 characters matches exact-case only', () => {
    const eu = org('org-005', 'European Union', 'EU', { allow_short_name: true });
    expect(refs([eu], 'The EU said so')).toEqual(['org-005']);
    expect(refs([eu], 'The eu said so; Eu too')).toEqual([]);
  });

  it('the flag does not widen a 3 or more character short name', () => {
    expect(refs([org('org-001', 'NIST full', 'NIST', { allow_short_name: true })], 'nist')).toEqual([]);
  });

  it('a mixed-case short name follows the general policy; a short name equal to the name adds nothing', () => {
    expect(refs([org('org-006', 'OpenAI Incorporated', 'OpenAI')], 'we asked openai')).toEqual(['org-006']);
    const same = buildRegistryMatchers([org('org-007', 'Anthropic', 'Anthropic')]);
    expect(same.matchers).toHaveLength(1);
  });

  it('a blank or missing short name, and a stop-listed one, add no matcher', () => {
    expect(buildRegistryMatchers([org('org-008', 'Acme Labs', ''), org('org-009', 'Acme Works', undefined)]).matchers).toHaveLength(2);
  });

  it('only organizations in scope: an inactive row is skipped, and the scope is configurable', () => {
    const dead = org('org-010', 'Old Lab', 'OLDL', { status: 'retired' });
    expect(refs([dead], 'OLDL')).toEqual([]);
    const { matchers } = buildRegistryMatchers([dead], { scope: { organization: ['retired'] } });
    expect(scanAliases('OLDL', matchers).map((h) => h.ref)).toEqual(['org-010']);
  });

  it('an entity row follows aliasScan unchanged: status approved only, aliases insensitive', () => {
    expect(refs([ent('ent-002', 'Frontier Model Forum', ['FMF'])], 'the frontier model forum')).toEqual(['ent-002']);
    expect(refs([ent('ent-003', 'Draft Thing', [], { status: 'proposed' })], 'draft thing')).toEqual([]);
  });
});

describe('ambiguity (t/1886 A): two different registry items never match', () => {
  it('a name shared by an organization and an entity is matched for neither, and reported', () => {
    const rows = [org('org-020', 'Meridian Group', 'MGRP'), ent('ent-020', 'Meridian Group')];
    const { matchers, ambiguous } = buildRegistryMatchers(rows);
    expect(scanAliases('Meridian Group and MGRP', matchers).map((h) => h.ref)).toEqual(['org-020']); // only the unambiguous short name remains
    expect(ambiguous).toHaveLength(1);
    expect(ambiguous[0].refs).toEqual([{ kind: 'entity', id: 'ent-020' }, { kind: 'organization', id: 'org-020' }]);
    expect(ambiguous[0].note).toContain('Meridian Group');
  });

  it('two organizations with the same short name are matched for neither', () => {
    const rows = [org('org-021', 'Alpha Board', 'ABX'), org('org-022', 'Alpha Bureau', 'ABX')];
    expect(refs(rows, 'ABX said')).toEqual([]);
    expect(buildRegistryMatchers(rows).ambiguous[0].refs.map((r) => r.id)).toEqual(['org-021', 'org-022']);
  });

  it('an exact-case surface and an insensitive one with the same letters are ambiguous in every spelling', () => {
    const rows = [org('org-023', 'Nimbus Council', 'NMBS'), ent('ent-023', 'Nimbus Society', ['nmbs'])];
    expect(refs(rows, 'NMBS and nmbs')).toEqual([]);
  });

  it('exact-case surfaces that differ only in case share no text, so neither is ambiguous', () => {
    // 'Windows' and 'WINDOWS' are both exact-case by the common-word rule, for two different entities
    const rows = [ent('ent-027', 'Windows thing', ['Windows']), ent('ent-028', 'Windows lower', ['WINDOWS'])];
    const { matchers, ambiguous } = buildRegistryMatchers(rows);
    expect(ambiguous).toEqual([]);
    expect(scanAliases('Windows and WINDOWS', matchers).map((h) => h.ref)).toEqual(['ent-027', 'ent-028']);
  });

  it('an exact-case surface and an insensitive one that can match the same text are ambiguous', () => {
    const rows = [org('org-025', 'Eta Org', 'ETAA'), ent('ent-029', 'Eta Thing', ['Etaa'])];
    expect(refs(rows, 'ETAA and Etaa')).toEqual([]);
  });

  it('the same item listing a surface twice is not ambiguous and gives one matcher', () => {
    const { matchers, ambiguous } = buildRegistryMatchers([ent('ent-031', 'Solo Thing', ['Solo Thing', 'solo thing'])]);
    expect(ambiguous).toEqual([]);
    expect(matchers).toHaveLength(1);
  });

  it('an unrelated third item is unaffected by an ambiguity elsewhere', () => {
    const rows = [org('org-021', 'Alpha Board', 'ABX'), org('org-022', 'Alpha Bureau', 'ABX'), org('org-040', 'Clear Lab', 'CLRL')];
    expect(refs(rows, 'ABX and CLRL')).toEqual(['org-040']);
  });
});

describe('entity exact_case_aliases (t/1920)', () => {
  it('a flagged entity alias matches only as written; unflagged is unchanged', () => {
    const flagged = ent('ent-560', 'In the Moment', [], { exact_case_aliases: ['In the Moment'] });
    expect(refs([flagged], 'We stay in the moment; In the Moment ran')).toEqual(['ent-560']);
    expect(refs([ent('ent-560', 'In the Moment')], 'We stay in the moment')).toEqual(['ent-560']);
  });

  it('a flagged entity alias and an insensitive org surface with the same letters are ambiguous', () => {
    const rows = [ent('ent-560', 'In the Moment', [], { exact_case_aliases: ['In the Moment'] }), org('org-060', 'Moment Org', 'In the Moment', { allow_short_name: true })];
    expect(refs(rows, 'In the Moment')).toEqual([]);
  });
});

describe('stop list and report order (Quality mutation survivors, t/1920)', () => {
  const policy = { version: 1, commonWords: [], exactCase: [], stop: ['STOPX', 'Stop Name', 'ZZ'] };
  const refsWith = (rows: RegistryRow[], text: string): string[] => scanAliases(text, buildRegistryMatchers(rows, { policy }).matchers).map((h) => h.ref);

  it('a stop-listed short name is never matched: all-caps, mixed-case, and under 3 characters with the allow flag', () => {
    expect(refsWith([org('org-070', 'Alpha Org', 'STOPX')], 'STOPX')).toEqual([]);
    expect(refsWith([org('org-071', 'Beta Org', 'Stop Name')], 'Stop Name and stop name')).toEqual([]);
    expect(refsWith([org('org-072', 'Gamma Org', 'ZZ', { allow_short_name: true })], 'ZZ')).toEqual([]);
    // the same shapes without the stop entry do match, so the stop list is what removed them
    expect(refsWith([org('org-073', 'Delta Org', 'QRST')], 'QRST')).toEqual(['org-073']);
  });

  it('the ambiguous list is ordered by note, whatever the order of the rows', () => {
    const a = [org('org-080', 'Alpha One', 'AAAX'), org('org-081', 'Alpha Two', 'AAAX')];
    const b = [org('org-082', 'Beta One', 'BBBX'), org('org-083', 'Beta Two', 'BBBX')];
    const forward = buildRegistryMatchers([...a, ...b]).ambiguous.map((x) => x.surfaces[0]);
    const reverse = buildRegistryMatchers([...b, ...a]).ambiguous.map((x) => x.surfaces[0]);
    expect(forward).toEqual(['AAAX', 'BBBX']);
    expect(reverse).toEqual(['AAAX', 'BBBX']);
  });
});

describe('registryMatchersFor', () => {
  it('builds once per rows array and scope', () => {
    const rows = [org('org-050', 'Cache Org', 'CCHE')];
    expect(registryMatchersFor(rows)).toBe(registryMatchersFor(rows));
    expect(registryMatchersFor(rows, { organization: ['retired'] })).not.toBe(registryMatchersFor(rows));
  });
});
