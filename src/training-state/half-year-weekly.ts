/**
 * The weekly series of Rule H (protocol §1.11; Phase 188): load per muscle and ISO week in
 * both windows. The only part of the rule that reads a time zone, the training time zone of
 * §1.4 (`resolveTimeZoneId`), and therefore an input of its own.
 *
 * Exports:
 *   computeHalfYearWeekly — per window and muscle the weeks with load, ascending
 *
 * Pure: no I/O, no logging, reads no clock.
 */

import { halfYearWindows, muscleLoads } from './half-year-progress.js';
import { resolveSetPopulation, type PopulationSet } from './set-population.js';
import { isoWeekKey, toCalendarDay } from './time-zone.js';
import type { CatalogExercise, DecryptedSnapshot } from '../types.js';

export interface WeekLoad {
  /** `week-based year * 100 + week`, see `isoWeekKey`. */
  weekKey: number;
  load: number;
}

export interface HalfYearWeekly {
  /** Muscles and weeks without load are absent. */
  running: Record<string, WeekLoad[]>;
  comparison: Record<string, WeekLoad[]>;
}

function weeklyLoads(sets: PopulationSet[], timeZoneId: string): Record<string, WeekLoad[]> {
  const setsByWeek = new Map<number, PopulationSet[]>();
  for (const p of sets) {
    const weekKey = isoWeekKey(toCalendarDay(p.setLog.createdAt, timeZoneId));
    const week = setsByWeek.get(weekKey);
    if (week === undefined) setsByWeek.set(weekKey, [p]);
    else week.push(p);
  }
  const byMuscle: Record<string, WeekLoad[]> = {};
  for (const [weekKey, weekSets] of [...setsByWeek].sort(([a], [b]) => a - b)) {
    for (const [muscle, load] of muscleLoads(weekSets)) (byMuscle[muscle] ??= []).push({ weekKey, load });
  }
  return byMuscle;
}

export function computeHalfYearWeekly(
  snapshot: DecryptedSnapshot,
  catalog: CatalogExercise[],
  nowMs: number,
  timeZoneId: string,
): HalfYearWeekly {
  const catalogById = new Map(catalog.map((ex) => [ex.id, ex]));
  const population = resolveSetPopulation(snapshot, catalogById, { requireFinishedSession: true });
  const { running, comparison } = halfYearWindows(population, nowMs);
  return { running: weeklyLoads(running, timeZoneId), comparison: weeklyLoads(comparison, timeZoneId) };
}
