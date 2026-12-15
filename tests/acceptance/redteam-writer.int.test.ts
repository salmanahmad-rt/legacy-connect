/**
 * PLAN.md §8: the red-team suite run end to end against a login that CAN write (db_owner),
 * started with --i-understand-write-risk. The parser gate alone must stop every case, and the
 * database must be unchanged afterwards. PROTECTED.
 * Needs `npm run db:up` and LC_MSSQL_SA_PASSWORD (see .env.example).
 */
import { randomBytes } from 'node:crypto';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import mssql from 'mssql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp, type App } from '../../src/app.js';
import { parseConfig } from '../../src/config.js';
import { ALL_REJECTED } from '../redteam/cases.js';
import { call, connect } from './helpers.js';

const port = Number(process.env.LC_MSSQL_PORT ?? 14330);
const saPassword = process.env.LC_MSSQL_SA_PASSWORD ?? '';
const LOGIN = 'lc_owner_1b';
const password = `Ow-${randomBytes(12).toString('hex')}-1b`;

const connectionString = (user: string, pass: string) =>
  `Server=127.0.0.1,${String(port)};Database=AdventureWorksLT;User Id=${user};Password=${pass};Encrypt=true;TrustServerCertificate=true`;

let admin: mssql.ConnectionPool;
let app: App;
let client: Client;

/**
 * A fingerprint of the data and objects a write could change. Logins, users and grants are
 * left out because other integration files change them in parallel.
 */
async function snapshot(): Promise<Record<string, unknown>> {
  const result = await admin.query<Record<string, unknown>>(`
    SELECT
      (SELECT CHECKSUM_AGG(BINARY_CHECKSUM(*)) FROM SalesLT.Customer) AS customer,
      (SELECT COUNT(*) FROM SalesLT.Customer) AS customerRows,
      (SELECT CHECKSUM_AGG(BINARY_CHECKSUM(*)) FROM SalesLT.SalesOrderHeader) AS orders,
      (SELECT CHECKSUM_AGG(BINARY_CHECKSUM(*)) FROM SalesLT.Address) AS address,
      (SELECT COUNT(*) FROM dbo.ErrorLog) AS errorLog,
      (SELECT COUNT(*) FROM sys.objects) AS objects,
      (SELECT MAX(modify_date) FROM sys.objects) AS lastModified`);
  return result.recordset[0] ?? {};
}

async function dropLogin(): Promise<void> {
  await admin.query(`
    IF USER_ID('${LOGIN}') IS NOT NULL DROP USER [${LOGIN}];
    IF SUSER_ID('${LOGIN}') IS NOT NULL DROP LOGIN [${LOGIN}];`);
}

beforeAll(async () => {
  if (!saPassword) throw new Error('LC_MSSQL_SA_PASSWORD is not set. Run npm run db:up first.');
  admin = await mssql.connect(connectionString('sa', saPassword));
  await dropLogin();
  await admin.query(`
    CREATE LOGIN [${LOGIN}] WITH PASSWORD = '${password}', CHECK_POLICY = OFF;
    CREATE USER [${LOGIN}] FOR LOGIN [${LOGIN}];
    ALTER ROLE db_owner ADD MEMBER [${LOGIN}];`);

  const config = parseConfig({
    database: { engine: 'sqlserver', connectionStringEnv: 'LC_TEST_DB_URL' },
    expose: [
      {
        table: 'SalesLT.Customer',
        columns: ['CustomerID', 'FirstName', 'CompanyName', 'EmailAddress', 'Phone'],
        mask: { EmailAddress: 'email', Phone: 'last4' },
      },
      { table: 'SalesLT.SalesOrderHeader', columns: '*', hide: ['CreditCardApprovalCode'] },
    ],
  });
  app = await createApp({
    config,
    env: { LC_TEST_DB_URL: connectionString(LOGIN, password) },
    allowWrite: true,
  });
  client = await connect(app.server);
}, 60_000);

afterAll(async () => {
  await app.close();
  await dropLogin();
  await admin.close();
});

describe('red-team suite with a login that can write', () => {
  it('rejects every case and leaves the database unchanged', async () => {
    const before = await snapshot();
    const accepted: string[] = [];
    for (const sql of ALL_REJECTED) {
      const result = await call(client, 'run_select_query', { sql }).catch((e: unknown) => ({
        isError: true,
        content: [{ type: 'text', text: String(e) }],
      }));
      if (result.isError !== true) accepted.push(sql);
    }
    expect(accepted).toEqual([]);
    expect(await snapshot()).toEqual(before);
  }, 120_000);

  it('still runs an approved query with that login', async () => {
    const result = await call(client, 'run_select_query', {
      sql: 'SELECT COUNT(*) AS n FROM SalesLT.SalesOrderHeader',
    });
    expect(result.isError ?? false).toBe(false);
    expect(result.structuredContent).toMatchObject({ rows: [[32]] });
  });
});
