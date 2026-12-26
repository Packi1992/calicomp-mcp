/**
 * The strict decoders of the released coach profile (protocol §1.3 "Why the coach profile is
 * here"; Phase 188, HIST-09) against the corpus section `coachProfileCipher`. The app encrypts
 * the same vectors. The section also pins that both values of a field have the same length, so
 * the ciphertext does not tell which one it holds.
 */

import { describe, it, expect } from 'vitest';
import { decodeCoachSex, decodeCoachWeight } from '../src/coach-profile-cipher.js';
import { decrypt } from '../src/crypto.js';
import { encryptForTest, OWN_TEST_KEY_B64 } from './own-exercise-fixture.js';
import { loadCoachPlanningVectors } from './shared-vectors.js';

const VECTORS = loadCoachPlanningVectors().coachProfileCipher;
const READABLE = VECTORS.filter((v) => v.expect === undefined);
const REFUSED = VECTORS.filter((v) => v.expect === 'unreadable');
const CODES = { m: 'male', f: 'female' } as const;

const decode = (field: 'sex' | 'weight', payload: unknown, keyB64: string) =>
  field === 'sex' ? decodeCoachSex(payload, keyB64) : decodeCoachWeight(payload, keyB64);

describe('decoding the released coach profile', () => {
  it('covers every vector as readable or to refuse', () => {
    expect(READABLE.length).toBe(4);
    expect(REFUSED.length).toBe(10);
    expect(READABLE.length + REFUSED.length).toBe(VECTORS.length);
  });

  it.each(READABLE)('reads the corpus vector $name', (vector) => {
    const { sex, kg } = vector.expectedDecoded ?? {};
    expect(decode(vector.field, vector.ciphertextJson, vector.keyB64)).toBe(sex === undefined ? kg : CODES[sex]);
    expect(decrypt(vector.ciphertextJson, vector.keyB64)).toBe(vector.expectedPlaintextString);
  });

  it.each(REFUSED)('refuses the corpus vector $name', (vector) => {
    expect(decode(vector.field, vector.ciphertextJson, vector.keyB64)).toBe('unreadable');
  });

  it.each(['sex', 'weight'] as const)('both readable vectors of %s have the same length', (field) => {
    const pair = READABLE.filter((v) => v.field === field);
    expect(pair).toHaveLength(2);
    expect(pair[0].ciphertextJson.length).toBe(pair[1].ciphertextJson.length);
  });

  it('refuses an envelope of the other field and of a foreign key', () => {
    const [sex] = READABLE.filter((v) => v.field === 'sex');
    const [weight] = READABLE.filter((v) => v.field === 'weight');
    const foreignKey = Buffer.alloc(32, 7).toString('base64');
    expect(decodeCoachSex(weight.ciphertextJson, weight.keyB64)).toBe('unreadable');
    expect(decodeCoachWeight(sex.ciphertextJson, sex.keyB64)).toBe('unreadable');
    expect(decodeCoachSex(sex.ciphertextJson, foreignKey)).toBe('unreadable');
    expect(decodeCoachWeight(weight.ciphertextJson, foreignKey)).toBe('unreadable');
  });

  it.each([
    ['another key order', '{"sex":"m","v":1}', '{"kg":"081.50","v":1}'],
    ['a space', '{"v":1, "sex":"m"}', '{"v":1, "kg":"081.50"}'],
    ['a trailing line feed', '{"v":1,"sex":"m"}\n', '{"v":1,"kg":"081.50"}\n'],
  ])('refuses a plaintext with %s', (_name, sex, weight) => {
    expect(decodeCoachSex(encryptForTest(sex), OWN_TEST_KEY_B64)).toBe('unreadable');
    expect(decodeCoachWeight(encryptForTest(weight), OWN_TEST_KEY_B64)).toBe('unreadable');
  });

  it.each([[undefined], [null], [''], ['no json'], ['null'], ['{}'], [42]])('refuses the payload %j', (payload) => {
    expect(decodeCoachSex(payload, OWN_TEST_KEY_B64)).toBe('unreadable');
    expect(decodeCoachWeight(payload, OWN_TEST_KEY_B64)).toBe('unreadable');
  });
});
