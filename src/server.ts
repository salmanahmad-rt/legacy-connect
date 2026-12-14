import { readFileSync } from 'node:fs';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { Config } from './config.js';
import { buildCatalog } from './schema/catalog.js';
import type { DbSchema } from './schema/types.js';
import { registerDescribeTable } from './tools/describe-table.js';
import { registerListTables } from './tools/list-tables.js';
import { registerSearchSchema } from './tools/search-schema.js';

// src/ and dist/ both sit one level below the package root.
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  version: string;
};

export const SERVER_NAME = 'legacy-connect';
export const SERVER_VERSION = pkg.version;

/**
 * Creates the MCP server with schema tools for the exposed catalog.
 * Throws ConfigError if the config does not match the introspected schema.
 */
export function createServer(options: { config: Config; schema: DbSchema }): McpServer {
  const catalog = buildCatalog(options.config, options.schema);
  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    { capabilities: { tools: { listChanged: true } } },
  );
  registerListTables(server, catalog);
  registerDescribeTable(server, catalog);
  registerSearchSchema(server, catalog);
  return server;
}
