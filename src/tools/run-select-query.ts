import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { Config } from '../config.js';
import type { QueryExecutor } from '../query/executor.js';
import { checkQuery } from '../query/gate.js';
import type { Catalog } from '../schema/types.js';
import { runApprovedQuery, toolError } from './query-pipeline.js';

const DOCS_URL = 'https://learn.microsoft.com/en-us/sql/t-sql/queries/select-transact-sql';

const inputSchema = {
  sql: z
    .string()
    .min(1)
    .max(20_000)
    .describe('A single Transact-SQL SELECT statement to run against the allowlisted schema'),
};

const truncatedReasonSchema = z.enum(['max_rows', 'max_response_size']);

const outputSchema = {
  columns: z.array(z.string()),
  rows: z.array(z.array(z.unknown())),
  rowCount: z.number().int(),
  truncated: z.boolean(),
  truncatedReasons: z.array(truncatedReasonSchema),
};

export function registerRunSelectQuery(
  server: McpServer,
  options: { catalog: Catalog; config: Config; executor: QueryExecutor; hashKey: Buffer },
): void {
  const { catalog, config, executor, hashKey } = options;
  const { limits } = config;

  server.registerTool(
    'run_select_query',
    {
      title: 'Run SELECT query',
      description: `Runs one read-only Transact-SQL SELECT against the allowlisted schema and returns up to ${String(limits.maxRows)} rows. Dialect: Transact-SQL. Docs: ${DOCS_URL}`,
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: true },
    },
    async (args) => {
      const gate = checkQuery(args.sql, catalog);
      if (!gate.ok) {
        return toolError(gate.message);
      }

      return runApprovedQuery({
        sql: args.sql,
        gate,
        catalog,
        config,
        executor,
        hashKey,
        params: [],
      });
    },
  );
}
