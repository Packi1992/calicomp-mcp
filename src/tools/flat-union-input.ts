/**
 * Publishes a discriminated union as one flat object (Phase 188, plan 188-02, D-18).
 *
 * The Claude API refuses `oneOf`, `anyOf` and `allOf` at the root of a tool schema, and a single such tool blocks every
 * request of the client. SDK 2 publishes `z.discriminatedUnion(...)` as a root `oneOf`. Only the schema in `tools/list`
 * becomes flat here; `validate` stays the one of the union, so a wrong combination of fields is still rejected before the
 * handler. Because the flat form can no longer show the branches, every field names the branches it belongs to.
 *
 * Exports:
 *   flatUnionInput(union) — the `inputSchema` to register for a tool whose arguments are a discriminated union
 *
 * Guarded by tests/tool-schemas.test.ts, which reads the published schemas of all tools.
 */

import type { StandardSchemaWithJSON } from '@modelcontextprotocol/server';
import type { z } from 'zod';

type JsonObject = Record<string, unknown>;

interface Branch {
  /** The discriminator value that selects this branch. */
  value: string;
  properties: Record<string, JsonObject>;
  required: string[];
  closed: boolean;
}

function toBranch(variant: JsonObject, discriminator: string): Branch {
  const properties = (variant.properties ?? {}) as Record<string, JsonObject>;
  const value = properties[discriminator]?.const;
  if (typeof value !== 'string') {
    throw new Error(`flatUnionInput: a branch has no literal string "${discriminator}"`);
  }
  return {
    value,
    properties,
    required: (variant.required ?? []) as string[],
    closed: variant.additionalProperties === false,
  };
}

/** One field over all branches that have it; differing definitions stay visible as a nested `anyOf`. */
function mergeField(name: string, branches: Branch[]): JsonObject {
  const owners = branches.filter((b) => name in b.properties);
  const definitions = [...new Map(owners.map((b) => [JSON.stringify(b.properties[name]), b.properties[name]])).values()];
  const merged: JsonObject = definitions.length === 1 ? { ...definitions[0] } : { anyOf: definitions };
  if (owners.length === branches.length && owners.every((b) => b.required.includes(name))) return merged;

  const quoted = (list: Branch[]) => list.map((b) => `"${b.value}"`).join(', ');
  const needing = owners.filter((b) => b.required.includes(name));
  const allowing = owners.filter((b) => !b.required.includes(name));
  const belongs = [
    ...(needing.length > 0 ? [`Required for ${quoted(needing)}.`] : []),
    ...(allowing.length > 0 ? [`Optional for ${quoted(allowing)}.`] : []),
    ...(owners.length < branches.length ? ['Not for any other value.'] : []),
  ].join(' ');
  return { ...merged, description: merged.description ? `${String(merged.description)} ${belongs}` : belongs };
}

/** The discriminator as one enum, with the fields of each branch in its description. */
function discriminatorField(discriminator: string, branches: Branch[]): JsonObject {
  const lines = branches.map((b) => {
    const fields = Object.keys(b.properties)
      .filter((name) => name !== discriminator)
      .map((name) => (b.required.includes(name) ? `${name} (required)` : name));
    return `"${b.value}" takes ${fields.length > 0 ? fields.join(', ') : 'no further field'}.`;
  });
  return {
    type: 'string',
    enum: branches.map((b) => b.value),
    description: `Selects which other fields belong together. ${lines.join(' ')}`,
  };
}

export function flatUnionInput<T extends z.ZodDiscriminatedUnion>(
  union: T,
): StandardSchemaWithJSON<z.input<T>, z.output<T>> {
  const std = union['~standard'] as StandardSchemaWithJSON<z.input<T>, z.output<T>>['~standard'];
  const { discriminator } = union.def;

  const input: typeof std.jsonSchema.input = (options) => {
    const { oneOf, ...root } = std.jsonSchema.input(options);
    if (!Array.isArray(oneOf)) throw new Error('flatUnionInput: the union has no branches in its JSON schema');
    const branches = (oneOf as JsonObject[]).map((variant) => toBranch(variant, discriminator));
    const names = [...new Set(branches.flatMap((b) => Object.keys(b.properties)))];
    return {
      ...root,
      type: 'object',
      properties: Object.fromEntries(
        names.map((name) => [
          name,
          name === discriminator ? discriminatorField(name, branches) : mergeField(name, branches),
        ]),
      ),
      required: names.filter((name) => branches.every((b) => b.required.includes(name))),
      ...(branches.every((b) => b.closed) ? { additionalProperties: false } : {}),
    };
  };

  return { '~standard': { ...std, jsonSchema: { ...std.jsonSchema, input } } };
}
