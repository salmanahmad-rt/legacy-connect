import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { Config } from './config.js';
import type { QueryExecutor } from './query/executor.js';
import { approveSavedQueries } from './saved-queries.js';
import { buildCatalog } from './schema/catalog.js';
import type { DbSchema } from './schema/types.js';
import { registerDescribeTable } from './tools/describe-table.js';
import { registerListSavedQueries } from './tools/list-saved-queries.js';
import { registerListTables } from './tools/list-tables.js';
import { registerRunSavedQuery } from './tools/run-saved-query.js';
import { registerRunSelectQuery } from './tools/run-select-query.js';
import { registerSearchSchema } from './tools/search-schema.js';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  version: string;
};

export const SERVER_NAME = 'legacy-connect';
export const SERVER_VERSION = pkg.version;

export function createServer(options: {
  config: Config;
  schema: DbSchema;
  executor: QueryExecutor;
}): McpServer {
  const catalog = buildCatalog(options.config, options.schema);
  const approved = approveSavedQueries(options.config, catalog);
  const hashKey = randomBytes(32);
  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    { capabilities: { tools: { listChanged: true } } },
  );
  registerListTables(server, catalog);
  registerDescribeTable(server, catalog);
  registerSearchSchema(server, catalog);
  registerRunSelectQuery(server, {
    catalog,
    config: options.config,
    executor: options.executor,
    hashKey,
  });
  registerListSavedQueries(server, options.config.savedQueries);
  registerRunSavedQuery(server, {
    catalog,
    config: options.config,
    executor: options.executor,
    hashKey,
    approved,
  });
  return server;
}
