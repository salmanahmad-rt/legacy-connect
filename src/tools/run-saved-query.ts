import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { Config } from '../config.js';
import type { QueryExecutor } from '../query/executor.js';
import {
  toQueryParams,
  validateSavedQueryParams,
  type ApprovedSavedQuery,
} from '../saved-queries.js';
import type { Catalog } from '../schema/types.js';
import { runApprovedQuery, toolError } from './query-pipeline.js';

const truncatedReasonSchema = z.enum(['max_rows', 'max_response_size']);

const inputSchema = {
  name: z.string().min(1).describe('Saved query name from list_saved_queries'),
  params: z.record(z.string(), z.unknown()).optional().describe('Parameter values keyed by name'),
};

const outputSchema = {
  columns: z.array(z.string()),
  rows: z.array(z.array(z.unknown())),
  rowCount: z.number().int(),
  truncated: z.boolean(),
  truncatedReasons: z.array(truncatedReasonSchema),
};

export function registerRunSavedQuery(
  server: McpServer,
  options: {
    catalog: Catalog;
    config: Config;
    executor: QueryExecutor;
    hashKey: Buffer;
    approved: Map<string, ApprovedSavedQuery>;
  },
): void {
  const { catalog, config, executor, hashKey, approved } = options;

  server.registerTool(
    'run_saved_query',
    {
      title: 'Run saved query',
      description:
        'Runs an administrator-defined saved query with typed, validated parameters. Parameters are bound, never interpolated into the SQL.',
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: true },
    },
    async (args) => {
      const entry = approved.get(args.name);
      if (!entry) {
        return toolError(
          `Unknown saved query \`${args.name}\`. Use list_saved_queries to see the available ones.`,
        );
      }

      const validated = validateSavedQueryParams(entry.config, args.params);
      if (!validated.ok) {
        return toolError(validated.message);
      }

      const params = toQueryParams(entry.config, entry.paramNames, validated.values);
      return runApprovedQuery({
        sql: entry.config.sql,
        gate: entry.gate,
        catalog,
        config,
        executor,
        hashKey,
        params,
      });
    },
  );
}
