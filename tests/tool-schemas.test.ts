/**
 * The input schemas as a client sees them: src/index.ts runs in-process on an in-memory transport, and every schema comes
 * from `tools/list`, never from the zod source (Phase 188, plan 188-02, D-18).
 *
 * The Claude API refuses a request when one tool schema has `oneOf`, `anyOf` or `allOf` at its root, so a single tool
 * would block the whole client (https://github.com/anthropics/claude-code/issues/40075). SDK 2 publishes a discriminated
 * union exactly like that; `flatUnionInput` publishes it flat, and the arguments are still checked against the union.
 *
 * The network is the only mocked boundary: `fetch` rejects, so valid arguments end in the error of the tool's own handler.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { InMemoryTransport } from '@modelcontextprotocol/server';

const link = vi.hoisted(() => ({ serverSide: undefined as unknown }));

vi.mock('@modelcontextprotocol/server/stdio', () => ({
  StdioServerTransport: function StdioServerTransport() {
    return link.serverSide;
  },
}));

const MIN_TOOLS = 23;
const ROOT_COMPOUNDS = ['oneOf', 'anyOf', 'allOf'] as const;

interface PublishedSchema {
  type?: unknown;
  properties?: Record<string, { enum?: string[]; description?: string }>;
  required?: string[];
}
interface PublishedTool {
  name: string;
  inputSchema: PublishedSchema;
}
interface CallResult {
  isError?: boolean;
  content: { type: string; text: string }[];
}
interface RpcMessage {
  id?: number;
  result?: unknown;
  error?: { code: number; message: string };
}

/** One line per violation, each naming its tool. */
function rootViolations(tools: PublishedTool[]): string[] {
  return tools.flatMap(({ name, inputSchema }) => [
    ...(inputSchema.type === 'object' ? [] : [`${name}: type ${JSON.stringify(inputSchema.type)}`]),
    ...ROOT_COMPOUNDS.filter((key) => key in inputSchema).map((key) => `${name}: ${key}`),
  ]);
}

const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
const pending = new Map<number, (message: RpcMessage) => void>();
const fetchMock = vi.fn(async () => {
  throw new Error('network is closed in this test');
});
let nextId = 1;
let tmp: string;
let tools: PublishedTool[];

async function request<T>(method: string, params: Record<string, unknown>): Promise<T> {
  const id = nextId++;
  const answer = new Promise<RpcMessage>((resolve) => pending.set(id, resolve));
  await clientSide.send({ jsonrpc: '2.0', id, method, params });
  const message = await answer;
  if (message.error) throw new Error(`${method}: ${message.error.code} ${message.error.message}`);
  return message.result as T;
}

async function call(name: string, args: Args): Promise<{ text: string; reachedNetwork: boolean }> {
  fetchMock.mockClear();
  const result = await request<CallResult>('tools/call', { name, arguments: args });
  return { text: result.content.map((c) => c.text).join('\n'), reachedNetwork: fetchMock.mock.calls.length > 0 };
}

function published(name: string): PublishedSchema {
  const tool = tools.find((t) => t.name === name);
  if (!tool) throw new Error(`NICHT GEMESSEN: ${name} is not in tools/list`);
  return tool.inputSchema;
}

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'calicomp-tool-schemas-'));
  // The start prunes old export files under the temp directory; it must only ever see this one.
  vi.stubEnv('TMPDIR', tmp);
  vi.stubEnv('CALICOMP_EXPORT_DIR', undefined);
  vi.stubEnv('CALICOMP_PAT', 'calicomp_pat_test');
  vi.stubEnv('CALICOMP_KEY', 'AAAA');
  vi.stubEnv('CALICOMP_SERVER_URL', 'https://example.test');
  vi.stubGlobal('fetch', fetchMock);
  link.serverSide = serverSide;
  clientSide.onmessage = (message) => {
    const { id } = message as RpcMessage;
    if (id !== undefined) pending.get(id)?.(message as RpcMessage);
  };
  await clientSide.start();
  await import('../src/index.js');
  await request('initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'tool-schemas-test', version: '0.0.0' },
  });
  await clientSide.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  tools = (await request<{ tools: PublishedTool[] }>('tools/list', {})).tools;
});

afterAll(async () => {
  await clientSide.close();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(tmp, { recursive: true, force: true });
});

describe('published input schemas', () => {
  it('every tool has an object root without oneOf, anyOf or allOf', () => {
    expect(tools.length, 'NICHT GEMESSEN: tools/list returned too few tools').toBeGreaterThanOrEqual(MIN_TOOLS);
    expect(rootViolations(tools)).toStrictEqual([]);
  });

  it('a planted compound or non-object root is reported with the name of its tool', () => {
    const planted = [
      ...ROOT_COMPOUNDS.map((key) => ({ name: `planted_${key}`, inputSchema: { type: 'object', [key]: [] } })),
      { name: 'planted_untyped', inputSchema: {} },
      { name: 'planted_clean', inputSchema: { type: 'object', properties: {} } },
    ];
    expect(rootViolations(planted)).toStrictEqual([
      'planted_oneOf: oneOf',
      'planted_anyOf: anyOf',
      'planted_allOf: allOf',
      'planted_untyped: type undefined',
    ]);
  });
});

const ID = '11111111-1111-4111-8111-111111111111';
const DAY = '2026-01-05';
const why = { rationale: 'test' };

type Args = Record<string, unknown>;
interface UnionTool {
  tool: string;
  discriminator: string;
  required: string[];
  fields: string[];
  valid: Args[];
  mixed: Args[];
}

describe.each<UnionTool>([
  {
    tool: 'get_stats',
    discriminator: 'by',
    required: ['by'],
    fields: ['by', 'exerciseId', 'lang', 'muscle'],
    valid: [{ by: 'exercise', exerciseId: ID }, { by: 'muscle', muscle: 'back' }, { by: 'capabilities' }],
    mixed: [
      { by: 'exercise', muscle: 'back' },
      { by: 'muscle', exerciseId: ID },
      { by: 'capabilities', muscle: 'back' },
    ],
  },
  {
    tool: 'get_progress',
    discriminator: 'kind',
    required: ['kind'],
    fields: ['exerciseId', 'kind', 'lang', 'outputFile', 'points', 'sessionKind', 'templateId'],
    valid: [{ kind: 'exercise', exerciseId: ID }, { kind: 'format', templateId: ID }],
    mixed: [
      { kind: 'format', exerciseId: ID },
      { kind: 'format', sessionKind: 'template' },
    ],
  },
  {
    tool: 'propose_planned_update',
    discriminator: 'intent',
    required: ['intent', 'rationale'],
    fields: [
      'chainSuggestionId', 'cutoffDate', 'date', 'intent', 'newDate', 'newRecurrenceRule', 'newTime', 'occurrenceDate',
      'rationale', 'recurrenceRule', 'rootId', 'scope', 'templateId', 'time',
    ],
    valid: [
      { intent: 'move_occurrence', rootId: ID, occurrenceDate: DAY, newDate: DAY, ...why },
      { intent: 'cancel_occurrence', rootId: ID, occurrenceDate: DAY, ...why },
      { intent: 'schedule_workout', templateId: ID, date: DAY, ...why },
      { intent: 'change_series_rule', rootId: ID, scope: 'whole_series', newRecurrenceRule: 'FREQ=DAILY', ...why },
    ],
    mixed: [
      { intent: 'move_occurrence', templateId: ID, date: DAY, ...why },
      { intent: 'cancel_occurrence', rootId: ID, newDate: DAY, ...why },
      { intent: 'schedule_workout', rootId: ID, occurrenceDate: DAY, ...why },
      { intent: 'change_series_rule', rootId: ID, occurrenceDate: DAY, ...why },
    ],
  },
])('$tool, a union published flat', ({ tool, discriminator, required, fields, valid, mixed }) => {
  it('publishes the fields of every branch and requires only the common ones', () => {
    const schema = published(tool);
    expect(Object.keys(schema.properties ?? {}).sort()).toStrictEqual(fields);
    expect([...(schema.required ?? [])].sort()).toStrictEqual(required);
    const branches = valid.map((args) => args[discriminator]);
    expect(schema.properties?.[discriminator].enum).toStrictEqual(branches);
  });

  it('tells for every field of a single branch which branch it belongs to', () => {
    const properties = published(tool).properties ?? {};
    for (const args of valid) {
      const branch = String(args[discriminator]);
      for (const field of Object.keys(args).filter((key) => key !== discriminator && !required.includes(key))) {
        expect(properties[field]?.description, `${field} under ${branch}`).toContain(`"${branch}"`);
      }
    }
  });

  it.each<Args>(valid)('runs the handler for %j', async (args) => {
    const { text, reachedNetwork } = await call(tool, args);
    expect(text).not.toContain('Input validation error');
    expect(reachedNetwork).toBe(true);
  });

  it.each<Args>(mixed)('rejects the mixed branches %j before the handler', async (args) => {
    const { text, reachedNetwork } = await call(tool, args);
    expect(text).toContain('Input validation error');
    expect(reachedNetwork).toBe(false);
  });
});
