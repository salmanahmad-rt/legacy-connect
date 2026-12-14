import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it } from 'vitest';
import pkg from '../../package.json' with { type: 'json' };
import { createServer } from '../../src/server.js';

describe('createServer', () => {
  let client: Client | undefined;

  afterEach(async () => {
    await client?.close();
    client = undefined;
  });

  async function connect(): Promise<Client> {
    const server = createServer();
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: 'test-client', version: '0.0.0' });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    return client;
  }

  it('reports its name and the package version', async () => {
    const c = await connect();
    expect(c.getServerVersion()).toMatchObject({ name: 'legacy-connect', version: pkg.version });
  });

  it('declares the tools capability', async () => {
    const c = await connect();
    expect(c.getServerCapabilities()?.tools).toBeDefined();
  });

  it('lists zero tools', async () => {
    const c = await connect();
    const { tools } = await c.listTools();
    expect(tools).toEqual([]);
  });
});
