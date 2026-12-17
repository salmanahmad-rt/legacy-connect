/**
 * Phase 1c-ii acceptance against AdventureWorksLT with a login that CAN write (db_owner):
 * parameters are bound by type, and injection payloads are only ever data. PROTECTED.
 * Needs `npm run db:up` and LC_MSSQL_SA_PASSWORD (see .env.example).
 */
import { randomBytes } from 'node:crypto';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import mssql from 'mssql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp, type App } from '../../src/app.js';
import { parseConfig } from '../../src/config.js';
import { INJECTION_STRINGS } from '../redteam/cases.js';
import { call, connect } from './helpers.js';

const port = Number(process.env.LC_MSSQL_PORT ?? 14330);
const saPassword = process.env.LC_MSSQL_SA_PASSWORD ?? '';
const LOGIN = 'lc_owner_1c';
const password = `Ow-${randomBytes(12).toString('hex')}-1c`;

const connectionString = (user: string, pass: string) =>
  `Server=127.0.0.1,${String(port)};Database=AdventureWorksLT;User Id=${user};Password=${pass};Encrypt=true;TrustServerCertificate=true`;

let admin: mssql.ConnectionPool;
let app: App;
let client: Client;

async function snapshot(): Promise<Record<string, unknown>> {
  const result = await admin.query<Record<string, unknown>>(`
    SELECT
      (SELECT CHECKSUM_AGG(BINARY_CHECKSUM(*)) FROM SalesLT.Customer) AS customer,
      (SELECT COUNT(*) FROM SalesLT.Customer) AS customerRows,
      (SELECT COUNT(*) FROM sys.objects) AS objects,
      (SELECT MAX(modify_date) FROM sys.objects) AS lastModified`);
  return result.recordset[0] ?? {};
}

async function run(name: string, params: Record<string, unknown>) {
  const result = await call(client, 'run_saved_query', { name, params });
  expect(result.isError ?? false, JSON.stringify(result.content)).toBe(false);
  return result.structuredContent as { rows: unknown[][]; rowCount: number };
}

beforeAll(async () => {
  if (!saPassword) throw new Error('LC_MSSQL_SA_PASSWORD is not set. Run npm run db:up first.');
  admin = await mssql.connect(connectionString('sa', saPassword));
  await admin.query(`
    IF USER_ID('${LOGIN}') IS NOT NULL DROP USER [${LOGIN}];
    IF SUSER_ID('${LOGIN}') IS NOT NULL DROP LOGIN [${LOGIN}];
    CREATE LOGIN [${LOGIN}] WITH PASSWORD = '${password}', CHECK_POLICY = OFF;
    CREATE USER [${LOGIN}] FOR LOGIN [${LOGIN}];
    ALTER ROLE db_owner ADD MEMBER [${LOGIN}];`);
  app = await createApp({
    config: parseConfig({
      database: { engine: 'sqlserver', connectionStringEnv: 'LC_TEST_DB_URL' },
      expose: [
        {
          table: 'SalesLT.Customer',
          columns: ['CustomerID', 'FirstName', 'EmailAddress', 'Phone'],
          mask: { EmailAddress: 'email', Phone: 'last4' },
        },
        {
          table: 'SalesLT.SalesOrderHeader',
          columns: ['SalesOrderID', 'OrderDate', 'TotalDue', 'Status'],
        },
      ],
      savedQueries: [
        {
          name: 'customers_by_name',
          description: 'Customers with a given first name',
          sql: 'SELECT c.CustomerID, c.FirstName, c.Phone FROM SalesLT.Customer AS c WHERE c.FirstName = @name ORDER BY c.CustomerID',
          params: { name: { type: 'string', maxLength: 200 } },
        },
        {
          name: 'big_orders',
          description: 'Orders in a date range above a total',
          sql: 'SELECT h.SalesOrderID, h.OrderDate, h.TotalDue FROM SalesLT.SalesOrderHeader AS h WHERE h.OrderDate BETWEEN @from AND @to AND h.TotalDue > @minTotal AND h.Status = @status',
          params: {
            from: 'date',
            to: 'datetime',
            minTotal: { type: 'number', min: 0, default: 0 },
            status: { type: 'int', enum: [1, 2, 3, 4, 5, 6], default: 5 },
          },
        },
      ],
    }),
    env: { LC_TEST_DB_URL: connectionString(LOGIN, password) },
    allowWrite: true,
  });
  client = await connect(app.server);
}, 60_000);

afterAll(async () => {
  await app.close();
  await admin.query(`
    IF USER_ID('${LOGIN}') IS NOT NULL DROP USER [${LOGIN}];
    IF SUSER_ID('${LOGIN}') IS NOT NULL DROP LOGIN [${LOGIN}];`);
  await admin.close();
});

describe('saved queries on SQL Server', () => {
  it('binds a string and masks the output', async () => {
    const out = await run('customers_by_name', { name: 'Orlando' });
    expect(out.rowCount).toBe(2);
    expect(out.rows[0]).toEqual([1, 'Orlando', '****0173']);
  });

  it('binds dates, numbers and ints with their types', async () => {
    const all = await run('big_orders', { from: '2008-06-01', to: '2008-06-01T23:59:59Z' });
    expect(all.rowCount).toBe(32);
    const big = await run('big_orders', {
      from: '2008-06-01',
      to: '2008-06-01T23:59:59Z',
      minTotal: 50000,
    });
    expect(big.rowCount).toBe(8);
    const none = await run('big_orders', { from: '2008-06-02', to: '2008-12-31T00:00:00Z' });
    expect(none.rowCount).toBe(0);
    const otherStatus = await run('big_orders', {
      from: '2008-06-01',
      to: '2008-06-01T23:59:59Z',
      status: 1,
    });
    expect(otherStatus.rowCount).toBe(0);
  });

  it('treats injection payloads as data on a login that could write', async () => {
    const before = await snapshot();
    for (const value of INJECTION_STRINGS) {
      const out = await run('customers_by_name', { name: value });
      expect(out.rowCount, value).toBe(0);
    }
    expect(await snapshot()).toEqual(before);
  }, 60_000);
});
