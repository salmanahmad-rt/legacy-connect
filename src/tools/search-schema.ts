import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { Catalog } from '../schema/types.js';

const MAX_MATCHES = 50;

const inputSchema = {
  query: z
    .string()
    .min(1)
    .max(100)
    .describe(
      'Case-insensitive substring to match against table names, column names or glossary text',
    ),
};

const outputSchema = {
  matches: z.array(
    z.object({
      kind: z.enum(['table', 'column']),
      table: z.string(),
      column: z.string().optional(),
      matchedOn: z.enum(['name', 'glossary']),
    }),
  ),
  truncated: z.boolean(),
};

interface Match {
  kind: 'table' | 'column';
  table: string;
  column?: string;
  matchedOn: 'name' | 'glossary';
}

export function registerSearchSchema(server: McpServer, catalog: Catalog): void {
  server.registerTool(
    'search_schema',
    {
      title: 'Search schema',
      description:
        'Searches available table and column names and glossary text for a substring. Use this to find relevant schema objects by keyword when you do not already know the exact name.',
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: true },
    },
    (args) => {
      const needle = args.query.toLowerCase();
      const matches: Match[] = [];

      for (const table of catalog.tables) {
        if (table.name.toLowerCase().includes(needle)) {
          matches.push({ kind: 'table', table: table.name, matchedOn: 'name' });
        } else if (table.description?.toLowerCase().includes(needle)) {
          matches.push({ kind: 'table', table: table.name, matchedOn: 'glossary' });
        }

        for (const column of table.columns) {
          if (column.name.toLowerCase().includes(needle)) {
            matches.push({
              kind: 'column',
              table: table.name,
              column: column.name,
              matchedOn: 'name',
            });
          } else if (column.description?.toLowerCase().includes(needle)) {
            matches.push({
              kind: 'column',
              table: table.name,
              column: column.name,
              matchedOn: 'glossary',
            });
          }
        }
      }

      const truncated = matches.length > MAX_MATCHES;
      const sliced = matches.slice(0, MAX_MATCHES).map((m) => {
        const out: Match = {
          kind: m.kind,
          table: m.table,
          matchedOn: m.matchedOn,
        };
        if (m.column !== undefined) out.column = m.column;
        return out;
      });

      const summary = truncated
        ? `Found ${String(sliced.length)} matches (truncated)`
        : `Found ${String(sliced.length)} matches`;

      return {
        content: [{ type: 'text' as const, text: summary }],
        structuredContent: { matches: sliced, truncated },
      };
    },
  );
}
