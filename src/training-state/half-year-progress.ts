/**
 * Rule H of protocol §1.11 (Phase 188, plan 188-09; HIST-06): the last 26 weeks against the
 * 26 weeks before. Load per muscle and per capability axis, its direction, and the direction
 * of performance per exercise with its share per muscle. Targets, stages, weighting state and
 * the weekly series live in `half-year-targets.ts`, `-milestones.ts`, `-fingerprint.ts` and
 * `-weekly.ts`.
 *
 * The corpus section `halfYearProgress` (docs/coach-planning-vectors.json) pins the numbers
 * in both languages; its expectations come from the protocol text. A disagreement means the
 * text is read first, then this code, never that a vector is adjusted to the code.
 *
 * Every number reads the population of Rule P with finished sessions, without a kind filter;
 * muscles additionally follow Rule S, axes do not. The catalog is the effective one (personal
 * lists laid over it, own exercises included), and it holds live exercises with rated axes
 * only (see `strength-selection.ts`). Both windows are computed with this one state.
 *
 * Exports:
 *   HALF_YEAR_MS, halfYearWindows — the two half-open windows, cut on the set
 *   loadChange                    — the direction of a load (dead band, minimum, "new")
 *   computeHalfYearProgress       — the whole balance over a snapshot and a catalog
 *
 * Pure: no I/O, no logging, reads no clock.
 */

import { MUSCLE_TO_RADAR_CATEGORY, weightFor as muscleWeightFor } from './muscle-balance.js';
import { weightFor as axisWeightFor } from './capability-balance.js';
import type { DirectionLabel } from './exercise-progress.js';
import { halfYearFingerprint } from './half-year-fingerprint.js';
import { computeMilestones, type Milestone } from './half-year-milestones.js';
import { computeSessionTargets, type SessionTarget } from './half-year-targets.js';
import { pureStrengthProgress, type PureStrengthMetric, type PureStrengthSession } from './pure-strength.js';
import { resolveSetPopulation, type PopulationSet } from './set-population.js';
import { isStretchOnly, STRETCH_AXIS_KEYS } from './strength-selection.js';
import type { CatalogExercise, DecryptedSnapshot } from '../types.js';

/** The length of one window: 26 weeks. */
export const HALF_YEAR_MS = 26 * 7 * 86_400_000;

/** A comparison window whose first week holds no set and that no earlier set precedes is incomplete. */
const FIRST_WEEK_MS = 7 * 86_400_000;

/** The smallest load in the comparison window from which a direction is measured. */
const MIN_COMPARISON_LOAD = 20;

/** The axes of the group "strength", beside the row "Pure strength". */
const STRENGTH_AXIS_KEYS = ['power', 'balance', 'coordination', 'concentration', 'breath'] as const;

/** The key of the row "Pure strength" in `strength`. */
export const PURE_STRENGTH_KEY = 'pureStrength';

export type LoadDirection = 'more' | 'less' | 'same' | 'new' | 'not_measured';

export interface LoadChange {
  running: number | null;
  comparison: number | null;
  relativeChange: number | null;
  direction: LoadDirection;
}

/** The two shares of a muscle; both `null` when no exercise of it could be judged. */
export interface PerformanceShare {
  improvingShare: number | null;
  judgedShare: number | null;
}

export interface HalfYearPerformance {
  /** Per exercise with a set in the running window. */
  exercises: Record<string, { metric: PureStrengthMetric; direction: DirectionLabel }>;
  muscles: Record<string, PerformanceShare>;
}

export interface HalfYearProgress {
  /** Every muscle key of the app, also without load. */
  muscles: Record<string, LoadChange>;
  /** The axes of strength and the row `pureStrength`. Loads of axes are never added up. */
  strength: Record<string, LoadChange>;
  mobility: Record<string, LoadChange>;
  performance: HalfYearPerformance;
  /** One entry per session and exercise with a goal set, over the whole history. */
  targets: SessionTarget[];
  /** At most one per chain: the stage reached in the running window. */
  milestones: Milestone[];
  coverage: { running: HalfYearCoverage; comparison: HalfYearCoverage };
  /** No set in the first week of the comparison window or before: the comparison is incomplete. */
  comparisonPartial: boolean;
  /** The weighting state both windows were computed with. */
  fingerprint: string;
}

/** What a window's sets could be assigned to. */
export interface HalfYearCoverage {
  totalSets: number;
  /** Left out of the muscles by Rule S. */
  stretchSets: number;
  /** Of the others, sets whose exercise has at least one muscle. */
  muscleSets: number;
  setsWithoutAxis: number;
}

/** The sets of the two windows. A set outside both belongs to neither. */
export interface HalfYearWindows {
  running: PopulationSet[];
  comparison: PopulationSet[];
}

/** Cuts the population into the two half-open windows by the `createdAt` of each set. */
export function halfYearWindows(population: PopulationSet[], nowMs: number): HalfYearWindows {
  const runningSince = nowMs - HALF_YEAR_MS;
  const comparisonSince = runningSince - HALF_YEAR_MS;
  return {
    running: population.filter((p) => p.setLog.createdAt >= runningSince),
    comparison: population.filter((p) => p.setLog.createdAt >= comparisonSince && p.setLog.createdAt < runningSince),
  };
}

/**
 * The direction of a load, `r` running against `c` comparison. The edges of the dead band of
 * 5 percent are written as products, so an exact +5 or -5 percent never depends on rounding.
 */
export function loadChange(r: number, c: number): LoadChange {
  if (r === 0 && c === 0) {
    return { running: null, comparison: null, relativeChange: null, direction: 'not_measured' };
  }
  const loads = { running: r, comparison: c };
  if (c === 0) return { ...loads, relativeChange: null, direction: 'new' };
  if (c < MIN_COMPARISON_LOAD) return { ...loads, relativeChange: null, direction: 'not_measured' };
  const direction = 20 * r > 21 * c ? 'more' : 20 * r < 19 * c ? 'less' : 'same';
  return { ...loads, relativeChange: (r - c) / c, direction };
}

/** Sums per key, starting at 0 for a key not seen yet. */
function add(sums: Map<string, number>, key: string, value: number): void {
  sums.set(key, (sums.get(key) ?? 0) + value);
}

/** Load per muscle: Rule S, one summand per muscle-group link of the exercise. */
export function muscleLoads(sets: PopulationSet[]): Map<string, number> {
  const loads = new Map<string, number>();
  for (const { exercise } of sets) {
    if (isStretchOnly(exercise)) continue;
    for (const muscle of exercise.muscleGroups) add(loads, muscle.key, muscleWeightFor(muscle.involvementLevel));
  }
  return loads;
}

/** Load per axis (without Rule S), and the raw sets of exercises without an axis. */
function axisLoads(sets: PopulationSet[]): Map<string, number> {
  const loads = new Map<string, number>();
  for (const { exercise } of sets) {
    for (const axis of exercise.capabilities) add(loads, axis.key, axisWeightFor(axis.capabilityLevel));
    if (exercise.capabilities.length === 0) add(loads, PURE_STRENGTH_KEY, 1);
  }
  return loads;
}

/** One row per key of `keys` and per further key that carries a load. */
function changes(
  keys: readonly string[],
  running: Map<string, number>,
  comparison: Map<string, number>,
): Record<string, LoadChange> {
  const all = new Set([...keys, ...running.keys(), ...comparison.keys()]);
  return Object.fromEntries([...all].map((key) => [key, loadChange(running.get(key) ?? 0, comparison.get(key) ?? 0)]));
}

function without(loads: Map<string, number>, isLeftOut: (key: string) => boolean): Map<string, number> {
  return new Map([...loads].filter(([key]) => !isLeftOut(key)));
}

/**
 * The direction of performance per exercise: the rule of "Pure strength" over the sessions of
 * the running window only, without the cut to the last 12, for every exercise.
 */
function exercisePerformance(running: PopulationSet[]): HalfYearPerformance['exercises'] {
  const byExercise = new Map<string, { exercise: CatalogExercise; sessions: Map<string, PureStrengthSession> }>();
  for (const { exercise, exerciseId, session, setLog } of running) {
    let entry = byExercise.get(exerciseId);
    if (entry === undefined) {
      entry = { exercise, sessions: new Map() };
      byExercise.set(exerciseId, entry);
    }
    let row = entry.sessions.get(session.id);
    if (row === undefined) {
      row = { id: session.id, startTime: session.startTime, sets: [] };
      entry.sessions.set(session.id, row);
    }
    row.sets.push({ reps: setLog.completedReps, timeSec: setLog.completedTimeSeconds, weight: setLog.weightUsed });
  }
  return Object.fromEntries(
    [...byExercise].map(([exerciseId, { exercise, sessions }]) => {
      const { metric, direction } = pureStrengthProgress([...sessions.values()], exercise.mode, Infinity);
      return [exerciseId, { metric, direction }];
    }),
  );
}

/** How much of a muscle's running load comes from exercises that improve, and that were judged. */
function performanceShares(
  running: PopulationSet[],
  exercises: HalfYearPerformance['exercises'],
  keys: readonly string[],
): Record<string, PerformanceShare> {
  const setsWith = (...labels: DirectionLabel[]) =>
    muscleLoads(running.filter((p) => labels.includes(exercises[p.exerciseId].direction)));
  const total = muscleLoads(running);
  const improving = setsWith('up');
  const judged = setsWith('up', 'flat', 'down');
  return Object.fromEntries(
    keys.map((key) => {
      const load = total.get(key) ?? 0;
      const judgedLoad = judged.get(key) ?? 0;
      return [
        key,
        judgedLoad === 0
          ? { improvingShare: null, judgedShare: null }
          : { improvingShare: (improving.get(key) ?? 0) / load, judgedShare: judgedLoad / load },
      ];
    }),
  );
}

function coverageOf(sets: PopulationSet[]): HalfYearCoverage {
  const trained = sets.filter((p) => !isStretchOnly(p.exercise));
  return {
    totalSets: sets.length,
    stretchSets: sets.length - trained.length,
    muscleSets: trained.filter((p) => p.exercise.muscleGroups.length > 0).length,
    setsWithoutAxis: sets.filter((p) => p.exercise.capabilities.length === 0).length,
  };
}

/** Rule H over a snapshot and the effective catalog, at the one time `nowMs`. */
export function computeHalfYearProgress(
  snapshot: DecryptedSnapshot,
  catalog: CatalogExercise[],
  nowMs: number,
): HalfYearProgress {
  const catalogById = new Map(catalog.map((ex) => [ex.id, ex]));
  const population = resolveSetPopulation(snapshot, catalogById, { requireFinishedSession: true });
  const { running, comparison } = halfYearWindows(population, nowMs);

  const muscles = changes(Object.keys(MUSCLE_TO_RADAR_CATEGORY), muscleLoads(running), muscleLoads(comparison));

  const isMobility = (key: string): boolean => (STRETCH_AXIS_KEYS as readonly string[]).includes(key);
  const isStrength = (key: string): boolean => !isMobility(key);
  const runningAxes = axisLoads(running);
  const comparisonAxes = axisLoads(comparison);

  const exercises = exercisePerformance(running);
  const targets = computeSessionTargets(population, snapshot);
  const firstWeekEnd = nowMs - 2 * HALF_YEAR_MS + FIRST_WEEK_MS;

  return {
    muscles,
    strength: changes(
      [...STRENGTH_AXIS_KEYS, PURE_STRENGTH_KEY],
      without(runningAxes, isMobility),
      without(comparisonAxes, isMobility),
    ),
    mobility: changes(STRETCH_AXIS_KEYS, without(runningAxes, isStrength), without(comparisonAxes, isStrength)),
    performance: { exercises, muscles: performanceShares(running, exercises, Object.keys(muscles)) },
    targets,
    milestones: computeMilestones(targets, catalogById, nowMs - HALF_YEAR_MS),
    coverage: { running: coverageOf(running), comparison: coverageOf(comparison) },
    comparisonPartial: !population.some((p) => p.setLog.createdAt < firstWeekEnd),
    fingerprint: halfYearFingerprint(catalog),
  };
}
