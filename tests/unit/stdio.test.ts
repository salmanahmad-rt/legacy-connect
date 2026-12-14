import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { describe, expect, it } from 'vitest';

const cliPath = fileURLToPath(new URL('../../src/cli.ts', import.meta.url));

describe('stdio CLI', () => {
  it('completes the MCP handshake and lists zero tools', async () => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ['--import', 'tsx', cliPath],
      stderr: 'pipe',
    });
    const client = new Client({ name: 'test-client', version: '0.0.0' });
    try {
      await client.connect(transport);
      expect(client.getServerVersion()?.name).toBe('legacy-connect');
      const { tools } = await client.listTools();
      expect(tools).toEqual([]);
    } finally {
      await client.close();
    }
  }, 30_000);
});
