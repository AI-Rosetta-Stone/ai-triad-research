import { ActionableError } from '../../../../lib/debate/errors.js';
import { CLASSIFICATION, dispositionFor, type Surface } from '../../../../lib/inquiry/fieldClassification.js';

/** Camp keys of the InquiryResult record fields (lib/inquiry/schema.ts CampSchema). */
const CAMP_KEYS: ReadonlySet<string> = new Set(['acc', 'saf', 'skp', 'cc']);

/**
 * Fields whose value is a record keyed by camp (`z.partialRecord(CampSchema, …)`). The matrix classifies
 * them once, camp-less (`grounding.nodesByCamp.nodeId`), so a camp-key segment is collapsed out of the
 * path (t/999). Without this, `grounding.nodesByCamp.acc.nodeId` never matched and every node projected
 * to `{}`.
 */
const CAMP_KEYED_FIELDS: ReadonlySet<string> = new Set(['grounding.nodesByCamp', 'grounding.campCoverage']);

/**
 * t/3651: constructive positive-allowlist projector for an `InquiryResult`-shaped value onto one
 * `fieldClassification` surface (t/3648). A path is a LEAF the instant it appears in `CLASSIFICATION`
 * (the matrix's own dotted-path granularity), so this needs no independent schema knowledge. An
 * unclassified leaf throws via `dispositionFor` rather than passing through.
 *
 * The one projection shared by community.ts (publish) and draftStore.ts (draft preview): t/999 found
 * the two copies had to change together.
 */
export function projectInquiryFields(value: unknown, surface: Surface, path: string): unknown {
  return project(value, surface, path, false);
}

/** `inCamp` is true for the value directly under a camp key: its path stays the record field's path. */
function project(value: unknown, surface: Surface, path: string, inCamp: boolean): unknown {
  if (path in CLASSIFICATION) {
    return dispositionFor(path, surface).include ? value : undefined;
  }
  if (Array.isArray(value)) {
    return value.map((el) => project(el, surface, path, inCamp));
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    const campLevel = !inCamp && CAMP_KEYED_FIELDS.has(path);
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (campLevel && !CAMP_KEYS.has(k)) {
        throw new ActionableError({
          goal: 'Project an inquiry result for the community surface',
          problem: `unknown camp key "${k}" under "${path}"`,
          location: 'server/community/inquiryProjection.ts → project',
          nextSteps: ['Check the stored inquiry result against CampSchema (lib/inquiry/schema.ts)'],
        });
      }
      const projected = campLevel ? project(v, surface, path, true) : project(v, surface, path ? `${path}.${k}` : k, false);
      if (projected !== undefined) out[k] = projected;
    }
    return out;
  }
  // A primitive with no classified path above it: unreachable for a real InquiryResult (the
  // exhaustiveness gate in fieldClassification.test.ts), not a silent pass-through default.
  return undefined;
}
