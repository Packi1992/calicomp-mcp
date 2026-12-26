/**
 * Rule H of protocol §1.11, the half-year balance (Phase 188, HIST-06), against the corpus
 * section `halfYearProgress` (docs/coach-planning-vectors.json), the same vectors the Kotlin
 * side replays. Every field a vector names is compared on its own; a field it leaves out is
 * not checked. `relativeChange` and the two shares compare with a tolerance of 1e-6,
 * everything else exactly.
 */

import { describe, it, expect } from 'vitest';
import { computeHalfYearProgress } from '../../src/training-state/half-year-progress.js';
import {
  halfYearCatalog,
  halfYearSnapshot,
  loadCoachPlanningVectors,
  type HalfYearProgressVector,
} from '../shared-vectors.js';

const TOLERANCE = 1e-6;
const TOLERANT_FIELDS = new Set(['relativeChange', 'improvingShare', 'judgedShare']);

const VECTORS = loadCoachPlanningVectors().halfYearProgress;

const computeVector = (vector: HalfYearProgressVector) =>
  computeHalfYearProgress(halfYearSnapshot(vector), halfYearCatalog(vector), vector.nowMs);

/** Compares every leaf that `expected` names; `path` names the field in a failure. */
function expectNamedFields(actual: unknown, expected: unknown, path: string): void {
  if (typeof expected === 'object' && expected !== null && !Array.isArray(expected)) {
    for (const [key, value] of Object.entries(expected)) {
      expectNamedFields((actual as Record<string, unknown> | undefined)?.[key], value, `${path}.${key}`);
    }
    return;
  }
  const field = path.slice(path.lastIndexOf('.') + 1);
  if (TOLERANT_FIELDS.has(field) && typeof expected === 'number') {
    expect.soft(actual, path).toBeTypeOf('number');
    expect.soft(Math.abs((actual as number) - expected), path).toBeLessThanOrEqual(TOLERANCE);
    return;
  }
  expect.soft(actual, path).toEqual(expected);
}

describe('computeHalfYearProgress', () => {
  it.each(VECTORS)('computes the corpus vector $name', (vector) => {
    const result = computeVector(vector);
    const { targets, milestones, ...fields } = vector.expected;

    expectNamedFields(result, fields, 'result');

    // The performance section names every exercise with a set in the running window.
    if (fields.performance !== undefined) {
      expect
        .soft(Object.keys(result.performance.exercises).sort(), 'result.performance.exercises')
        .toEqual(Object.keys(fields.performance.exercises).sort());
    }

    for (const { sessionId, exerciseId, met, basis } of targets ?? []) {
      const actual = result.targets?.find((t) => t.sessionId === sessionId && t.exerciseId === exerciseId);
      const path = `targets ${sessionId} ${exerciseId}`;
      expect.soft(actual?.met ?? null, `${path} met`).toBe(met);
      expect.soft(actual?.basis ?? null, `${path} basis`).toBe(basis);
    }

    // The list of milestones is complete, its order is not part of the rule.
    if (milestones !== undefined) {
      const byStart = (a: { start: string }, b: { start: string }) => (a.start < b.start ? -1 : 1);
      expect.soft([...(result.milestones ?? [])].sort(byStart), 'milestones').toEqual([...milestones].sort(byStart));
    }
  });
});
