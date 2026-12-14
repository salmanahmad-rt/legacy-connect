import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { Catalog } from '../schema/types.js';

const outputSchema = {
  tables: z.array(
    z.object({
      name: z.string(),
      description: z.string().optional(),
      approxRowCount: z.number().nullable(),
    }),
  ),
};

export function registerListTables(server: McpServer, catalog: Catalog): void {
  server.registerTool(
    'list_tables',
    {
      title: 'List tables',
      description:
        'Lists the database tables that are available through this server, including optional glossary notes and approximate row counts. Use this to see what data can be explored before describing a specific table.',
      annotations: { readOnlyHint: true },
      outputSchema,
    },
    () => {
      const tables = catalog.tables.map((t) => {
        const row: {
          name: string;
          description?: string;
          approxRowCount: number | null;
        } = {
          name: t.name,
          approxRowCount: t.approxRowCount,
        };
        if (t.description) row.description = t.description;
        return row;
      });
      const summary = `Available tables (${String(tables.length)}): ${tables.map((t) => t.name).join(', ')}`;
      return {
        content: [{ type: 'text' as const, text: summary }],
        structuredContent: { tables },
      };
    },
  );
}
