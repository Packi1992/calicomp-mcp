/**
 * Strict decoders of the two envelopes of the released coach profile (protocol §1.3 "Why the
 * coach profile is here"; Phase 188, HIST-09).
 *
 * The plaintext has one exact form per field, so it is compared as text and never parsed:
 * another version, code, key, key order or number form is unreadable. Both decoders answer
 * `'unreadable'` instead of throwing, so no error text can ever carry a value.
 *
 * Exports:
 *   decodeCoachSex, decodeCoachWeight
 *
 * Pure: no I/O, no logging.
 */

import { decrypt } from './crypto.js';

const SEX_PLAINTEXT = /^\{"v":1,"sex":"([mf])"\}$/;
const WEIGHT_PLAINTEXT = /^\{"v":1,"kg":"(\d{3}\.\d{2})"\}$/;

/** The one captured value of an envelope whose plaintext has exactly the form, otherwise `null`. */
function openEnvelope(payload: unknown, keyB64: string, form: RegExp): string | null {
  if (typeof payload !== 'string') return null;
  try {
    return form.exec(decrypt(payload, keyB64))?.[1] ?? null;
  } catch {
    return null;
  }
}

export function decodeCoachSex(payload: unknown, keyB64: string): 'male' | 'female' | 'unreadable' {
  const code = openEnvelope(payload, keyB64, SEX_PLAINTEXT);
  if (code === null) return 'unreadable';
  return code === 'm' ? 'male' : 'female';
}

/** The body weight in kilograms. */
export function decodeCoachWeight(payload: unknown, keyB64: string): number | 'unreadable' {
  const kg = openEnvelope(payload, keyB64, WEIGHT_PLAINTEXT);
  return kg === null ? 'unreadable' : Number(kg);
}
