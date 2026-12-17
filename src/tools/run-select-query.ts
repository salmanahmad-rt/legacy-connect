import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { Config } from '../config.js';
import type { QueryExecutor } from '../query/executor.js';
import { QueryTimeoutError } from '../query/executor.js';
import { checkQuery } from '../query/gate.js';
import { namesEqual } from '../schema/names.js';
import type { Catalog, CatalogColumn } from '../schema/types.js';
import { toolTextResult } from './result.js';

const DOCS_URL = 'https://learn.microsoft.com/en-us/sql/t-sql/queries/select-transact-sql';

const inputSchema = {
  sql: z
    .string()
    .min(1)
    .max(20_000)
    .describe('A single Transact-SQL SELECT statement to run against the allowlisted schema'),
};

const outputSchema = {
  columns: z.array(z.string()),
  rows: z.array(z.array(z.unknown())),
  rowCount: z.number().int(),
  truncated: z.boolean(),
  truncatedReason: z.enum(['max_rows', 'max_response_size']).optional(),
};

function toolError(message: string): {
  isError: true;
  content: [{ type: 'text'; text: string }];
} {
  return {
    isError: true,
    content: [{ type: 'text' as const, text: message }],
  };
}

function findMaskedColumn(
  catalog: Catalog,
  qualified: string,
): { table: string; column: CatalogColumn } | null {
  const lastDot = qualified.lastIndexOf('.');
  if (lastDot <= 0) return null;
  const tableName = qualified.slice(0, lastDot);
  const columnName = qualified.slice(lastDot + 1);
  const table = catalog.tables.find((t) => namesEqual(t.name, tableName, catalog.caseSensitive));
  if (!table) return null;
  const column = table.columns.find((c) => namesEqual(c.name, columnName, catalog.caseSensitive));
  if (!column?.mask) return null;
  return { table: table.name, column };
}

function jsonSafeValue(value: unknown): unknown {
  if (value === null) return null;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (value instanceof Date) return value.toISOString();
  if (Buffer.isBuffer(value)) {
    return `0x${value.toString('hex').toUpperCase()}`;
  }
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'symbol' || typeof value === 'function' || typeof value === 'undefined') {
    return String(value);
  }
  if (typeof value === 'object') {
    try {
      JSON.stringify(value);
      return value;
    } catch {
      return Object.prototype.toString.call(value);
    }
  }
  return Object.prototype.toString.call(value);
}

function shapeRows(rows: unknown[][]): unknown[][] {
  return rows.map((row) => row.map(jsonSafeValue));
}

function fitResponseSize(
  rows: unknown[][],
  maxResponseKb: number,
): { rows: unknown[][]; truncatedBySize: boolean } {
  const maxBytes = maxResponseKb * 1024;
  // Size of JSON.stringify(rows.slice(0, n)): two brackets, each row, and a comma between rows.
  let bytes = 2;
  for (let i = 0; i < rows.length; i++) {
    const rowBytes = Buffer.byteLength(JSON.stringify(rows[i]), 'utf8') + (i > 0 ? 1 : 0);
    if (bytes + rowBytes > maxBytes) return { rows: rows.slice(0, i), truncatedBySize: true };
    bytes += rowBytes;
  }
  return { rows, truncatedBySize: false };
}

function summaryText(
  rowCount: number,
  truncated: boolean,
  truncatedReason: 'max_rows' | 'max_response_size' | undefined,
  maxRows: number,
): string {
  if (!truncated) return `Returned ${String(rowCount)} rows.`;
  if (truncatedReason === 'max_rows') {
    return `Returned ${String(rowCount)} rows (row limit of ${String(maxRows)} reached).`;
  }
  if (truncatedReason === 'max_response_size') {
    return `Returned ${String(rowCount)} rows (response size limit reached).`;
  }
  return `Returned ${String(rowCount)} rows (truncated).`;
}

export function registerRunSelectQuery(
  server: McpServer,
  options: { catalog: Catalog; config: Config; executor: QueryExecutor },
): void {
  const { catalog, config, executor } = options;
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

      for (const qualified of gate.columns) {
        const masked = findMaskedColumn(catalog, qualified);
        if (masked) {
          return toolError(
            `Column \`${masked.table}.${masked.column.name}\` is masked and can't be used in queries in this version`,
          );
        }
      }

      try {
        const result = await executor(args.sql, {
          timeoutMs: limits.timeoutSeconds * 1000,
          maxRows: limits.maxRows,
        });
        const shaped = shapeRows(result.rows);
        const { rows, truncatedBySize } = fitResponseSize(shaped, limits.maxResponseKb);
        const truncated = result.truncated || truncatedBySize;
        let truncatedReason: 'max_rows' | 'max_response_size' | undefined;
        if (truncatedBySize) truncatedReason = 'max_response_size';
        else if (result.truncated) truncatedReason = 'max_rows';

        const structuredContent: {
          columns: string[];
          rows: unknown[][];
          rowCount: number;
          truncated: boolean;
          truncatedReason?: 'max_rows' | 'max_response_size';
        } = {
          columns: result.columns,
          rows,
          rowCount: rows.length,
          truncated,
        };
        if (truncatedReason) structuredContent.truncatedReason = truncatedReason;

        return toolTextResult(
          summaryText(rows.length, truncated, truncatedReason, limits.maxRows),
          structuredContent,
        );
      } catch (error) {
        if (error instanceof QueryTimeoutError) {
          return toolError(`Query timed out after ${String(limits.timeoutSeconds)} seconds`);
        }
        const message = error instanceof Error ? error.message : String(error);
        return toolError(`Query failed: ${message}`);
      }
    },
  );
}
