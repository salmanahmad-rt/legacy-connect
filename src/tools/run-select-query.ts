import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { Config } from '../config.js';
import { QueryFailedError, QueryTimeoutError, type QueryExecutor } from '../query/executor.js';
import { checkQuery } from '../query/gate.js';
import { applyMask } from '../query/masks.js';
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

const truncatedReasonSchema = z.enum(['max_rows', 'max_response_size']);

const outputSchema = {
  columns: z.array(z.string()),
  rows: z.array(z.array(z.unknown())),
  rowCount: z.number().int(),
  truncated: z.boolean(),
  truncatedReasons: z.array(truncatedReasonSchema),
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

function findCatalogColumn(catalog: Catalog, qualified: string): CatalogColumn | null {
  const lastDot = qualified.lastIndexOf('.');
  if (lastDot <= 0) return null;
  const tableName = qualified.slice(0, lastDot);
  const columnName = qualified.slice(lastDot + 1);
  const table = catalog.tables.find((t) => namesEqual(t.name, tableName, catalog.caseSensitive));
  if (!table) return null;
  return table.columns.find((c) => namesEqual(c.name, columnName, catalog.caseSensitive)) ?? null;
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

function applyOutputMasks(
  rows: unknown[][],
  output: { name: string; masked: string | null }[],
  catalog: Catalog,
  hashKey: Buffer,
): unknown[][] {
  const maskColumns = output.map((o) => (o.masked ? findCatalogColumn(catalog, o.masked) : null));
  return rows.map((row) =>
    row.map((value, i) => {
      const col = maskColumns[i];
      if (!col?.mask) return value;
      return applyMask(value, col, hashKey);
    }),
  );
}

type TruncatedReason = 'max_rows' | 'max_response_size';

interface SizedResult {
  columns: string[];
  rows: unknown[][];
  rowCount: number;
  truncated: boolean;
  truncatedReasons: TruncatedReason[];
}

/**
 * Drop trailing rows until JSON.stringify of the whole structured result fits.
 * Measures each row once (plus fixed envelope bytes for the chosen reasons).
 */
function fitResponseSize(
  columns: string[],
  rows: unknown[][],
  rowTruncated: boolean,
  maxResponseKb: number,
): SizedResult {
  const maxBytes = maxResponseKb * 1024;
  const rowReasons: TruncatedReason[] = rowTruncated ? ['max_rows'] : [];

  const rowJson = rows.map((r) => JSON.stringify(r));
  const rowBytes = rowJson.map((s) => Buffer.byteLength(s, 'utf8'));

  const envelopeBytes = (n: number, reasons: TruncatedReason[]): number => {
    const payload: SizedResult = {
      columns,
      rows: [],
      rowCount: n,
      truncated: reasons.length > 0,
      truncatedReasons: reasons,
    };
    // '{"columns":...,"rows":[],"rowCount":N,"truncated":...,"truncatedReasons":...}'
    // Replace empty rows array with the real rows content length.
    const empty = JSON.stringify(payload);
    // empty includes "rows":[] — two brackets; real rows add content + commas between.
    return Buffer.byteLength(empty, 'utf8');
  };

  const totalBytes = (n: number, reasons: TruncatedReason[]): number => {
    let rowsPart = 0;
    for (let i = 0; i < n; i++) {
      rowsPart += (rowBytes[i] ?? 0) + (i > 0 ? 1 : 0);
    }
    return envelopeBytes(n, reasons) + rowsPart;
  };

  if (totalBytes(rows.length, rowReasons) <= maxBytes) {
    return {
      columns,
      rows,
      rowCount: rows.length,
      truncated: rowReasons.length > 0,
      truncatedReasons: rowReasons,
    };
  }

  const reasons: TruncatedReason[] = [...rowReasons, 'max_response_size'];
  let n = rows.length;
  while (n > 0 && totalBytes(n, reasons) > maxBytes) {
    n -= 1;
  }

  return {
    columns,
    rows: rows.slice(0, n),
    rowCount: n,
    truncated: true,
    truncatedReasons: reasons,
  };
}

function formatQueryError(error: unknown, readsMasked: boolean): string {
  if (error instanceof QueryFailedError) {
    const n = error.number;
    const nText = n === null ? 'unknown' : String(n);
    if (readsMasked) {
      return `The query failed (SQL Server error ${nText}). Details are hidden because the query reads masked columns.`;
    }
    return `Query failed (SQL Server error ${nText}): ${error.message}`;
  }
  const message = error instanceof Error ? error.message : String(error);
  if (readsMasked) {
    return 'The query failed. Details are hidden because the query reads masked columns.';
  }
  return `Query failed: ${message}`;
}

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

      const readsMasked = gate.columns.some((c) => findCatalogColumn(catalog, c)?.mask != null);

      try {
        const result = await executor(args.sql, {
          timeoutMs: limits.timeoutSeconds * 1000,
          maxRows: limits.maxRows,
        });

        if (result.columns.length !== gate.output.length) {
          return toolError('The result did not match the approved query');
        }

        const shaped = shapeRows(result.rows);
        const masked = applyOutputMasks(shaped, gate.output, catalog, hashKey);
        const fitted = fitResponseSize(
          result.columns,
          masked,
          result.truncated,
          limits.maxResponseKb,
        );

        return toolTextResult({ ...fitted });
      } catch (error) {
        if (error instanceof QueryTimeoutError) {
          return toolError(`Query timed out after ${String(limits.timeoutSeconds)} seconds`);
        }
        return toolError(formatQueryError(error, readsMasked));
      }
    },
  );
}
