/**
 * Phase 1c-i acceptance against AdventureWorksLT: masks applied to real rows, and SQL Server
 * error text hidden when a query reads masked columns. PROTECTED.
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
const LOGIN = 'lc_mask_1c';
const password = `Mk-${randomBytes(12).toString('hex')}-1c`;

const connectionString = (user: string, pass: string) =>
  `Server=127.0.0.1,${String(port)};Database=AdventureWorksLT;User Id=${user};Password=${pass};Encrypt=true;TrustServerCertificate=true`;

let admin: mssql.ConnectionPool;
let app: App;
let client: Client;

beforeAll(async () => {
  if (!saPassword) throw new Error('LC_MSSQL_SA_PASSWORD is not set. Run npm run db:up first.');
  admin = await mssql.connect(connectionString('sa', saPassword));
  await admin.query(`
    IF USER_ID('${LOGIN}') IS NOT NULL DROP USER [${LOGIN}];
    IF SUSER_ID('${LOGIN}') IS NOT NULL DROP LOGIN [${LOGIN}];
    CREATE LOGIN [${LOGIN}] WITH PASSWORD = '${password}', CHECK_POLICY = OFF;
    CREATE USER [${LOGIN}] FOR LOGIN [${LOGIN}];
    GRANT SELECT ON SCHEMA::SalesLT TO [${LOGIN}];`);
  app = await createApp({
    config: parseConfig({
      database: { engine: 'sqlserver', connectionStringEnv: 'LC_TEST_DB_URL' },
      expose: [
        {
          table: 'SalesLT.Customer',
          columns: ['CustomerID', 'FirstName', 'EmailAddress', 'Phone'],
          mask: { EmailAddress: 'email', Phone: 'last4' },
        },
      ],
    }),
    env: { LC_TEST_DB_URL: connectionString(LOGIN, password) },
    allowWrite: false,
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

describe('masking on SQL Server', () => {
  it('masks real values on output', async () => {
    const result = await call(client, 'run_select_query', {
      sql: 'SELECT TOP 2 c.CustomerID, c.EmailAddress, c.Phone FROM SalesLT.Customer AS c ORDER BY c.CustomerID',
    });
    expect(result.isError ?? false).toBe(false);
    expect((result.structuredContent as { rows: unknown[][] }).rows).toEqual([
      [1, 'o***@adventure-works.com', '****0173'],
      [2, 'k***@adventure-works.com', '****0127'],
    ]);
    const all = JSON.stringify(result);
    expect(all).not.toContain('orlando0');
    expect(all).not.toContain('245-555');
  });

  it('hides SQL Server error text when the query reads a masked column', async () => {
    const text = errorText(
      await call(client, 'run_select_query', {
        sql: 'SELECT c.EmailAddress, CAST(c.FirstName AS int) AS n FROM SalesLT.Customer AS c',
      }),
    );
    expect(text).toContain('SQL Server error 245');
    expect(text).not.toContain('Orlando');
    expect(text).not.toContain('Conversion failed');
  });

  it('passes SQL Server error text through when it does not', async () => {
    const text = errorText(
      await call(client, 'run_select_query', {
        sql: 'SELECT CAST(c.FirstName AS int) AS n FROM SalesLT.Customer AS c',
      }),
    );
    expect(text).toContain('245');
    expect(text).toContain('Conversion failed');
  });
});
