/**
 * getSourceLlm: every proposal carries the name of the connected client. The name comes out of a real `initialize`
 * over an in-memory transport, because the SDK marks the accessor as deprecated and an update could drop it silently.
 */

import { InMemoryTransport, McpServer } from '@modelcontextprotocol/server';
import { describe, expect, it } from 'vitest';
import { getSourceLlm } from '../src/source_llm.js';

async function connectedAs(clientInfo: { name: string; version: string }): Promise<McpServer> {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const server = new McpServer({ name: 'test', version: '0.1.0' });
  await server.connect(serverSide);
  const answered = new Promise<void>((resolve) => {
    clientSide.onmessage = () => resolve();
  });
  await clientSide.start();
  await clientSide.send({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo },
  });
  await answered;
  return server;
}

describe('getSourceLlm', () => {
  it('names the connected client with its version', async () => {
    expect(getSourceLlm(await connectedAs({ name: 'claude-code', version: '2.1.0' }))).toBe('claude-code/2.1.0');
  });

  it('cuts a long name to the 64 characters the server stores', async () => {
    expect(getSourceLlm(await connectedAs({ name: 'x'.repeat(80), version: '1' }))).toBe('x'.repeat(64));
  });

  it('says unknown before a client has connected', () => {
    expect(getSourceLlm(new McpServer({ name: 'test', version: '0.1.0' }))).toBe('unknown');
  });
});
