import { readFileSync } from 'node:fs';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

// src/ and dist/ both sit one level below the package root.
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  version: string;
};

export const SERVER_NAME = 'legacy-connect';
export const SERVER_VERSION = pkg.version;

/**
 * Creates the MCP server. Declaring the tools capability up front installs the
 * tools/list handler, so clients get an empty list rather than "method not found"
 * while no tools are registered.
 */
export function createServer(): McpServer {
  return new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    { capabilities: { tools: { listChanged: true } } },
  );
}
