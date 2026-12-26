/**
 * get_profile — user profile read tool.
 *
 * Returns the authenticated user's profile object from the cache (sourced from the PAT-authed
 * GET /api/mcp/profile endpoint added in Phase 120-03) and beside it `coachProfile`: sex and
 * body weight, only while the athlete has released them (Phase 188, HIST-09, protocol §1.3).
 * That part is fetched anew on every call and never cached, so a release that was switched off
 * is gone with the next call.
 *
 * Exports:
 *   getProfile(profile, coachProfile) — pure function
 *   registerToolGetProfile(server, cfg) — registers the tool with the MCP server
 *
 * Security (threat model):
 *   T-120-20: catch → { isError:true }; profile fields are the user's own data returned
 *             intentionally; never include key/PAT in error text.
 *   T-188-28: values only when the server says `shared: true`; envelopes that come along with
 *             `shared: false` are discarded unopened.
 *   T-120-21: no console.* anywhere — stdout is JSON-RPC only; ESLint enforces this.
 *
 * Patterns: RESEARCH.md §Tool Registration API, PATTERNS.md §get_profile (lines 282–303)
 */

import type { McpServer } from '@modelcontextprotocol/server';
import { GetProfileSchema } from '../schemas.js';
import { getSnapshot } from '../cache.js';
import { decodeCoachSex, decodeCoachWeight } from '../coach-profile-cipher.js';
import { fetchCoachProfile, HttpError } from '../http.js';
import type { CoachProfile, CoachProfileResponse, UserProfileResponse } from '../types.js';

/** Every field of the cached profile unchanged, plus what the server just said about the coach profile. */
export function getProfile(
  profile: UserProfileResponse,
  coachProfile: CoachProfile,
): UserProfileResponse & { coachProfile: CoachProfile } {
  return { ...profile, coachProfile };
}

// ---------------------------------------------------------------------------
// Coach profile: from the fetch to one of the four states
// ---------------------------------------------------------------------------

/** `null` means the athlete gave no value; everything that is no readable entry is `unreadable`. */
function readEntry<T>(entry: unknown, decode: (payload: unknown) => T): { value: T | 'not_given'; editedAt: number | null } {
  if (entry === null) return { value: 'not_given', editedAt: null };
  const { payload, editedAt } = Object(entry) as { payload?: unknown; editedAt?: unknown };
  return { value: decode(payload), editedAt: typeof editedAt === 'number' ? editedAt : null };
}

async function loadCoachProfile(cfg: { pat: string; keyB64: string; serverUrl: string }): Promise<CoachProfile> {
  let answer: CoachProfileResponse | null;
  try {
    answer = await fetchCoachProfile(cfg);
    if (answer === null) return { status: 'server_without_coach_profile' };
    if (typeof answer.shared !== 'boolean') return { status: 'unavailable' };
  } catch (err) {
    // A rejected PAT concerns the whole tool; any other failure only this part.
    if (err instanceof HttpError && err.status === 401) throw err;
    return { status: 'unavailable' };
  }
  if (!answer.shared) return { status: 'not_shared' };
  const sex = readEntry(answer.sex, (payload) => decodeCoachSex(payload, cfg.keyB64));
  const weight = readEntry(answer.weight, (payload) => decodeCoachWeight(payload, cfg.keyB64));
  return {
    status: 'shared',
    sex: sex.value,
    sexEditedAt: sex.editedAt,
    bodyWeightKg: weight.value,
    bodyWeightEditedAt: weight.editedAt,
  };
}

// ---------------------------------------------------------------------------
// Tool registration — used by src/index.ts (Phase 120-07)
// ---------------------------------------------------------------------------

/**
 * Register the `get_profile` tool with the MCP server.
 *
 * Naming convention (expected by 120-07 index.ts wiring):
 *   registerToolGetProfile(server, { pat, keyB64, serverUrl })
 *
 * @param server  McpServer instance.
 * @param cfg     Runtime config: PAT, encryption key, server base URL.
 */
export function registerToolGetProfile(
  server: McpServer,
  cfg: { pat: string; keyB64: string; serverUrl: string },
): void {
  const { pat, keyB64, serverUrl } = cfg;

  server.registerTool(
    'get_profile',
    {
      title:       'Get User Profile',
      description:
        'Return the authenticated user\'s profile: email, displayName, avatarUrl, ' +
        'isPremium, and account createdAt epoch, plus coachProfile: sex and body weight, which the ' +
        'athlete releases for the coach in the app under Settings, Profile with the switch "Coach may ' +
        'read profile" (German: "Coach darf Profil lesen"). No tool can switch it on or off; when you ' +
        'need the values, tell the athlete where the switch is and accept a no. ' +
        'coachProfile.status is "shared" (then sex is "male", "female", "not_given" or "unreadable", and ' +
        'bodyWeightKg is a number, "not_given" or "unreadable", with sexEditedAt and bodyWeightEditedAt ' +
        'in epoch milliseconds or null), "not_shared" (the athlete has not released them), ' +
        '"server_without_coach_profile" (the server is too old for it) or "unavailable" (this one ' +
        'request failed, try again later; it says nothing about the release). Never guess a value from ' +
        'any of these. The state is asked anew on every call, so use the values of the latest call only. ' +
        'Sex and body weight come from encrypted data, every other field from a plaintext endpoint. This ' +
        'tool carries no unreadable list: a value that cannot be decrypted or decoded says "unreadable" ' +
        'in its own place.',
      inputSchema: GetProfileSchema,
      annotations: { readOnlyHint: true },
    },
    async () => {
      try {
        const data   = await getSnapshot(pat, keyB64, serverUrl);
        const result = getProfile(data.profile, await loadCoachProfile(cfg));
        return { content: [{ type: 'text' as const, text: JSON.stringify(result) }] };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: 'text' as const, text: `Profile error: ${(err as Error).message}` }],
        };
      }
    },
  );
}
