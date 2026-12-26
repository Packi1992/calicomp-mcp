/**
 * Goal sets of Rule H (protocol §1.11 "Goal sets" and "Last known target"; Phase 188): which
 * sets of a session are checked against a target, and whether the session meets the target of
 * an exercise. Goal list, target of a round and the check itself come from `goal-sets.ts`.
 *
 * Exports:
 *   HalfYearBasis, SessionTarget — the result per session and exercise
 *   computeSessionTargets        — one entry per session and exercise with a goal set
 *   compareCodeUnits             — order of ids, independent of any language
 *
 * Pure: no I/O, no logging, reads no clock.
 */

import { takesPartInGoalSets } from '../session-kind.js';
import {
  goalsOfSession,
  meetsTarget,
  roundTarget,
  type GoalAttainmentBasis,
  type GoalTarget,
  type GoalTargets,
} from './goal-sets.js';
import { isMarkedDeleted, type PopulationSet } from './set-population.js';
import type {
  CatalogExercise,
  DecryptedSession,
  DecryptedSetLog,
  DecryptedSnapshot,
  NormalizedTemplateExercise,
  SessionGoal,
} from '../types.js';

/** What a session's target of an exercise was read from, from the strongest to the weakest. */
export type HalfYearBasis = GoalAttainmentBasis | 'last_known_goal';

/** Whether a session meets the target of an exercise; only present with at least one goal set. */
export interface SessionTarget {
  sessionId: string;
  exerciseId: string;
  met: boolean;
  basis: HalfYearBasis;
  /** The largest `createdAt` among the goal sets of the exercise in this session. */
  time: number;
}

type Kind = GoalTarget['kind'];

export function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function inOrder(a: DecryptedSetLog, b: DecryptedSetLog): number {
  return a.createdAt - b.createdAt || compareCodeUnits(a.id, b.id);
}

function pushTo<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list === undefined) map.set(key, [value]);
  else list.push(value);
}

/** Repetitions or seconds; with both values the default mode of the exercise decides. */
function kindOf(setLog: DecryptedSetLog, exercise: CatalogExercise): Kind | null {
  const hasReps = setLog.completedReps !== null;
  const hasTime = setLog.completedTimeSeconds !== null;
  if (hasReps && hasTime) return exercise.mode === 'TIME' ? 'TIME' : 'REPS';
  if (hasReps) return 'REPS';
  return hasTime ? 'TIME' : null;
}

/** The largest target of an entry in its own mode, `null` when it has none (it fits no set). */
function heightOf(entry: GoalTargets, kind: Kind): number | null {
  if (entry.mode !== kind) return null;
  const targets = [entry, ...(entry.roundTargets ?? [])]
    .map((t) => (kind === 'REPS' ? t.targetReps : t.targetTimeSeconds))
    .filter((t): t is number => t !== undefined);
  return targets.length === 0 ? null : Math.max(...targets);
}

/** Looks up the last known target: stored goals before the session, then the current templates. */
class LastKnownTargets {
  /** Per exercise the stored goals of the sessions that may give one, the latest session first. */
  private readonly storedByExercise = new Map<string, { startTime: number; goals: SessionGoal[] }[]>();
  private readonly templateEntriesByExercise = new Map<string, NormalizedTemplateExercise[]>();
  private readonly trainedAtByTemplate = new Map<string, number[]>();

  constructor(snapshot: DecryptedSnapshot) {
    const finished = snapshot.sessions
      .filter((s) => !isMarkedDeleted(s) && s.endTime != null)
      .sort((a, b) => b.startTime - a.startTime || compareCodeUnits(a.id, b.id));
    for (const session of finished) {
      if (session.templateId !== undefined) {
        pushTo(this.trainedAtByTemplate, session.templateId, session.startTime);
      }
      if (!takesPartInGoalSets(session)) continue;
      const goalsByExercise = new Map<string, SessionGoal[]>();
      for (const goal of session.goalSnapshot ?? []) pushTo(goalsByExercise, goal.exerciseId, goal);
      for (const [exerciseId, goals] of goalsByExercise) {
        pushTo(this.storedByExercise, exerciseId, { startTime: session.startTime, goals });
      }
    }
    const liveTemplates = new Set(snapshot.templates.filter((t) => !isMarkedDeleted(t)).map((t) => t.id));
    for (const entry of snapshot.templateExercises) {
      if (isMarkedDeleted(entry) || !liveTemplates.has(entry.templateId)) continue;
      pushTo(this.templateEntriesByExercise, entry.exerciseId, entry);
    }
  }

  /** The entry that decides for an exercise and a kind before the time `t`. */
  entryBefore(t: number, exerciseId: string, kind: Kind): GoalTargets | null {
    for (const { startTime, goals } of this.storedByExercise.get(exerciseId) ?? []) {
      if (startTime >= t) continue;
      let best: { goal: SessionGoal; height: number } | null = null;
      for (const goal of goals) {
        const height = heightOf(goal, kind);
        if (height !== null && (best === null || height > best.height)) best = { goal, height };
      }
      if (best !== null) return best.goal;
    }

    const trainedBefore = (templateId: string): number =>
      this.trainedAtByTemplate.get(templateId)?.find((startTime) => startTime < t) ?? -1;
    const fitting = (this.templateEntriesByExercise.get(exerciseId) ?? []).flatMap((entry) => {
      const height = heightOf(entry, kind);
      return height === null ? [] : [{ entry, height, trainedAt: trainedBefore(entry.templateId) }];
    });
    fitting.sort(
      (a, b) => b.trainedAt - a.trainedAt || b.height - a.height || compareCodeUnits(a.entry.id, b.entry.id),
    );
    return fitting[0]?.entry ?? null;
  }
}

/** The goal entry a set belongs to, and its number among the sets counted for that entry. */
interface OwnEntry {
  goal: SessionGoal;
  round: number;
}

/**
 * Entries by `workoutExerciseId` (§1.3): the number counts every live set of the workout
 * exercise, also one of an exercise swapped in; such a set itself has no own entry.
 */
function entriesOfTemplateSession(
  sets: PopulationSet[],
  liveSetLogs: DecryptedSetLog[],
  goals: SessionGoal[],
): Map<string, OwnEntry> {
  const goalByEntryId = new Map(goals.map((g) => [g.workoutExerciseId, g]));
  const exerciseBySetId = new Map(sets.map((p) => [p.setLog.id, p.exerciseId]));
  const rounds = new Map<string, number>();
  const entries = new Map<string, OwnEntry>();
  for (const setLog of [...liveSetLogs].sort(inOrder)) {
    const goal = setLog.workoutExerciseId != null ? goalByEntryId.get(setLog.workoutExerciseId) : undefined;
    if (goal === undefined) continue;
    const round = (rounds.get(goal.workoutExerciseId) ?? 0) + 1;
    rounds.set(goal.workoutExerciseId, round);
    if (exerciseBySetId.get(setLog.id) === goal.exerciseId) entries.set(setLog.id, { goal, round });
  }
  return entries;
}

/** Entries of a free session (§1.3 "Free sessions"): the ordered sets fill them in array order. */
function entriesOfFreeSession(orderedSets: PopulationSet[], goals: SessionGoal[]): Map<string, OwnEntry> {
  const entries = new Map<string, OwnEntry>();
  let next = 0;
  for (const goal of goals) {
    for (let round = 1; round <= goal.sets && next < orderedSets.length; round++) {
      entries.set(orderedSets[next].setLog.id, { goal, round });
      next += 1;
    }
  }
  return entries;
}

/** A session without a template, or one whose sets name no entry of its goals or template. */
function isFreeSession(
  session: DecryptedSession,
  liveSetLogs: DecryptedSetLog[],
  templateEntryIds: ReadonlyMap<string, ReadonlySet<string>>,
): boolean {
  if (session.templateId === undefined) return true;
  const stored = session.goalSnapshot ?? null;
  const entryIds =
    stored !== null ? new Set(stored.map((g) => g.workoutExerciseId)) : templateEntryIds.get(session.templateId);
  return !liveSetLogs.some((sl) => sl.workoutExerciseId != null && entryIds?.has(sl.workoutExerciseId));
}

/**
 * Whether each session meets the target of each exercise, for every pair with a goal set. The
 * population is the one of Rule P with finished sessions, over the whole history.
 */
export function computeSessionTargets(population: PopulationSet[], snapshot: DecryptedSnapshot): SessionTarget[] {
  const lastKnown = new LastKnownTargets(snapshot);

  const liveSetLogsBySession = new Map<string, DecryptedSetLog[]>();
  for (const setLog of snapshot.setLogs) {
    if (!isMarkedDeleted(setLog)) pushTo(liveSetLogsBySession, setLog.sessionId, setLog);
  }
  // Deleted entries too: they still tell a template session from a free one.
  const templateEntryIds = new Map<string, Set<string>>();
  for (const { id, templateId } of snapshot.templateExercises) {
    const ids = templateEntryIds.get(templateId);
    if (ids === undefined) templateEntryIds.set(templateId, new Set([id]));
    else ids.add(id);
  }
  const setsBySession = new Map<string, PopulationSet[]>();
  for (const p of population) {
    if (takesPartInGoalSets(p.session)) pushTo(setsBySession, p.session.id, p);
  }

  const results: SessionTarget[] = [];
  for (const [sessionId, sets] of setsBySession) {
    const { session } = sets[0];
    const liveSetLogs = liveSetLogsBySession.get(sessionId) ?? [];
    const free = isFreeSession(session, liveSetLogs, templateEntryIds);
    const { basis, goals } = goalsOfSession(session, snapshot);
    const templateEntries = free ? null : entriesOfTemplateSession(sets, liveSetLogs, goals);

    const setsByExercise = new Map<string, PopulationSet[]>();
    for (const p of sets) pushTo(setsByExercise, p.exerciseId, p);

    for (const [exerciseId, exerciseSets] of setsByExercise) {
      const ordered = exerciseSets.sort((a, b) => inOrder(a.setLog, b.setLog));
      const entries =
        templateEntries ??
        entriesOfFreeSession(ordered, (session.goalSnapshot ?? []).filter((g) => g.exerciseId === exerciseId));

      const rows = ordered.map(({ setLog, exercise }, i) => {
        const own = entries.get(setLog.id);
        return { setLog, exercise, n: i + 1, own, ownTarget: own ? roundTarget(own.goal, own.round) : null };
      });
      const hasFixedTarget = rows.some((row) => row.ownTarget !== null);

      let met = true;
      let time: number | null = null;
      let usedLastKnown = false;
      for (const { setLog, exercise, n, own, ownTarget } of rows) {
        let target = ownTarget;
        if (target === null) {
          // A MAX set stays out beside a set with a target of its own; a set without any
          // target is measured on its own, but only in a free session.
          const readsLastKnown = own?.goal.mode === 'MAX' ? !hasFixedTarget : free;
          const kind = readsLastKnown ? kindOf(setLog, exercise) : null;
          const entry = kind === null ? null : lastKnown.entryBefore(session.startTime, exerciseId, kind);
          target = entry === null ? null : roundTarget(entry, n);
          if (target === null) continue;
          usedLastKnown = true;
        }
        met = met && meetsTarget(setLog, target);
        time = Math.max(time ?? setLog.createdAt, setLog.createdAt);
      }
      if (time === null) continue;
      results.push({ sessionId, exerciseId, met, basis: usedLastKnown ? 'last_known_goal' : basis, time });
    }
  }
  return results;
}
