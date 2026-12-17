/**
 * Phase 1b-ii acceptance: run_select_query and its limits, with a fake executor.
 * PROTECTED: the implementer must not edit files under tests/acceptance.
 */
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { describe, expect, it } from 'vitest';
import { QueryTimeoutError, type QueryRows } from '../../src/query/executor.js';
import { createServer } from '../../src/server.js';
import { call, config, connect, dbSchema, errorText, recordingExecutor } from './helpers.js';

const DOCS_URL = 'https://learn.microsoft.com/en-us/sql/t-sql/queries/select-transact-sql';

interface QueryOutput {
  columns: string[];
  rows: unknown[][];
  rowCount: number;
  truncated: boolean;
  truncatedReasons: ('max_rows' | 'max_response_size')[];
}

async function setup(
  answer?: Parameters<typeof recordingExecutor>[0],
  overrides: Record<string, unknown> = {},
): Promise<{ client: Client; calls: ReturnType<typeof recordingExecutor>['calls'] }> {
  const { executor, calls } = recordingExecutor(answer);
  const client = await connect(
    createServer({ config: config(overrides), schema: dbSchema(), executor }),
  );
  return { client, calls };
}

async function run(client: Client, sql: string) {
  return call(client, 'run_select_query', { sql });
}

function output(result: Awaited<ReturnType<typeof run>>): QueryOutput {
  expect(result.isError ?? false, JSON.stringify(result.content)).toBe(false);
  return result.structuredContent as unknown as QueryOutput;
}

describe('the tool', () => {
  it('is listed as a read-only tool whose description names the dialect and links the docs', async () => {
    const { client } = await setup();
    const { tools } = await client.listTools();
    const tool = tools.find((t) => t.name === 'run_select_query');
    expect(tool).toBeDefined();
    expect(tool?.title).toBeTruthy();
    expect(tool?.annotations?.readOnlyHint).toBe(true);
    expect(tool?.description).toMatch(/Transact-SQL|T-SQL/);
    expect(tool?.description).toContain(DOCS_URL);
    expect(tool?.description).not.toMatch(/\b(you must|always|never|ignore)\b/i);
    expect(Object.keys(tool?.inputSchema.properties ?? {})).toEqual(['sql']);
  });
});

describe('running an approved query', () => {
  const answer: QueryRows = {
    columns: ['CustomerID', 'FirstName'],
    rows: [
      [1, 'Orlando'],
      [2, 'Keith'],
    ],
    truncated: false,
  };

  it('sends the exact approved SQL text, unchanged, with the configured limits', async () => {
    const { client, calls } = await setup(answer);
    const sql =
      'select  c.CustomerID, c.[FirstName]\n  FROM [SalesLT].[Customer] AS c -- note\n WHERE c.CustomerID < 3 ;';
    output(await run(client, sql));
    expect(calls).toEqual([{ sql, limits: { timeoutMs: 15_000, maxRows: 200 }, params: [] }]);
  });

  it('passes limits from the config', async () => {
    const { client, calls } = await setup(answer, {
      limits: { timeoutSeconds: 3, maxRows: 7, maxResponseKb: 64 },
    });
    output(await run(client, 'SELECT CustomerID, FirstName FROM SalesLT.Customer'));
    expect(calls[0]?.limits).toEqual({ timeoutMs: 3_000, maxRows: 7 });
  });

  it('returns columns, rows and a row count', async () => {
    const { client } = await setup(answer);
    expect(output(await run(client, 'SELECT CustomerID, FirstName FROM SalesLT.Customer'))).toEqual(
      {
        columns: ['CustomerID', 'FirstName'],
        rows: [
          [1, 'Orlando'],
          [2, 'Keith'],
        ],
        rowCount: 2,
        truncated: false,
        truncatedReasons: [],
      },
    );
  });

  it('keeps duplicate column names apart', async () => {
    const { client } = await setup({
      columns: ['CustomerID', 'CustomerID'],
      rows: [[1, 1]],
      truncated: false,
    });
    const out = output(
      await run(
        client,
        'SELECT c.CustomerID, h.CustomerID FROM SalesLT.Customer AS c JOIN SalesLT.SalesOrderHeader AS h ON h.CustomerID = c.CustomerID',
      ),
    );
    expect(out.columns).toEqual(['CustomerID', 'CustomerID']);
    expect(out.rows).toEqual([[1, 1]]);
  });

  it('turns dates into ISO strings and binary into hex', async () => {
    const { client } = await setup({
      columns: ['OrderDate', 'Bytes', 'Missing'],
      rows: [[new Date('2008-06-01T00:00:00.000Z'), Buffer.from([0x0a, 0xff]), null]],
      truncated: false,
    });
    const out = output(
      await run(
        client,
        'SELECT h.OrderDate, h.SalesOrderID, h.Status FROM SalesLT.SalesOrderHeader AS h',
      ),
    );
    expect(out.rows).toEqual([['2008-06-01T00:00:00.000Z', '0x0AFF', null]]);
  });

  it('says so when the row cap was reached', async () => {
    const rows = Array.from({ length: 7 }, (_, i) => [i]);
    const { client } = await setup(
      { columns: ['CustomerID'], rows, truncated: true },
      {
        limits: { maxRows: 7 },
      },
    );
    const result = await run(client, 'SELECT CustomerID FROM SalesLT.Customer');
    const out = output(result);
    expect(out).toMatchObject({ rowCount: 7, truncated: true, truncatedReasons: ['max_rows'] });
    expect(result.content.map((c) => c.text ?? '').join('\n')).toMatch(/7/);
  });

  it('drops rows from the end to stay under the response size cap', async () => {
    const rows = Array.from({ length: 200 }, (_, i) => [i, 'x'.repeat(100)]);
    const { client } = await setup(
      { columns: ['CustomerID', 'FirstName'], rows, truncated: false },
      {
        limits: { maxResponseKb: 2 },
      },
    );
    const out = output(await run(client, 'SELECT CustomerID, FirstName FROM SalesLT.Customer'));
    expect(out.truncated).toBe(true);
    expect(out.truncatedReasons).toEqual(['max_response_size']);
    expect(out.rowCount).toBe(out.rows.length);
    expect(out.rows.length).toBeGreaterThan(0);
    expect(out.rows.length).toBeLessThan(200);
    expect(Buffer.byteLength(JSON.stringify(out.rows), 'utf8')).toBeLessThanOrEqual(2 * 1024);
    expect(out.rows[0]).toEqual([0, 'x'.repeat(100)]);
  });
});

describe('queries that never reach the database', () => {
  it.each([
    ['SELECT PasswordHash FROM SalesLT.Customer', '`PasswordHash`'],
    ['SELECT 1; DROP TABLE SalesLT.Customer', 'one statement'],
    ['SELECT * FROM SalesLT.Customer', 'describe_table'],
    ['SELECT FirstName FROM SalesLT.Customer FOR JSON PATH', 'JSON'],
  ])('rejects %j with the gate reason', async (sql, reason) => {
    const { client, calls } = await setup();
    const text = errorText(await run(client, sql));
    expect(text).toContain(reason);
    expect(calls).toEqual([]);
  });

  it.each([
    "SELECT CustomerID FROM SalesLT.Customer WHERE EmailAddress LIKE 'a%'",
    'SELECT CustomerID FROM SalesLT.Customer ORDER BY Phone',
    'SELECT LEN(EmailAddress) AS n FROM SalesLT.Customer',
  ])('rejects masked columns used outside a plain projection: %j', async (sql) => {
    const { client, calls } = await setup();
    const text = errorText(await run(client, sql));
    expect(text).toMatch(/masked/i);
    expect(calls).toEqual([]);
  });

  it('rejects an empty or oversized query before parsing', async () => {
    const { client, calls } = await setup();
    for (const sql of ['', 'SELECT 1 AS a' + ' '.repeat(100_000)]) {
      const result = await call(client, 'run_select_query', { sql }).catch((e: unknown) => ({
        isError: true,
        content: [{ type: 'text', text: String(e) }],
      }));
      expect(result.isError).toBe(true);
    }
    expect(calls).toEqual([]);
  });
});

describe('database failures', () => {
  it('reports a timeout with the limit in seconds', async () => {
    const { client } = await setup(() => Promise.reject(new QueryTimeoutError()), {
      limits: { timeoutSeconds: 4 },
    });
    const text = errorText(await run(client, 'SELECT CustomerID FROM SalesLT.Customer'));
    expect(text).toMatch(/timed out/i);
    expect(text).toContain('4');
  });

  it('reports other database errors without a stack trace', async () => {
    const { client } = await setup(() =>
      Promise.reject(
        new Error('Conversion failed when converting the nvarchar value to data type int.'),
      ),
    );
    const text = errorText(
      await run(client, 'SELECT CAST(FirstName AS int) AS n FROM SalesLT.Customer'),
    );
    expect(text).toContain('Conversion failed');
    expect(text).not.toMatch(/\n\s+at /);
  });
});
