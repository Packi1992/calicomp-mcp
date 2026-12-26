/**
 * The weighting state of Rule H (protocol §1.11 "Weighting state and coverage"; Phase 188):
 * SHA-256 over one line per live catalog exercise of the effective catalog. App and MCP
 * compare it to tell whether both computed with the same lists and links.
 *
 * Exports:
 *   halfYearFingerprint — lower-case hexadecimal, independent of the order of the input
 */

import { createHash } from 'node:crypto';
import { compareCodeUnits } from './half-year-targets.js';
import type { CatalogExercise } from '../types.js';

/** `<key>=<level>`, comma-separated, sorted by key. */
function links(rows: { key: string; level: string }[]): string {
  return [...rows]
    .sort((a, b) => compareCodeUnits(a.key, b.key))
    .map(({ key, level }) => `${key}=${level}`)
    .join(',');
}

export function halfYearFingerprint(catalog: CatalogExercise[]): string {
  const hash = createHash('sha256');
  const predefined = catalog.filter((ex) => ex.origin === 'CATALOG').sort((a, b) => compareCodeUnits(a.id, b.id));
  for (const ex of predefined) {
    const muscles = links(ex.muscleGroups.map((m) => ({ key: m.key, level: m.involvementLevel ?? 'PRIMARY' })));
    const capabilities = links(
      ex.capabilities.flatMap((c) => (c.capabilityLevel == null ? [] : [{ key: c.key, level: c.capabilityLevel }])),
    );
    const fields = [ex.id, ex.mode, muscles, capabilities, ex.easierVariantId ?? '', ex.harderVariantId ?? ''];
    hash.update(`${fields.join('|')}\n`, 'utf8');
  }
  return hash.digest('hex');
}
