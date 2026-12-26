/**
 * What the template series (`template-feedback-series.ts`) and Rule H (`half-year-targets.ts`)
 * share about goals: the goal list of a session, the target of a round and the check of a set
 * against it. Protocol §1.3 "Goal snapshot and goal attainment".
 *
 * Which sets are checked, and how rounds are counted, is NOT shared: the series counts only
 * sets with a fixed goal, Rule H also measures `MAX` sets and sets of a free session.
 *
 * Exports:
 *   GoalAttainmentBasis — what a session's goals were read from
 *   goalsOfSession      — the stored goals, else the current goals of the template
 *   roundTarget         — the target of an entry for the n-th set, in the kind of its mode
 *   meetsTarget         — whether a set meets a target
 */

import type { DecryptedSession, DecryptedSetLog, DecryptedSnapshot, SessionGoal } from '../types.js';

/** The basis a session's goal attainment was computed against (D-28/D-29). */
export type GoalAttainmentBasis = 'stored_goals' | 'approximation_current_template';

/** A target in repetitions or in seconds. */
export interface GoalTarget {
  kind: 'REPS' | 'TIME';
  value: number;
}

/** The part of a goal the target of a round is read from. */
export type GoalTargets = Pick<SessionGoal, 'mode' | 'targetReps' | 'targetTimeSeconds' | 'roundTargets'>;

/**
 * Builds the approximation goal list (D-29) from the template's CURRENT, live
 * template-exercises — used only when the session carries no stored goal snapshot. Mirrors
 * `SessionGoal`'s own field names; `roundTargets` is passed through unchanged (same shape as
 * `SessionGoalRoundTarget`). A deleted entry gives no goal; whether the template itself is
 * deleted is not asked.
 */
function buildApproximationGoals(
  session: DecryptedSession,
  snapshot: Pick<DecryptedSnapshot, 'templateExercises'>,
): SessionGoal[] {
  if (session.templateId === undefined) return [];
  return snapshot.templateExercises
    .filter((te) => te.templateId === session.templateId && te.deletedAt == null)
    .map((te) => ({
      workoutExerciseId: te.id,
      exerciseId: te.exerciseId,
      mode: te.mode,
      sets: te.sets,
      targetReps: te.targetReps,
      targetTimeSeconds: te.targetTimeSeconds,
      targetWeight: te.targetWeight,
      roundTargets: te.roundTargets,
    }));
}

/** The goals of a session: the stored ones (`tg`), else the template's current ones. */
export function goalsOfSession(
  session: DecryptedSession,
  snapshot: Pick<DecryptedSnapshot, 'templateExercises'>,
): { basis: GoalAttainmentBasis; goals: SessionGoal[] } {
  const stored = session.goalSnapshot ?? null;
  return stored !== null
    ? { basis: 'stored_goals', goals: stored }
    : { basis: 'approximation_current_template', goals: buildApproximationGoals(session, snapshot) };
}

/**
 * The target of `goal` for its `round`-th set (from 1): the round's own target where one
 * exists, otherwise the entry's. `null` for `MAX`, any other mode, or an entry without a
 * target of its mode.
 */
export function roundTarget(goal: GoalTargets, round: number): GoalTarget | null {
  const row = goal.roundTargets?.find((r) => r.round === round);
  if (goal.mode === 'REPS') {
    const value = row?.targetReps ?? goal.targetReps;
    return value !== undefined ? { kind: 'REPS', value } : null;
  }
  if (goal.mode === 'TIME') {
    const value = row?.targetTimeSeconds ?? goal.targetTimeSeconds;
    return value !== undefined ? { kind: 'TIME', value } : null;
  }
  return null;
}

/** Whether a set meets a target. An absent value does not meet it; weight is never part of it. */
export function meetsTarget(
  setLog: Pick<DecryptedSetLog, 'completedReps' | 'completedTimeSeconds'>,
  target: GoalTarget,
): boolean {
  const value = target.kind === 'REPS' ? setLog.completedReps : setLog.completedTimeSeconds;
  return value !== null && value >= target.value;
}
