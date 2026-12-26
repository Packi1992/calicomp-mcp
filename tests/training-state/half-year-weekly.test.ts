/**
 * The weekly series of Rule H (protocol §1.11; Phase 188, HIST-06) against the corpus section
 * `halfYearWeekly` (docs/coach-planning-vectors.json): exact week keys and loads, per muscle
 * and window, in the time zone of the vector.
 */

import { describe, it, expect } from 'vitest';
import { computeHalfYearWeekly } from '../../src/training-state/half-year-weekly.js';
import { halfYearCatalog, halfYearSnapshot, loadCoachPlanningVectors } from '../shared-vectors.js';

describe('computeHalfYearWeekly', () => {
  it.each(loadCoachPlanningVectors().halfYearWeekly)('computes the corpus vector $name', (vector) => {
    const result = computeHalfYearWeekly(
      halfYearSnapshot(vector),
      halfYearCatalog(vector),
      vector.nowMs,
      vector.timeZoneId,
    );
    for (const window of ['running', 'comparison'] as const) {
      for (const [muscle, weeks] of Object.entries(vector.expected[window])) {
        expect.soft(result[window][muscle] ?? [], `${window}.${muscle}`).toEqual(weeks);
      }
    }
  });
});
