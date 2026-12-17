/**
 * Phase 1b-ii acceptance against AdventureWorksLT: run_select_query with a SELECT-only login,
 * the streaming row cap, the driver timeout and the response size cap. PROTECTED.
 * Needs `npm run db:up` and LC_MSSQL_SA_PASSWORD (see .env.example).
 */
import { randomBytes } from 'node:crypto';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import mssql from 'mssql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp, type App } from '../../src/app.js';
import { parseConfig } from '../../src/config.js';
import { call, connect, errorText } from './helpers.js';

const port = Number(process.env.LC_MSSQL_PORT ?? 14330);
const saPassword = process.env.LC_MSSQL_SA_PASSWORD ?? '';
const LOGIN = 'lc_reader_1b';
const password = `Rd-${randomBytes(12).toString('hex')}-1b`;

const connectionString = (user: string, pass: string) =>
  `Server=127.0.0.1,${String(port)};Database=AdventureWorksLT;User Id=${user};Password=${pass};Encrypt=true;TrustServerCertificate=true`;

/** 847 × 847 × 847 rows: far too many to read within the timeout. */
const HUGE =
  'SELECT a.CustomerID FROM SalesLT.Customer AS a CROSS JOIN SalesLT.Customer AS b CROSS JOIN SalesLT.Customer AS c';
/**
 * About 16 trillion joined rows, summed as bigint so it can neither overflow nor finish
 * within a second, even with batch-mode execution on a fast runner.
 */
const SLOW =
  'SELECT SUM(CAST(1 AS bigint)) AS n FROM SalesLT.Customer AS a CROSS JOIN SalesLT.Customer AS b CROSS JOIN SalesLT.Customer AS c CROSS JOIN SalesLT.Customer AS d CROSS JOIN SalesLT.SalesOrderHeader AS e';

let admin: mssql.ConnectionPool;
const apps: App[] = [];

async function start(limits: Record<string, number>): Promise<Client> {
  const config = parseConfig({
    database: { engine: 'sqlserver', connectionStringEnv: 'LC_TEST_DB_URL' },
    expose: [
      {
        table: 'SalesLT.Customer',
        columns: ['CustomerID', 'FirstName', 'LastName', 'CompanyName'],
      },
      { table: 'SalesLT.SalesOrderHeader', columns: '*', hide: ['CreditCardApprovalCode'] },
    ],
    limits,
  });
  const app = await createApp({
    config,
    env: { LC_TEST_DB_URL: connectionString(LOGIN, password) },
    allowWrite: false,
  });
  apps.push(app);
  return connect(app.server);
}

async function activeRequests(): Promise<number> {
  const result = await admin.query<{ n: number }>(`
    SELECT COUNT(*) AS n
    FROM sys.dm_exec_requests AS r
    JOIN sys.dm_exec_sessions AS s ON s.session_id = r.session_id
    WHERE s.login_name = '${LOGIN}'`);
  return result.recordset[0]?.n ?? -1;
}

async function waitForNoRequests(timeoutMs: number): Promise<number> {
  const deadline = Date.now() + timeoutMs;
  let n = await activeRequests();
  while (n > 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 200));
    n = await activeRequests();
  }
  return n;
}

beforeAll(async () => {
  if (!saPassword) throw new Error('LC_MSSQL_SA_PASSWORD is not set. Run npm run db:up first.');
  admin = await mssql.connect(connectionString('sa', saPassword));
  await admin.query(`
    IF USER_ID('${LOGIN}') IS NOT NULL DROP USER [${LOGIN}];
    IF SUSER_ID('${LOGIN}') IS NOT NULL DROP LOGIN [${LOGIN}];
    CREATE LOGIN [${LOGIN}] WITH PASSWORD = '${password}', CHECK_POLICY = OFF;
    CREATE USER [${LOGIN}] FOR LOGIN [${LOGIN}];
    GRANT SELECT ON SCHEMA::SalesLT TO [${LOGIN}];`);
}, 60_000);

afterAll(async () => {
  for (const app of apps) await app.close();
  await admin.query(`
    IF USER_ID('${LOGIN}') IS NOT NULL DROP USER [${LOGIN}];
    IF SUSER_ID('${LOGIN}') IS NOT NULL DROP LOGIN [${LOGIN}];`);
  await admin.close();
});

describe('run_select_query on SQL Server', () => {
  it('returns rows for an approved query', async () => {
    const client = await start({});
    const result = await call(client, 'run_select_query', {
      sql: 'SELECT TOP 3 c.CustomerID, c.FirstName FROM SalesLT.Customer AS c ORDER BY c.CustomerID',
    });
    expect(result.isError ?? false).toBe(false);
    expect(result.structuredContent).toEqual({
      columns: ['CustomerID', 'FirstName'],
      rows: [
        [1, 'Orlando'],
        [2, 'Keith'],
        [3, 'Donna'],
      ],
      rowCount: 3,
      truncated: false,
      truncatedReasons: [],
    });
  });

  it('stops reading at the row cap and cancels the rest', async () => {
    const client = await start({ maxRows: 5, timeoutSeconds: 15 });
    const started = Date.now();
    const result = await call(client, 'run_select_query', { sql: HUGE });
    expect(result.isError ?? false, JSON.stringify(result.content)).toBe(false);
    expect(result.structuredContent).toMatchObject({
      rowCount: 5,
      truncated: true,
      truncatedReasons: ['max_rows'],
    });
    expect((result.structuredContent as { rows: unknown[] }).rows).toHaveLength(5);
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(await waitForNoRequests(5_000)).toBe(0);
  }, 30_000);

  it('times out, cancels the request, and keeps working afterwards', async () => {
    const client = await start({ timeoutSeconds: 1 });
    const started = Date.now();
    const text = errorText(await call(client, 'run_select_query', { sql: SLOW }));
    expect(text).toMatch(/timed out/i);
    expect(Date.now() - started).toBeLessThan(8_000);
    expect(await waitForNoRequests(5_000)).toBe(0);

    const next = await call(client, 'run_select_query', {
      sql: 'SELECT COUNT(*) AS n FROM SalesLT.Customer',
    });
    expect(next.isError ?? false).toBe(false);
    expect(next.structuredContent).toMatchObject({ rows: [[847]], rowCount: 1 });
  }, 30_000);

  it('truncates at the response size cap', async () => {
    const client = await start({ maxResponseKb: 1, maxRows: 500 });
    const result = await call(client, 'run_select_query', {
      sql: 'SELECT c.CustomerID, c.FirstName, c.LastName, c.CompanyName FROM SalesLT.Customer AS c',
    });
    const out = result.structuredContent as {
      rows: unknown[];
      truncated: boolean;
      truncatedReasons: string[];
    };
    expect(out.truncated).toBe(true);
    expect(out.truncatedReasons).toContain('max_response_size');
    expect(Buffer.byteLength(JSON.stringify(out.rows), 'utf8')).toBeLessThanOrEqual(1024);
  });

  it('turns datetime values into ISO strings', async () => {
    const client = await start({});
    const result = await call(client, 'run_select_query', {
      sql: 'SELECT TOP 1 h.OrderDate FROM SalesLT.SalesOrderHeader AS h ORDER BY h.SalesOrderID',
    });
    const [[value]] = (result.structuredContent as { rows: [[unknown]] }).rows;
    expect(value).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  });
});
