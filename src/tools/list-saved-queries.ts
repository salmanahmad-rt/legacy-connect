import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { SavedQueryConfig } from '../config.js';
import { listSavedQueryPayload } from '../saved-queries.js';
import { toolTextResult } from './result.js';

const paramOut = z.object({
  name: z.string(),
  type: z.string(),
  required: z.boolean(),
  description: z.string().optional(),
  default: z.unknown().optional(),
  min: z.number().optional(),
  max: z.number().optional(),
  enum: z.array(z.unknown()).optional(),
  maxLength: z.number().optional(),
});

const outputSchema = {
  queries: z.array(
    z.object({
      name: z.string(),
      description: z.string(),
      params: z.array(paramOut),
    }),
  ),
};

export function registerListSavedQueries(
  server: McpServer,
  savedQueries: readonly SavedQueryConfig[],
): void {
  server.registerTool(
    'list_saved_queries',
    {
      title: 'List saved queries',
      description:
        'Lists administrator-defined saved queries and their parameter specifications. SQL text is not included.',
      annotations: { readOnlyHint: true },
      outputSchema,
    },
    () => toolTextResult(listSavedQueryPayload(savedQueries)),
  );
}
