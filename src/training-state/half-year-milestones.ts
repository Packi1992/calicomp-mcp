/**
 * Chains, reached exercises and milestones of Rule H (protocol §1.11 "Chains and rungs",
 * "When a stage is reached", "Milestone"; Phase 188).
 *
 * Exports:
 *   ChainStage, chainStageOf — start and stage of an exercise, read from `easierVariantId`
 *   Milestone                — a stage reached in the running window, higher than before it
 *   computeMilestones        — at most one milestone per chain, sorted by the start's id
 *
 * Pure: no I/O, no logging, reads no clock.
 */

import { compareCodeUnits, type HalfYearBasis, type SessionTarget } from './half-year-targets.js';
import type { CatalogExercise } from '../types.js';

export interface ChainStage {
  /** The id of the easiest exercise; it identifies the chain. */
  start: string;
  /** 1 for the start, one more per easier step. */
  stage: number;
}

export interface Milestone {
  start: string;
  /** The highest stage reached before the running window; `null` when there was none. */
  from: number | null;
  fromExerciseId: string | null;
  to: number;
  toExerciseId: string;
  reachedAt: number;
  basis: HalfYearBasis;
}

/** From the strongest to the weakest; a milestone takes the weaker of its two sessions. */
const BASIS_ORDER: readonly HalfYearBasis[] = ['stored_goals', 'approximation_current_template', 'last_known_goal'];

/** An exercise is reached when this many different sessions meet its target. */
const SESSIONS_TO_REACH = 2;

/**
 * Start and stage of an exercise. `null` without a chain (no easier neighbour and no harder
 * link) and for a walk that meets an exercise twice, so a cycle in the links ends here. An
 * easier exercise that is missing or deleted counts as none.
 */
export function chainStageOf(
  exerciseId: string,
  catalogById: ReadonlyMap<string, CatalogExercise>,
): ChainStage | null {
  const visited = new Set<string>();
  let current = catalogById.get(exerciseId);
  while (current !== undefined) {
    if (visited.has(current.id)) return null;
    visited.add(current.id);
    const easier: CatalogExercise | undefined =
      current.easierVariantId != null ? catalogById.get(current.easierVariantId) : undefined;
    if (easier === undefined) {
      if (visited.size === 1 && current.harderVariantId == null) return null;
      return { start: current.id, stage: visited.size };
    }
    current = easier;
  }
  return null;
}

interface ReachedExercise {
  exerciseId: string;
  stage: number;
  reachedAt: number;
  basis: HalfYearBasis;
}

/** The highest stage; on a shared stage the smaller `reachedAt`, then the smaller id. */
function highest(reached: ReachedExercise[]): ReachedExercise | undefined {
  return [...reached].sort(
    (a, b) => b.stage - a.stage || a.reachedAt - b.reachedAt || compareCodeUnits(a.exerciseId, b.exerciseId),
  )[0];
}

export function computeMilestones(
  targets: SessionTarget[],
  catalogById: ReadonlyMap<string, CatalogExercise>,
  runningSince: number,
): Milestone[] {
  const metByExercise = new Map<string, SessionTarget[]>();
  for (const target of targets) {
    if (!target.met) continue;
    const list = metByExercise.get(target.exerciseId);
    if (list === undefined) metByExercise.set(target.exerciseId, [target]);
    else list.push(target);
  }

  const reachedByChain = new Map<string, ReachedExercise[]>();
  for (const [exerciseId, met] of metByExercise) {
    if (met.length < SESSIONS_TO_REACH) continue;
    const chain = chainStageOf(exerciseId, catalogById);
    if (chain === null) continue;
    const deciding = met
      .sort((a, b) => a.time - b.time || compareCodeUnits(a.sessionId, b.sessionId))
      .slice(0, SESSIONS_TO_REACH);
    const reached: ReachedExercise = {
      exerciseId,
      stage: chain.stage,
      reachedAt: deciding[SESSIONS_TO_REACH - 1].time,
      basis: BASIS_ORDER[Math.max(...deciding.map((t) => BASIS_ORDER.indexOf(t.basis)))],
    };
    const list = reachedByChain.get(chain.start);
    if (list === undefined) reachedByChain.set(chain.start, [reached]);
    else list.push(reached);
  }

  const milestones: Milestone[] = [];
  for (const [start, reached] of reachedByChain) {
    const from = highest(reached.filter((r) => r.reachedAt < runningSince));
    const to = highest(reached);
    if (to === undefined || (from !== undefined && to.stage <= from.stage)) continue;
    milestones.push({
      start,
      from: from?.stage ?? null,
      fromExerciseId: from?.exerciseId ?? null,
      to: to.stage,
      toExerciseId: to.exerciseId,
      reachedAt: to.reachedAt,
      basis: to.basis,
    });
  }
  return milestones.sort((a, b) => compareCodeUnits(a.start, b.start));
}
