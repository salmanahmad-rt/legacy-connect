import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { findCatalogTable } from '../schema/catalog.js';
import type { Catalog } from '../schema/types.js';

const inputSchema = {
  table: z.string().min(1).describe('Schema-qualified table name, for example SalesLT.Customer'),
};

const outputSchema = {
  name: z.string(),
  description: z.string().optional(),
  approxRowCount: z.number().nullable(),
  columns: z.array(
    z.object({
      name: z.string(),
      dataType: z.string(),
      nullable: z.boolean(),
      primaryKey: z.boolean(),
      mask: z.enum(['last4', 'email', 'hash', 'redact']).optional(),
      description: z.string().optional(),
    }),
  ),
  relationships: z.array(
    z.object({
      direction: z.enum(['outgoing', 'incoming']),
      columns: z.array(z.string()),
      otherTable: z.string(),
      otherColumns: z.array(z.string()),
    }),
  ),
};

function unavailableMessage(table: string): string {
  return `Table \`${table}\` is not available. Check the name against the list of available tables.`;
}

export function registerDescribeTable(server: McpServer, catalog: Catalog): void {
  server.registerTool(
    'describe_table',
    {
      title: 'Describe table',
      description:
        'Returns columns, data types, keys, masks, glossary notes and relationships for one available table. Use this after listing tables when you need the structure of a specific table.',
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: true },
    },
    (args) => {
      const table = findCatalogTable(catalog, args.table);
      if (!table) {
        return {
          isError: true,
          content: [{ type: 'text' as const, text: unavailableMessage(args.table) }],
        };
      }

      const columns = table.columns.map((c) => {
        const col: {
          name: string;
          dataType: string;
          nullable: boolean;
          primaryKey: boolean;
          mask?: 'last4' | 'email' | 'hash' | 'redact';
          description?: string;
        } = {
          name: c.name,
          dataType: c.dataType,
          nullable: c.nullable,
          primaryKey: c.primaryKey,
        };
        if (c.mask) col.mask = c.mask;
        if (c.description) col.description = c.description;
        return col;
      });

      const structuredContent: {
        name: string;
        description?: string;
        approxRowCount: number | null;
        columns: typeof columns;
        relationships: typeof table.relationships;
      } = {
        name: table.name,
        approxRowCount: table.approxRowCount,
        columns,
        relationships: table.relationships,
      };
      if (table.description) structuredContent.description = table.description;

      const summary = `${table.name}: ${String(columns.length)} columns, ${String(table.relationships.length)} relationships`;
      return {
        content: [{ type: 'text' as const, text: summary }],
        structuredContent,
      };
    },
  );
}
