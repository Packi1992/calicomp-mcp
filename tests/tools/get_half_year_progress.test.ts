/**
 * Tests for src/tools/get_half_year_progress.ts (Phase 188, HIST-07) and its
 * `GetHalfYearProgressSchema` (src/schemas.ts).
 *
 * The numbers of Rule H are pinned by tests/training-state/half-year-*.test.ts. This file
 * checks what the tool makes of them: corpus vectors from the snapshot to the answer of the
 * registered handler, the comparison with the catalog state of the app, the sentences for a
 * missing half-year, and what `include` adds.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { McpServer } from '@modelcontextprotocol/server';

// Module mock, hoisted before the static imports by Vitest.
vi.mock('../../src/cache.js');

import * as cacheModule from '../../src/cache.js';
import { GetHalfYearProgressSchema } from '../../src/schemas.js';
import { registerToolGetHalfYearProgress } from '../../src/tools/get_half_year_progress.js';
import { TRAINING_TIMEZONE_SETTING_KEY } from '../../src/training-state/time-zone.js';
import { EMPTY_DECODE_REPORT } from '../../src/read-guard.js';
import { halfYearCatalog, halfYearSnapshot, loadCoachPlanningVectors, type HalfYearDatabase } from '../shared-vectors.js';
import type { CatalogExercise, DecodeReport, DecryptedSnapshot, UnreadableRow } from '../../src/types.js';

const CFG = { pat: 'calicomp_pat_test_secret', keyB64: 'AAAA', serverUrl: 'https://example.test' };
const FINGERPRINT_KEY = 'half_year_fingerprint';

const CORPUS = loadCoachPlanningVectors();

function vectorNamed(name: string) {
  const vector = CORPUS.halfYearProgress.find((v) => v.name === name);
  if (vector === undefined) throw new Error(`NICHT GEMESSEN: corpus vector ${name} is missing`);
  return vector;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Body = any;

interface Setup {
  settings?: DecryptedSnapshot['settings'];
  report?: DecodeReport;
  catalog?: CatalogExercise[];
}

/** Calls the registered handler with the database of a vector at the time of the vector. */
async function call(
  vector: HalfYearDatabase & { nowMs: number },
  args: Record<string, unknown> = {},
  setup: Setup = {},
): Promise<{ isError?: boolean; text: string; body: Body }> {
  vi.setSystemTime(vector.nowMs);
  vi.mocked(cacheModule.getSnapshot).mockResolvedValue({
    snapshot: { ...halfYearSnapshot(vector), settings: setup.settings ?? [] },
    catalog: setup.catalog ?? halfYearCatalog(vector),
    profile: { userId: 'u', email: 'test@example.com', displayName: 'T', avatarUrl: '', isPremium: false, createdAt: 0 },
    fetchedAt: vector.nowMs,
    ...(setup.report ? { decodeReport: setup.report } : {}),
  });
  const server = new McpServer({ name: 'test', version: '0.1.0' });
  registerToolGetHalfYearProgress(server, CFG);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const result = await (server as any)._registeredTools['get_half_year_progress'].handler(args);
  const text = result.content[0].text as string;
  return { isError: result.isError, text, body: result.isError ? undefined : JSON.parse(text) };
}

const zoneRow = (value: string) => ({ key: TRAINING_TIMEZONE_SETTING_KEY, type: 's', value });
const stateRow = (value: string) => ({ key: FINGERPRINT_KEY, type: 's', value });

function reportWith(unreadable: UnreadableRow[], encrypted: Partial<DecodeReport['encryptedCount']>): DecodeReport {
  return { ...EMPTY_DECODE_REPORT, unreadable, encryptedCount: { ...EMPTY_DECODE_REPORT.encryptedCount, ...encrypted } };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.mocked(cacheModule.getSnapshot).mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('GetHalfYearProgressSchema', () => {
  it('accepts no argument, both values of include and a language', () => {
    expect(GetHalfYearProgressSchema.safeParse({}).success).toBe(true);
    expect(GetHalfYearProgressSchema.safeParse({ include: ['weekly', 'exercises'], lang: 'de' }).success).toBe(true);
  });

  it('rejects an unknown value of include', () => {
    expect(GetHalfYearProgressSchema.safeParse({ include: ['targets'] }).success).toBe(false);
    expect(GetHalfYearProgressSchema.safeParse({ include: 'weekly' }).success).toBe(false);
  });
});

describe('get_half_year_progress: from the snapshot to the answer', () => {
  it('answers a corpus vector with its loads, directions, groups and coverage', async () => {
    const vector = vectorNamed('stretch-only-mixed-and-no-axis');
    const { body, isError } = await call(vector);
    expect(isError).toBeUndefined();
    for (const group of ['muscles', 'strength', 'mobility'] as const) {
      const expected = vector.expected[group] ?? {};
      expect(Object.keys(expected).length, `NICHT GEMESSEN: ${group}`).toBeGreaterThan(0);
      for (const [key, change] of Object.entries(expected)) {
        const actual = body[group][key];
        expect.soft(actual.running, `${group}.${key}`).toBe(change.running);
        expect.soft(actual.comparison, `${group}.${key}`).toBe(change.comparison);
        expect.soft(actual.direction, `${group}.${key}`).toBe(change.direction);
        if (change.relativeChange === null) expect.soft(actual.relativeChange, `${group}.${key}`).toBeNull();
        else expect.soft(actual.relativeChange, `${group}.${key}`).toBeCloseTo(change.relativeChange, 6);
      }
    }
    expect(body.coverage).toEqual(vector.expected.coverage);
    expect(body.windows.running).toEqual({ from: vector.nowMs - 15_724_800_000, to: vector.nowMs });
    expect(body.windows.comparison).toEqual({
      from: vector.nowMs - 31_449_600_000,
      to: vector.nowMs - 15_724_800_000,
    });
  });

  it('shows both shares of performance beside the load of a muscle', async () => {
    const vector = vectorNamed('performance-direction-and-share-per-muscle');
    const { body } = await call(vector);
    const shares = vector.expected.performance?.muscles.chest;
    expect(body.muscles.chest.improvingShare).toBeCloseTo(shares?.improvingShare ?? NaN, 6);
    expect(body.muscles.chest.judgedShare).toBeCloseTo(shares?.judgedShare ?? NaN, 6);
    expect(body.muscles.quads).toMatchObject({ improvingShare: null, judgedShare: null });
  });

  it('leaves the weekly series and the exercises out until they are asked for', async () => {
    const vector = vectorNamed('performance-direction-and-share-per-muscle');
    const summary = (await call(vector)).body;
    expect(summary).not.toHaveProperty('weekly');
    expect(summary).not.toHaveProperty('exercises');

    const { body } = await call(vector, { include: ['exercises'] });
    expect(body).not.toHaveProperty('weekly');
    const byId = Object.fromEntries(body.exercises.map((e: Body) => [e.exerciseId, { metric: e.metric, direction: e.direction }]));
    expect(byId).toEqual(vector.expected.performance?.exercises);
  });

  it.each(CORPUS.halfYearWeekly)('returns the weekly series of the corpus vector $name', async (vector) => {
    const zone = vector.timeZoneId;
    const { body } = await call(vector, { include: ['weekly'] }, { settings: [zoneRow(zone)] });
    for (const window of ['running', 'comparison'] as const) {
      for (const [muscle, weeks] of Object.entries(vector.expected[window])) {
        expect.soft(body.weekly[window][muscle] ?? [], `${window}.${muscle}`).toEqual(weeks);
      }
    }
    expect(body.weekly.timeZoneId).toBe(zone);
  });
});

describe('get_half_year_progress: stages and names', () => {
  it('marks a first stage and an approximated target as estimated, named in the language of the call', async () => {
    const vector = vectorNamed('milestone-basis-approximation-current-template');
    const [milestone] = vector.expected.milestones ?? [];
    const catalog = halfYearCatalog(vector).map((ex) =>
      ex.id === milestone.toExerciseId
        ? { ...ex, nameEn: 'Tuck hold', translations: [{ languageCode: 'de', name: 'Gehockter Halt', description: null }] }
        : ex,
    ) as CatalogExercise[];
    const { body } = await call(vector, { lang: 'de' }, { catalog });
    expect(body.milestones).toHaveLength(1);
    expect(body.milestones[0]).toMatchObject({
      from: null,
      to: { stage: milestone.to, exerciseId: milestone.toExerciseId, exerciseName: 'Gehockter Halt' },
      reachedAt: milestone.reachedAt,
      basis: 'approximation_current_template',
      estimated: true,
    });
  });

  it('names every exercise of the performance list', async () => {
    const vector = vectorNamed('performance-direction-and-share-per-muscle');
    const catalog = halfYearCatalog(vector).map((ex, i) => ({
      ...ex, nameEn: `Exercise ${i}`, translations: [{ languageCode: 'de', name: `Übung ${i}` }],
    })) as CatalogExercise[];
    const { body } = await call(vector, { include: ['exercises'], lang: 'de' }, { catalog });
    expect(body.exercises.length).toBeGreaterThan(0);
    for (const exercise of body.exercises) {
      expect(exercise.exerciseName).toBe(`Übung ${catalog.findIndex((ex) => ex.id === exercise.exerciseId)}`);
    }
  });

  it('marks every basis except stored goals as estimated', async () => {
    const seen = new Set<string>();
    for (const vector of CORPUS.halfYearProgress) {
      if (!vector.expected.milestones?.length) continue;
      const { body } = await call(vector);
      expect(body.milestones, vector.name).toHaveLength(vector.expected.milestones.length);
      vector.expected.milestones.forEach((expected, i) => {
        const actual = body.milestones[i];
        seen.add(expected.basis);
        expect.soft(actual.basis, vector.name).toBe(expected.basis);
        expect.soft(actual.estimated, vector.name).toBe(expected.basis !== 'stored_goals');
        expect.soft(actual.from?.stage ?? null, vector.name).toBe(expected.from);
        expect.soft(actual.from?.exerciseId ?? null, vector.name).toBe(expected.fromExerciseId);
      });
    }
    expect([...seen].sort(), 'NICHT GEMESSEN: a basis is missing').toEqual([
      'approximation_current_template',
      'last_known_goal',
      'stored_goals',
    ]);
  });
});

describe('get_half_year_progress: the catalog state of the app', () => {
  const older = vectorNamed('fingerprint-older-catalog-state');
  const newer = vectorNamed('fingerprint-newer-catalog-state');

  it('says same when the app computed with the same state', async () => {
    const { body } = await call(newer, {}, { settings: [stateRow(newer.expected.fingerprint as string)] });
    expect(body.catalogMatch).toBe('same');
    expect(body.fingerprint).toBe(newer.expected.fingerprint);
    expect(body).not.toHaveProperty('appFingerprint');
  });

  it('says different with both states and still computes', async () => {
    const { body } = await call(newer, {}, { settings: [stateRow(older.expected.fingerprint as string)] });
    expect(body.catalogMatch).toBe('different');
    expect(body.fingerprint).toBe(newer.expected.fingerprint);
    expect(body.appFingerprint).toBe(older.expected.fingerprint);
    for (const [key, change] of Object.entries(newer.expected.muscles ?? {})) {
      expect.soft(body.muscles[key].running, key).toBe(change.running);
    }
  });

  it('says unknown when the state of the app is missing, unreadable or not a fingerprint', async () => {
    const row: UnreadableRow = { entity: 'setting', id: 'set-1', reason: 'decrypt_failed', key: FINGERPRINT_KEY };
    const answers = [
      await call(newer),
      await call(newer, {}, { report: reportWith([row], { setting: 1 }) }),
      await call(newer, {}, { settings: [stateRow('not a fingerprint')] }),
    ];
    for (const { body } of answers) {
      expect(body.catalogMatch).toBe('unknown');
      expect(body.fingerprint).toBe(newer.expected.fingerprint);
      expect(body).not.toHaveProperty('appFingerprint');
    }
    expect(answers[1].body.unreadable).toEqual([row]);
  });
});

describe('get_half_year_progress: missing data', () => {
  const directionsOf = (body: Body): string[] =>
    ['muscles', 'strength', 'mobility'].flatMap((g) => Object.values(body[g]).map((c) => (c as Body).direction));

  it('says that there is no training at all and names no direction', async () => {
    const { body, isError } = await call(vectorNamed('empty-history'));
    expect(isError).toBeUndefined();
    expect(body.notes).toEqual([expect.stringContaining('No finished training in the last 52 weeks')]);
    expect(new Set(directionsOf(body))).toEqual(new Set(['not_measured']));
    expect(body.milestones).toEqual([]);
  });

  it('says that the comparison is missing instead of naming a direction', async () => {
    const vector = vectorNamed('empty-comparison-window');
    const { body } = await call(vector);
    expect(body.notes).toEqual([expect.stringContaining('The comparison is missing')]);
    expect(new Set(directionsOf(body))).toEqual(new Set(['not_measured']));
    expect(body.muscles.chest.running).toBe(vector.expected.muscles?.chest.running);
  });

  it('says that an incomplete comparison makes the running half-year look like more', async () => {
    const { body } = await call(vectorNamed('data-begins-seven-days-after-the-window-start'));
    expect(body.comparisonPartial).toBe(true);
    expect(body.notes).toEqual([expect.stringContaining('The comparison is incomplete')]);
  });

  it('adds no note to a complete comparison', async () => {
    const { body } = await call(vectorNamed('data-begins-just-within-the-first-seven-days'));
    expect(body.comparisonPartial).toBe(false);
    expect(body.notes).toEqual([]);
  });
});

describe('get_half_year_progress: unreadable rows', () => {
  const vector = CORPUS.halfYearWeekly[0];
  const setRow: UnreadableRow = { entity: 'setLog', id: 'sl-x', reason: 'decrypt_failed' };
  const zoneUnreadable: UnreadableRow = {
    entity: 'setting',
    id: 'set-tz',
    reason: 'decrypt_failed',
    key: TRAINING_TIMEZONE_SETTING_KEY,
  };

  it('reports single unreadable sets and still computes', async () => {
    const { body } = await call(vector, {}, { report: reportWith([setRow], { setLog: 9 }) });
    expect(body.unreadable).toEqual([setRow]);
    expect(body.coverage.running.totalSets).toBeGreaterThan(0);
  });

  it.each(['session', 'setLog'] as const)('refuses when every encrypted %s row fails to decrypt', async (entity) => {
    const { isError, text } = await call(vector, {}, { report: reportWith([{ ...setRow, entity }], { [entity]: 1 }) });
    expect(isError).toBe(true);
    expect(text).toContain('Half-year progress error');
    expect(text).not.toContain(CFG.pat);
  });

  it('loses only the weekly series to an unreadable time zone', async () => {
    const { body, isError } = await call(
      vector,
      { include: ['weekly', 'exercises'] },
      { report: reportWith([zoneUnreadable], { setting: 1 }) },
    );
    expect(isError).toBeUndefined();
    expect(body.weekly).toBeNull();
    expect(body.weeklyUnavailableReason).toBe('time_zone_unreadable');
    expect(body.exercises.length).toBeGreaterThan(0);
    expect(body.coverage.running.totalSets).toBeGreaterThan(0);
  });

  it('loses only the weekly series to a missing or unknown time zone', async () => {
    for (const settings of [[], [zoneRow('Mars/Olympus_Mons')]]) {
      const { body, isError } = await call(vector, { include: ['weekly'] }, { settings });
      expect(isError).toBeUndefined();
      expect(body.weekly).toBeNull();
      expect(body.weeklyUnavailableReason).toBe('time_zone_not_available');
    }
  });
});
